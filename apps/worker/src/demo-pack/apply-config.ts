/**
 * The non-entity half of pack apply (docs/specs/demo-packs.md R3): teams, services, on-call
 * windows, schedule rules and automation rules. Sandbox reset does not wipe these tables, so every
 * write matches an existing row by name and updates it, which keeps a second apply from
 * duplicating them (spec N15). The route handlers in apps/api own the same inserts; the worker
 * cannot import apps/api, so the logic is mirrored here and every value goes through the schemas the
 * routes use (TeamFieldsSchema, ServiceFieldsSchema, OnCallLabelSchema, ScheduleRuleFieldsSchema,
 * TemplateSchema) and the shared checks (assertMinFireInterval, validateScheduleRuleRefs) (#1300).
 */
import { createHash } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import type { z } from "zod";
import { env } from "@platform/config";
import {
  automationRules,
  onCallSchedules,
  scheduleRules,
  services,
  teams,
  type DbOrTx,
} from "@platform/db";
import {
  assertMinFireInterval,
  computeNextFireAt,
  ScheduleRuleFieldsSchema,
  TemplateSchema,
  validateScheduleRuleRefs,
  type Template,
} from "@platform/scheduler";
import {
  OnCallLabelSchema,
  replaceTeamMembers,
  ServiceFieldsSchema,
  TeamFieldsSchema,
} from "@platform/teams";
import { applyOffset } from "./offsets.js";
import type { DataPlan } from "./schema.js";

export class PackApplyError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`pack apply failed: ${problems.join("; ")}`);
    this.name = "PackApplyError";
    this.problems = problems;
  }
}

export interface PlannedChange {
  kind: "schedule_rule" | "automation_rule";
  name: string;
  action: "add" | "update";
}

export interface RefusedEdit {
  kind: "schedule_rule" | "automation_rule";
  name: string;
  reason: string;
}

/** A managed row the tenant archived or deleted: left as the tenant left it, not recreated. */
export interface SkippedRow {
  kind: "schedule_rule" | "automation_rule";
  name: string;
  reason: string;
}

/** A row an earlier version of the pack manages that this version no longer declares. */
export interface OrphanedRow {
  kind: "schedule_rule" | "automation_rule";
  name: string;
}

export interface UpgradeTracking {
  previousHashes: Readonly<Record<string, string>>;
  dryRun: boolean;
  plannedChanges: PlannedChange[];
  refusedEdits: RefusedEdit[];
  skippedRows: SkippedRow[];
  orphanedRows: OrphanedRow[];
  nextHashes: Record<string, string>;
}

const TENANT_REMOVED_REASON =
  "archived or deleted by the tenant since the previous pack apply";

/**
 * A managed row (one whose hash the previous apply recorded) that is no longer live was archived or
 * deleted by the tenant. It is reported and left alone, and its hash is carried forward so the pack
 * keeps managing it.
 */
function skipTenantRemoved(
  tracking: UpgradeTracking,
  kind: SkippedRow["kind"],
  name: string,
): boolean {
  const hashKey = `${kind}:${name}`;
  const previous = tracking.previousHashes[hashKey];
  if (previous === undefined) return false;
  tracking.skippedRows.push({ kind, name, reason: TENANT_REMOVED_REASON });
  tracking.nextHashes[hashKey] = previous;
  return true;
}

/**
 * Rows a previous version manages that this version does not declare are left unchanged, reported,
 * and kept managed: a bad rule is backed out by a version that switches it off (ADR-022 Amendment 2,
 * Q-3), never by deleting it.
 */
export function trackOrphanedRows(
  tracking: UpgradeTracking,
  plan: Pick<DataPlan, "scheduleRules" | "automationRules">,
): void {
  const declared = new Set([
    ...plan.scheduleRules.map((r) => `schedule_rule:${r.name}`),
    ...plan.automationRules.map((a) => `automation_rule:${a.name}`),
  ]);
  for (const [hashKey, hash] of Object.entries(tracking.previousHashes)) {
    if (declared.has(hashKey)) continue;
    const sep = hashKey.indexOf(":");
    const kind = hashKey.slice(0, sep);
    if (kind !== "schedule_rule" && kind !== "automation_rule") continue;
    tracking.orphanedRows.push({ kind, name: hashKey.slice(sep + 1) });
    tracking.nextHashes[hashKey] = hash;
  }
}

