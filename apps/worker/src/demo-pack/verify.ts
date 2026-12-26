/**
 * `demo:verify` (docs/specs/demo-packs.md R13): proves an applied pack still matches what its plan
 * promised, and that the demo path in verify.json works for the roles it names.
 *
 * Two parts. Structural checks read the tenant and compare it with the pack's own expansion (same
 * seed, so the same numbers). The scenario then raises a request and walks it through transitions
 * as each persona's role inside a transaction that is rolled back, so the tenant is exactly as it
 * was and no event, outbox row or SLA timer is left behind.
 */
import { and, eq, gt, inArray, isNull, lte, sql } from "drizzle-orm";
import {
  automationRules,
  entityInstances,
  entityTypes,
  onCallSchedules,
  outboxEvents,
  scheduleRules,
  services,
  teams,
  tenantUsers,
  withTenantContext,
  workflowTransitions,
  workflows,
  type DbOrTx,
} from "@platform/db";
import { createEntity } from "@platform/entity-engine";
import { env } from "@platform/config";
import { executeTransition } from "@platform/workflow-engine";
import { assertApplicableTenant } from "./apply.js";
import { expandEntities } from "./expand.js";
import type { LoadedPack } from "./loader.js";
import { createRng } from "./rng.js";

export interface VerifyCheck {
  name: string;
  ok: boolean;
  expected?: string;
  got?: string;
}

class Rollback extends Error {
  constructor(readonly checks: VerifyCheck[]) {
    super("rollback");
  }
}

function pass(name: string): VerifyCheck {
  return { name, ok: true };
}
function compare(name: string, expected: unknown, got: unknown): VerifyCheck {
  const e = JSON.stringify(expected);
  const g = JSON.stringify(got);
  return e === g ? pass(name) : { name, ok: false, expected: e, got: g };
}
function sortedEntries(o: Record<string, number>): [string, number][] {
  return Object.entries(o).sort(([a], [b]) => a.localeCompare(b));
}

