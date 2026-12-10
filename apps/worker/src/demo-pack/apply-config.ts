/**
 * The non-entity half of pack apply (docs/specs/demo-packs.md R3): teams, services, on-call
 * windows, schedule rules and automation rules. Sandbox reset does not wipe these tables, so every
 * write matches an existing row by name and updates it, which keeps a second apply from
 * duplicating them (spec N15). The route handlers in apps/api own the same inserts; the worker
 * cannot import apps/api, so the logic is mirrored here and every value goes through the schemas the
 * routes use (TeamFieldsSchema, ServiceFieldsSchema, OnCallLabelSchema, ScheduleRuleFieldsSchema,
 * TemplateSchema) and the shared checks (assertMinFireInterval, validateScheduleRuleRefs) (#1300).
 */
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
      .select({ id: scheduleRules.id })
      .from(scheduleRules)
      .where(
        and(
          eq(scheduleRules.tenantId, tenantId),
          eq(scheduleRules.name, r.name),
          isNull(scheduleRules.deletedAt),
        ),
      )
      .limit(1);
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
      .select({ id: automationRules.id })
      .from(automationRules)
      .where(
        and(
          eq(automationRules.tenantId, tenantId),
          eq(automationRules.name, a.name),
        ),
      )
      .limit(1);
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
  }
  return plan.automationRules.length;
}