function canonicalize(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonicalize);
  if (typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalize((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

/** Deterministic SHA-256 hash of a config row's content (catches same-second 1-field edits). */
export function stableContentHash(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(canonicalize(value)) || "")
    .digest("hex");
}

export function scheduleRuleContentHash(row: {
  description: string | null;
  cronExpr: string;
  timezone: string;
  entityTypeId: string;
  workflowId: string | null;
  template: unknown;
  status: string;
  catchUp: boolean;
}): string {
  return stableContentHash({
    description: row.description,
    cronExpr: row.cronExpr,
    timezone: row.timezone,
    entityTypeId: row.entityTypeId,
    workflowId: row.workflowId,
    template: row.template,
    status: row.status,
    catchUp: row.catchUp,
  });
}

export function automationRuleContentHash(row: {
  isEnabled: boolean;
  triggerType: string;
  triggerConfig: unknown;
  conditions: unknown;
  actions: unknown;
  priority: number;
}): string {
  return stableContentHash({
    isEnabled: row.isEnabled,
    triggerType: row.triggerType,
    triggerConfig: row.triggerConfig,
    conditions: row.conditions ?? null,
    actions: row.actions,
    priority: row.priority,
  });
}

export interface ConfigApplyContext {
  tenantId: string;
  now: Date;
  /** persona id -> Zitadel user id. */
  userOf: ReadonlyMap<string, string>;
  /** Recorded as created_by on rows the apply inserts. */
  actorUserId: string;
  /** entity type name -> its id and first workflow id. */
  typeIds: ReadonlyMap<
    string,
    { entityTypeId: string; workflowId: string | null }
  >;
  /** Present in solution mode to track content hashes, dry-run plans, and tenant-edited refusals. */
  tracking?: UpgradeTracking;
}

export interface ConfigApplyResult {
  teams: number;
  services: number;
  onCallSchedules: number;
  scheduleRules: number;
  automationRules: number;
}

/** Validates a value with the schema the matching API route uses, so a pack row is never one the route would refuse. */
export function checkedWithRouteSchema<S extends z.ZodType>(
  schema: S,
  value: unknown,
  what: string,
): z.output<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new PackApplyError(
      parsed.error.issues.map(
        (i) => `${what}: ${i.path.join(".") || "value"} ${i.message}`,
      ),
    );
  }
  return parsed.data;
}

function userId(ctx: ConfigApplyContext, persona: string): string {
  const id = ctx.userOf.get(persona);
  if (!id)
    throw new PackApplyError([
      `persona "${persona}" is not bound to an account`,
    ]);
  return id;
}