async function structuralChecks(
  tx: DbOrTx,
  pack: LoadedPack,
  tenantId: string,
  now: Date,
): Promise<VerifyCheck[]> {
  const checks: VerifyCheck[] = [];
  const expanded = expandEntities(
    pack.plan.entities,
    createRng(pack.manifest.rngSeed),
  );

  // Records per type and state.
  const typeNames = [...new Set(expanded.map((e) => e.type))];
  const types = typeNames.length
    ? await tx
        .select({ id: entityTypes.id, name: entityTypes.name })
        .from(entityTypes)
        .where(
          and(
            eq(entityTypes.tenantId, tenantId),
            inArray(entityTypes.name, typeNames),
          ),
        )
    : [];
  for (const name of typeNames) {
    const type = types.find((t) => t.name === name);
    if (!type) {
      checks.push({
        name: `records: type "${name}" exists`,
        ok: false,
        expected: "present",
        got: "missing",
      });
      continue;
    }
    const rows = await tx
      .select({
        state: entityInstances.currentState,
        n: sql<number>`count(*)::int`,
      })
      .from(entityInstances)
      .where(
        and(
          eq(entityInstances.tenantId, tenantId),
          eq(entityInstances.entityTypeId, type.id),
          isNull(entityInstances.deletedAt),
        ),
      )
      .groupBy(entityInstances.currentState);
    const got: Record<string, number> = {};
    for (const r of rows) got[r.state] = r.n;
    const want: Record<string, number> = {};
    const [wf] = await tx
      .select({ initialState: workflows.initialState })
      .from(workflows)
      .where(
        and(
          eq(workflows.tenantId, tenantId),
          eq(workflows.entityTypeId, type.id),
        ),
      )
      .limit(1);
    for (const e of expanded.filter((x) => x.type === name)) {
      // With a workflow a record ends on the plan's last hop or stays in the initial state; a type
      // without one keeps the engine's default state.
      const state = e.states.at(-1) ?? wf?.initialState ?? "initial";
      want[state] = (want[state] ?? 0) + 1;
    }
    checks.push(
      compare(
        `records: ${name} per state`,
        sortedEntries(want),
        sortedEntries(got),
      ),
    );
  }

  // Teams, services, on-call windows, schedule rules, automation rules.
  for (const t of pack.plan.teams) {
    const [row] = await tx
      .select({ id: teams.id })
      .from(teams)
      .where(
        and(
          eq(teams.tenantId, tenantId),
          eq(teams.name, t.name),
          isNull(teams.deletedAt),
        ),
      );
    checks.push(
      row
        ? pass(`team "${t.name}" exists`)
        : {
            name: `team "${t.name}" exists`,
            ok: false,
            expected: "present",
            got: "missing",
          },
    );
    if (row) {
      const window = pack.plan.onCallSchedules.find((o) => o.team === t.name);
      if (window) {
        const [active] = await tx
          .select({ id: onCallSchedules.id })
          .from(onCallSchedules)
          .where(
            and(
              eq(onCallSchedules.tenantId, tenantId),
              eq(onCallSchedules.teamId, row.id),
              isNull(onCallSchedules.deletedAt),
              lte(onCallSchedules.startsAt, now),
              gt(onCallSchedules.endsAt, now),
            ),
          );
        checks.push(
          active
            ? pass(`team "${t.name}" has an on-call window active now`)
            : {
                name: `team "${t.name}" has an on-call window active now`,
                ok: false,
                expected: "an active window",
                got: "none",
              },
        );
      }
    }
  }
  for (const s of pack.plan.services) {
    const [row] = await tx
      .select({ id: services.id })
      .from(services)
      .where(
        and(
          eq(services.tenantId, tenantId),
          eq(services.name, s.name),
          isNull(services.deletedAt),
        ),
      );
    checks.push(
      row
        ? pass(`service "${s.name}" exists`)
        : {
            name: `service "${s.name}" exists`,
            ok: false,
            expected: "present",
            got: "missing",
          },
    );
  }
  for (const r of pack.plan.scheduleRules) {
    const [row] = await tx
      .select({ status: scheduleRules.status, next: scheduleRules.nextFireAt })
      .from(scheduleRules)
      .where(
        and(
          eq(scheduleRules.tenantId, tenantId),
          eq(scheduleRules.name, r.name),
          isNull(scheduleRules.deletedAt),
        ),
      );
    const ok = row?.status === "active" && row.next !== null;
    checks.push(
      ok
        ? pass(`schedule rule "${r.name}" is active with a next fire`)
        : {
            name: `schedule rule "${r.name}" is active with a next fire`,
            ok: false,
            expected: "active, next_fire_at set",
            got: row
              ? `${row.status}, ${row.next ? "set" : "unset"}`
              : "missing",
          },
    );
  }

  // Every enabled automation rule that transitions must point at a transition that exists.
  const rules = await tx
    .select({ name: automationRules.name, actions: automationRules.actions })
    .from(automationRules)
    .where(
      and(
        eq(automationRules.tenantId, tenantId),
        eq(automationRules.isEnabled, true),
      ),
    );
  const transitionIds = new Set(
    (
      await tx
        .select({ id: workflowTransitions.id })
        .from(workflowTransitions)
        .where(eq(workflowTransitions.tenantId, tenantId))
    ).map((r) => r.id),
  );
  for (const rule of rules) {
    const actions = Array.isArray(rule.actions)
      ? (rule.actions as unknown[])
      : [];
    for (const a of actions) {
      const action = a as { type?: string; config?: { transitionId?: string } };
      if (action.type !== "transition") continue;
      const id = action.config?.transitionId;
      checks.push(
        id && transitionIds.has(id)
          ? pass(`automation "${rule.name}" points at a real transition`)
          : {
              name: `automation "${rule.name}" points at a real transition`,
              ok: false,
              expected: "an existing transition id",
              got: String(id),
            },
      );
    }
  }

  // A scheduled rule that names a team relies on the on-call automation to pick the person.
  if (pack.plan.scheduleRules.some((r) => r.template.team !== undefined)) {
    const hasRouting = rules.some((rule) =>
      (Array.isArray(rule.actions) ? (rule.actions as unknown[]) : []).some(
        (a) => (a as { type?: string }).type === "resolve_oncall",
      ),
    );
    checks.push(
      hasRouting
        ? pass(
            "team-routed schedule rules have an enabled on-call routing automation",
          )
        : {
            name: "team-routed schedule rules have an enabled on-call routing automation",
            ok: false,
            expected: "an enabled resolve_oncall automation rule",
            got: "none",
          },
    );
  }

  const [pending] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.tenantId, tenantId),
        isNull(outboxEvents.deliveredAt),
      ),
    );
  checks.push(
    compare(
      "no undelivered outbox event (demo data cannot trigger anything)",
      0,
      pending?.n ?? 0,
    ),
  );
  return checks;
}