export async function applyTeamsAndServices(
  tx: DbOrTx,
  ctx: ConfigApplyContext,
  plan: DataPlan,
): Promise<{ teamIds: Map<string, string>; serviceIds: Map<string, string> }> {
  const { tenantId } = ctx;
  const teamIds = new Map<string, string>();
  for (const t of plan.teams) {
    const fields = checkedWithRouteSchema(
      TeamFieldsSchema,
      { name: t.name, description: t.description },
      `team "${t.name}"`,
    );
    const [existing] = await tx
      .select({ id: teams.id })
      .from(teams)
      .where(
        and(
          eq(teams.tenantId, tenantId),
          eq(teams.name, fields.name),
          isNull(teams.deletedAt),
        ),
      )
      .limit(1);
    let id = existing?.id;
    if (id) {
      await tx
        .update(teams)
        .set({ description: fields.description ?? null, updatedAt: ctx.now })
        .where(and(eq(teams.tenantId, tenantId), eq(teams.id, id)));
    } else {
      const [row] = await tx
        .insert(teams)
        .values({
          tenantId,
          name: fields.name,
          description: fields.description ?? null,
          createdBy: ctx.actorUserId,
        })
        .returning({ id: teams.id });
      id = row?.id;
    }
    if (!id)
      throw new PackApplyError([`team "${t.name}" could not be written`]);
    teamIds.set(t.name, id);
  }

  // A person can be on one team at a time (unique per tenant). Emptying every pack team first
  // means a re-apply that binds a persona to a different account — or moves someone between pack
  // teams — never collides with the memberships the previous apply left behind.
  for (const id of teamIds.values()) {
    await replaceTeamMembers(tx, tenantId, id, []);
  }
  for (const t of plan.teams) {
    const id = teamIds.get(t.name) as string; // every plan team was written above
    try {
      await replaceTeamMembers(
        tx,
        tenantId,
        id,
        t.members.map((m) => userId(ctx, m)),
      );
    } catch (err) {
      const cause = (err as { cause?: { code?: string } }).cause;
      if (cause?.code === "23505") {
        throw new PackApplyError([
          `team "${t.name}": a member is already on a team the pack does not manage — remove them from it first`,
        ]);
      }
      throw err;
    }
  }

  const serviceIds = new Map<string, string>();
  for (const s of plan.services) {
    const teamId = s.team ? teamIds.get(s.team) : undefined;
    const fields = checkedWithRouteSchema(
      ServiceFieldsSchema,
      { name: s.name, description: s.description, teamId },
      `service "${s.name}"`,
    );
    const [existing] = await tx
      .select({ id: services.id })
      .from(services)
      .where(
        and(
          eq(services.tenantId, tenantId),
          eq(services.name, fields.name),
          isNull(services.deletedAt),
        ),
      )
      .limit(1);
    let id = existing?.id;
    if (id) {
      await tx
        .update(services)
        .set({
          description: fields.description ?? null,
          teamId: fields.teamId ?? null,
          updatedAt: ctx.now,
        })
        .where(and(eq(services.tenantId, tenantId), eq(services.id, id)));
    } else {
      const [row] = await tx
        .insert(services)
        .values({
          tenantId,
          name: fields.name,
          description: fields.description ?? null,
          teamId: fields.teamId ?? null,
          createdBy: ctx.actorUserId,
        })
        .returning({ id: services.id });
      id = row?.id;
    }
    if (!id)
      throw new PackApplyError([`service "${s.name}" could not be written`]);
    serviceIds.set(s.name, id);
  }
  return { teamIds, serviceIds };
}

export async function applyOnCall(
  tx: DbOrTx,
  ctx: ConfigApplyContext,
  plan: DataPlan,
  teamIds: ReadonlyMap<string, string>,
): Promise<number> {
  const { tenantId } = ctx;
  let count = 0;
  for (const o of plan.onCallSchedules) {
    const teamId = teamIds.get(o.team);
    if (!teamId)
      throw new PackApplyError([
        `on-call window "${o.label}": unknown team "${o.team}"`,
      ]);
    const label = checkedWithRouteSchema(
      OnCallLabelSchema,
      o.label,
      `on-call window "${o.label}"`,
    );
    const values = {
      startsAt: applyOffset(ctx.now, o.starts),
      endsAt: applyOffset(ctx.now, o.ends),
      primaryUserId: userId(ctx, o.primary),
      backupUserId: o.backup ? userId(ctx, o.backup) : null,
      escalationManagerUserId: o.manager ? userId(ctx, o.manager) : null,
    };
    if (values.endsAt <= values.startsAt) {
      throw new PackApplyError([
        `on-call window "${o.label}": ends must be after starts`,
      ]);
    }
    const [existing] = await tx
      .select({ id: onCallSchedules.id })
      .from(onCallSchedules)
      .where(
        and(
          eq(onCallSchedules.tenantId, tenantId),
          eq(onCallSchedules.teamId, teamId),
          eq(onCallSchedules.label, label),
          isNull(onCallSchedules.deletedAt),
        ),
      )
      .limit(1);
    if (existing) {
      await tx
        .update(onCallSchedules)
        .set({ ...values, updatedAt: ctx.now })
        .where(
          and(
            eq(onCallSchedules.tenantId, tenantId),
            eq(onCallSchedules.id, existing.id),
          ),
        );
    } else {
      await tx.insert(onCallSchedules).values({
        tenantId,
        teamId,
        label,
        ...values,
        createdBy: ctx.actorUserId,
      });
    }
    count++;
  }
  return count;
}

export async function applyScheduleRules(
  tx: DbOrTx,
  ctx: ConfigApplyContext,
  plan: DataPlan,
  teamIds: ReadonlyMap<string, string>,
  serviceIds: ReadonlyMap<string, string>,
): Promise<number> {
  const { tenantId } = ctx;
  const problems: string[] = [];
  let count = 0;
  for (const r of plan.scheduleRules) {
    const type = ctx.typeIds.get(r.type);
    if (!type?.workflowId) {
      problems.push(`schedule rule "${r.name}": "${r.type}" has no workflow`);
      continue;
    }
    const ruleFields = ScheduleRuleFieldsSchema.safeParse({
      name: r.name,
      description: r.description,
      cronExpr: r.cron,
      timezone: r.timezone,
      catchUp: r.catchUp,
    });
    if (!ruleFields.success) {
      problems.push(
        ...ruleFields.error.issues.map(
          (i) =>
            `schedule rule "${r.name}": ${i.path.join(".") || "value"} ${i.message}`,
        ),
      );
      continue;
    }
    const t = r.template;
    const template: Template = TemplateSchema.parse({
      title: t.title,
      ...(t.description !== undefined ? { description: t.description } : {}),
      ...(t.severity !== undefined ? { severity: t.severity } : {}),
      due_days: t.due_days,
      remark: t.remark,
      ...(t.assignee !== undefined
        ? { assignedTo: userId(ctx, t.assignee) }
        : t.team === undefined
          ? { assignedTo: ctx.actorUserId }
          : {}),
      ...(t.team !== undefined ? { teamId: teamIds.get(t.team) } : {}),
      ...(t.service !== undefined
        ? { service_id: serviceIds.get(t.service) }
        : {}),
      ...(t.fields !== undefined ? { fields: t.fields } : {}),
    });

    let nextFireAt: Date;
    try {
      assertMinFireInterval(
        r.cron,
        r.timezone,
        env.SCHEDULE_MIN_INTERVAL_MINUTES,
      );
      nextFireAt = r.firstFire
        ? applyOffset(ctx.now, r.firstFire)
        : computeNextFireAt(r.cron, r.timezone, ctx.now);
    } catch (err) {
      problems.push(
        `schedule rule "${r.name}": ${err instanceof Error ? err.message : "invalid schedule"}`,
      );
      continue;
    }

    const refErrors = await validateScheduleRuleRefs(tx, tenantId, {
      entityTypeId: type.entityTypeId,
      workflowId: type.workflowId,
      template,
    });
    if (refErrors.length > 0) {
      problems.push(
        `schedule rule "${r.name}": ${refErrors.map((e) => `${e.field} ${e.message}`).join(", ")}`,
      );
      continue;
    }

    const values = {
      description: ruleFields.data.description ?? null,
      cronExpr: ruleFields.data.cronExpr,
      timezone: ruleFields.data.timezone,
      entityTypeId: type.entityTypeId,
      workflowId: type.workflowId,
      template,
      status: "active",
      nextFireAt,
      catchUp: ruleFields.data.catchUp,
      updatedAt: ctx.now,
    };
    const [existing] = await tx
      .select({
        id: scheduleRules.id,
        description: scheduleRules.description,
        cronExpr: scheduleRules.cronExpr,
        timezone: scheduleRules.timezone,
        entityTypeId: scheduleRules.entityTypeId,
        workflowId: scheduleRules.workflowId,
        template: scheduleRules.template,
        status: scheduleRules.status,
        catchUp: scheduleRules.catchUp,
      })
      .from(scheduleRules)
      .where(
        and(
          eq(scheduleRules.tenantId, tenantId),
          eq(scheduleRules.name, r.name),
          isNull(scheduleRules.deletedAt),
        ),
      )
      .limit(1);
    const tracking = ctx.tracking;
    if (tracking) {
      const hashKey = `schedule_rule:${r.name}`;
      const newHash = scheduleRuleContentHash(values);
      if (existing) {
        const expectedHash = tracking.previousHashes[hashKey];
        const currentHash = scheduleRuleContentHash(existing);
        if (expectedHash === undefined || currentHash !== expectedHash) {
          tracking.refusedEdits.push({
            kind: "schedule_rule",
            name: r.name,
            reason:
              expectedHash === undefined
                ? "existing row is not managed by this pack"
                : "row was modified by the tenant since the previous pack apply",
          });
          if (expectedHash !== undefined) {
            tracking.nextHashes[hashKey] = expectedHash;
          }
          continue;
        }
        if (currentHash === newHash) {
          tracking.nextHashes[hashKey] = newHash;
          continue;
        }
        tracking.plannedChanges.push({
          kind: "schedule_rule",
          name: r.name,
          action: "update",
        });
        if (!tracking.dryRun) {
          await tx
            .update(scheduleRules)
            .set(values)
            .where(
              and(
                eq(scheduleRules.tenantId, tenantId),
                eq(scheduleRules.id, existing.id),
              ),
            );
          tracking.nextHashes[hashKey] = newHash;
        }
      } else {
        if (skipTenantRemoved(tracking, "schedule_rule", r.name)) continue;
        tracking.plannedChanges.push({
          kind: "schedule_rule",
          name: r.name,
          action: "add",
        });
        if (!tracking.dryRun) {
          await tx.insert(scheduleRules).values({
            tenantId,
            name: r.name,
            ...values,
            createdBy: ctx.actorUserId,
          });
          tracking.nextHashes[hashKey] = newHash;
        }
      }
      count++;
      continue;
    }
    if (existing) {
      await tx
        .update(scheduleRules)
        .set(values)
        .where(
          and(
            eq(scheduleRules.tenantId, tenantId),
            eq(scheduleRules.id, existing.id),
          ),
        );
    } else {
      await tx.insert(scheduleRules).values({
        tenantId,
        name: r.name,
        ...values,
        createdBy: ctx.actorUserId,
      });
    }
    count++;
  }
  if (problems.length > 0) throw new PackApplyError(problems);
  return count;
}