async function scenarioChecks(
  tx: DbOrTx,
  pack: LoadedPack,
  tenantId: string,
): Promise<VerifyCheck[]> {
  const scenario = pack.verify?.scenario;
  if (!scenario) return [];
  const checks: VerifyCheck[] = [];
  const label = (s: string): string => `${scenario.name}: ${s}`;
  const roleOf = new Map(pack.manifest.personas.map((p) => [p.id, p.role]));

  const [type] = await tx
    .select({ id: entityTypes.id })
    .from(entityTypes)
    .where(
      and(
        eq(entityTypes.tenantId, tenantId),
        eq(entityTypes.name, scenario.type),
      ),
    );
  const [wf] = type
    ? await tx
        .select({ id: workflows.id, initialState: workflows.initialState })
        .from(workflows)
        .where(
          and(
            eq(workflows.tenantId, tenantId),
            eq(workflows.entityTypeId, type.id),
          ),
        )
    : [];
  if (!type || !wf) {
    return [
      {
        name: label(`"${scenario.type}" has a workflow`),
        ok: false,
        expected: "present",
        got: "missing",
      },
    ];
  }

  const refs: Record<string, string> = {};
  for (const [field, ref] of Object.entries(scenario.raise.refs)) {
    const rows = await tx.execute<{ id: string }>(sql`
      SELECT i.id FROM entity_instances i JOIN entity_types t ON t.id = i.entity_type_id
      WHERE i.tenant_id = ${tenantId} AND t.tenant_id = ${tenantId} AND t.name = ${ref.type}
        AND i.fields->>'title' = ${ref.title} AND i.deleted_at IS NULL LIMIT 1`);
    const id = rows[0]?.id;
    if (!id) {
      return [
        {
          name: label(`ref ${field} → "${ref.title}" exists`),
          ok: false,
          expected: "present",
          got: "missing",
        },
      ];
    }
    refs[field] = id;
  }

  const [account] = await tx
    .select({ userId: tenantUsers.userId })
    .from(tenantUsers)
    .where(eq(tenantUsers.tenantId, tenantId))
    .orderBy(tenantUsers.email)
    .limit(1);
  if (!account)
    return [
      {
        name: label("tenant has an account"),
        ok: false,
        expected: "one",
        got: "none",
      },
    ];

  let instanceId: string;
  let state: string;
  try {
    const created = await createEntity(tx, tenantId, {
      entityTypeId: type.id,
      workflowId: wf.id,
      fields: {
        ...scenario.raise.fields,
        ...refs,
        title: scenario.raise.title,
      },
      actorId: "demo-verify",
      actorType: "system",
      dueDate: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      severity: scenario.raise.severity,
      remark: "demo:verify scenario (rolled back)",
      assignedTo: account.userId,
    });
    instanceId = created.id;
    state = created.currentState;
    checks.push(pass(label("a request can be raised")));
  } catch (err) {
    return [
      {
        name: label("a request can be raised"),
        ok: false,
        expected: "created",
        got: err instanceof Error ? err.message : String(err),
      },
    ];
  }

  for (const [i, step] of scenario.steps.entries()) {
    const [from, to] = step.transition;
    const name = label(
      `step ${i + 1}: ${step.as} ${from} → ${to} is ${step.expect === "ok" ? "allowed" : "refused"}`,
    );
    if (state !== from) {
      checks.push({
        name,
        ok: false,
        expected: `record in "${from}"`,
        got: `record in "${state}"`,
      });
      continue;
    }
    const [transition] = await tx
      .select({ id: workflowTransitions.id })
      .from(workflowTransitions)
      .where(
        and(
          eq(workflowTransitions.tenantId, tenantId),
          eq(workflowTransitions.workflowId, wf.id),
          eq(workflowTransitions.fromState, from),
          eq(workflowTransitions.toState, to),
        ),
      );
    if (!transition) {
      checks.push({
        name,
        ok: false,
        expected: "a transition",
        got: "none defined",
      });
      continue;
    }
    // A refused transition throws inside the engine; the savepoint keeps the outer transaction usable.
    let outcome: "ok" | "forbidden" | string = "ok";
    try {
      await tx.transaction(async (sp) => {
        await executeTransition(sp, tenantId, {
          instanceId,
          transitionId: transition.id,
          actorId: "demo-verify",
          actorRoles: [roleOf.get(step.as) as string], // step.as is a manifest persona (loader checks)
          triggeredBy: "system",
          skipAvScan: env.SKIP_AV_SCAN,
        });
      });
    } catch (err) {
      const code = (err as { code?: string }).code;
      outcome =
        code === "TRANSITION_FORBIDDEN"
          ? "forbidden"
          : `error ${code ?? (err instanceof Error ? err.message : String(err))}`;
    }
    if (outcome === step.expect) {
      checks.push(pass(name));
      if (outcome === "ok") state = to;
    } else {
      checks.push({ name, ok: false, expected: step.expect, got: outcome });
      // Later steps depend on where the record is now; running them would only add knock-on noise.
      break;
    }
  }
  return checks;
}

/** Runs every check. Leaves the tenant exactly as it found it. */
export async function verifyPack(
  pack: LoadedPack,
  opts: { tenantId: string; now?: Date },
): Promise<VerifyCheck[]> {
  await assertApplicableTenant(opts.tenantId, pack.manifest.requiresModules);
  const now = opts.now ?? new Date();
  try {
    await withTenantContext(opts.tenantId, async (tx) => {
      const checks = [
        ...(await structuralChecks(tx, pack, opts.tenantId, now)),
        ...(await scenarioChecks(tx, pack, opts.tenantId)),
      ];
      throw new Rollback(checks);
    });
  } catch (err) {
    if (err instanceof Rollback) return err.checks;
    throw err;
  }
  return [];
}