export async function applyAutomationRules(
  tx: DbOrTx,
  ctx: ConfigApplyContext,
  plan: DataPlan,
): Promise<number> {
  const { tenantId } = ctx;
  const tracking = ctx.tracking;
  let count = 0;
  for (const a of plan.automationRules) {
    const values = {
      isEnabled: a.enabled,
      triggerType: a.trigger,
      triggerConfig: a.triggerConfig,
      conditions: a.conditions ?? null,
      actions: a.actions,
      priority: a.priority,
      updatedAt: ctx.now,
    };
    const [existing] = await tx
      .select({
        id: automationRules.id,
        isEnabled: automationRules.isEnabled,
        triggerType: automationRules.triggerType,
        triggerConfig: automationRules.triggerConfig,
        conditions: automationRules.conditions,
        actions: automationRules.actions,
        priority: automationRules.priority,
      })
      .from(automationRules)
      .where(
        and(
          eq(automationRules.tenantId, tenantId),
          eq(automationRules.name, a.name),
        ),
      )
      .limit(1);
    if (tracking) {
      const hashKey = `automation_rule:${a.name}`;
      const newHash = automationRuleContentHash(values);
      if (existing) {
        const expectedHash = tracking.previousHashes[hashKey];
        const currentHash = automationRuleContentHash(existing);
        if (expectedHash === undefined || currentHash !== expectedHash) {
          tracking.refusedEdits.push({
            kind: "automation_rule",
            name: a.name,
            reason:
              expectedHash === undefined
                ? "existing row is not managed by this pack"
                : "row was modified by the tenant since the previous pack apply",
          });
          if (expectedHash !== undefined) {
            tracking.nextHashes[hashKey] = expectedHash;
          }
          continue;
        }
        if (currentHash === newHash) {
          tracking.nextHashes[hashKey] = newHash;
          continue;
        }
        tracking.plannedChanges.push({
          kind: "automation_rule",
          name: a.name,
          action: "update",
        });
        if (!tracking.dryRun) {
          await tx
            .update(automationRules)
            .set(values)
            .where(
              and(
                eq(automationRules.tenantId, tenantId),
                eq(automationRules.id, existing.id),
              ),
            );
          tracking.nextHashes[hashKey] = newHash;
        }
      } else {
        if (skipTenantRemoved(tracking, "automation_rule", a.name)) continue;
        tracking.plannedChanges.push({
          kind: "automation_rule",
          name: a.name,
          action: "add",
        });
        if (!tracking.dryRun) {
          await tx
            .insert(automationRules)
            .values({ tenantId, name: a.name, ...values });
          tracking.nextHashes[hashKey] = newHash;
        }
      }
      count++;
      continue;
    }
    if (existing) {
      await tx
        .update(automationRules)
        .set(values)
        .where(
          and(
            eq(automationRules.tenantId, tenantId),
            eq(automationRules.id, existing.id),
          ),
        );
    } else {
      await tx
        .insert(automationRules)
        .values({ tenantId, name: a.name, ...values });
    }
    count++;
  }
  return count;
}
