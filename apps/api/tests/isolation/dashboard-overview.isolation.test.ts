/**
 * Isolation tests for GET /dashboard/overview (docs/specs/overview-dashboard.md). Real Postgres, no
 * mocks: records, states and transitions are seeded directly, `buildOverview` is called with a fixed
 * clock for the numbers, and the real handler is mounted with a fake auth context for the role gate
 * and the query validation.
 *
 * Tenant B has tickets of its own, a workflow of its own and a person with the same user id as one in
 * tenant A, so a query that ignored the tenant would change tenant A's numbers or names.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import {
  db,
  tenants,
  tenantUsers,
  entityTypes,
  entityInstances,
  workflows,
  workflowStates,
  workflowEvents,
} from "@platform/db";
import type { AuthContext } from "@platform/auth";
import { getCacheRedis } from "@platform/redis";
import {
  overviewHandler,
  buildOverview,
  OVERVIEW_MAX_WORKFLOWS,
} from "../../src/routes/dashboard/overview.js";

const TENANT_A = "aaaaaaaa-0000-4000-a000-000000000081";
const TENANT_B = "bbbbbbbb-0000-4000-b000-000000000082";
const TENANT_C = "cccccccc-0000-4000-c000-000000000083";
const TENANT_D = "dddddddd-0000-4000-d000-000000000084";
const TENANT_E = "eeeeeeee-0000-4000-e000-000000000085"; // no workflows at all
const TENANT_F = "ffffffff-0000-4000-f000-000000000086"; // 260 workflows, and states that share a label
const NOW = new Date("2026-12-10T12:00:00Z");
const U1 = "ovw-user-1";

let entityTypeId: string;
let workflowA: string;
let workflowB: string;
let workflowC: string;
let workflowD: string;
let workflowFAlpha: string;

function at(iso: string): Date {
  return new Date(`${iso}Z`);
}

async function addWorkflow(tenantId: string): Promise<string> {
  const [wf] = await db
    .insert(workflows)
    .values({
      tenantId,
      entityTypeId,
      name: `Overview ${tenantId.slice(0, 4)}`,
      initialState: "open",
    })
    .returning({ id: workflows.id });
  if (!wf) throw new Error("workflow insert failed");
  await db.insert(workflowStates).values([
    {
      tenantId,
      workflowId: wf.id,
      name: "open",
      label: "Open",
      color: "#3b82f6",
      slaHours: 12,
      sortOrder: 0,
    },
    {
      tenantId,
      workflowId: wf.id,
      name: "in_progress",
      label: "In progress",
      color: "#f59e0b",
      slaHours: 72,
      sortOrder: 1,
    },
    {
      tenantId,
      workflowId: wf.id,
      name: "resolved",
      label: "Resolved",
      color: "#10b981",
      isTerminal: true,
      sortOrder: 2,
    },
  ]);
  return wf.id;
}

/** A workflow whose states are given as [name, label, colour], none terminal, in that order. */
async function addStates(
  tenantId: string,
  name: string,
  states: Array<[string, string, string]>,
): Promise<string> {
  const [type] = await db
    .insert(entityTypes)
    .values({
      tenantId,
      name: `ovw_${name.toLowerCase()}`,
      plural: `ovw_${name.toLowerCase()}s`,
      allowCustomFields: true,
    })
    .returning({ id: entityTypes.id });
  if (!type) throw new Error("entity type insert failed");
  const [wf] = await db
    .insert(workflows)
    .values({
      tenantId,
      entityTypeId: type.id,
      name,
      initialState: states[0]?.[0] ?? "open",
    })
    .returning({ id: workflows.id });
  if (!wf) throw new Error("workflow insert failed");
  await db.insert(workflowStates).values(
    states.map(([stateName, label, color], i) => ({
      tenantId,
      workflowId: wf.id,
      name: stateName,
      label,
      color,
      sortOrder: i,
    })),
  );
  return wf.id;
}

async function ticket(
  tenantId: string,
  workflowId: string | null,
  state: string,
  createdAt: string,
  extra: Partial<typeof entityInstances.$inferInsert> = {},
): Promise<string> {
  const [row] = await db
    .insert(entityInstances)
    .values({
      tenantId,
      entityTypeId,
      workflowId,
      currentState: state,
      fields: {},
      createdAt: at(createdAt),
      ...extra,
    })
    .returning({ id: entityInstances.id });
  if (!row) throw new Error("ticket insert failed");
  return row.id;
}

async function resolve(
  tenantId: string,
  workflowId: string,
  instanceId: string,
  when: string,
): Promise<void> {
  await db.insert(workflowEvents).values({
    tenantId,
    instanceId,
    workflowId,
    fromState: "open",
    toState: "resolved",
    triggeredBy: "user",
    actorId: U1,
    createdAt: at(when),
  });
}

function app(
  auth: Partial<AuthContext> & { roles: string[]; tenantId: string },
): Hono {
  const a = new Hono<{ Variables: { auth: AuthContext } }>();
  a.use("*", async (c: Context, next: Next) => {
    c.set("auth", {
      userId: "ovw-caller",
      email: "caller@example.invalid",
      displayName: "Caller",
      ...auth,
    } as AuthContext);
    await next();
  });
  a.get("/overview", ...overviewHandler);
  return a;
}

const created: string[] = [];

// The route keeps its answer for a minute (overview-cache.ts); the tenants here are fixed ids, so a run
// would otherwise read what the last one stored.
// SCAN looks at about COUNT keys a call, so on a Redis with many keys one call can match nothing and still
// hand back a cursor: it has to be followed to the end.
async function overviewCacheKeys(pattern: string): Promise<string[]> {
  const redis = getCacheRedis();
  const found: string[] = [];
  let cursor = "0";
  do {
    const [next, keys] = await redis.scan(
      cursor,
      "MATCH",
      pattern,
      "COUNT",
      500,
    );
    found.push(...keys);
    cursor = next;
  } while (cursor !== "0");
  return found;
}

async function clearOverviewCache(): Promise<void> {
  for (const tenantId of [
    TENANT_A,
    TENANT_B,
    TENANT_C,
    TENANT_D,
    TENANT_E,
    TENANT_F,
  ]) {
    const keys = await overviewCacheKeys(`overview:*:${tenantId}:*`);
    if (keys.length > 0) await getCacheRedis().del(...keys);
  }
}

beforeAll(async () => {
  await clearOverviewCache();
  await db.insert(tenants).values([
    { id: TENANT_A, name: "OVW A", slug: `ovw-a-${Date.now()}` },
    { id: TENANT_B, name: "OVW B", slug: `ovw-b-${Date.now()}` },
    { id: TENANT_C, name: "OVW C", slug: `ovw-c-${Date.now()}` },
    { id: TENANT_D, name: "OVW D", slug: `ovw-d-${Date.now()}` },
    { id: TENANT_E, name: "OVW E", slug: `ovw-e-${Date.now()}` },
    { id: TENANT_F, name: "OVW F", slug: `ovw-f-${Date.now()}` },
  ]);
  const [et] = await db
    .insert(entityTypes)
    .values({
      tenantId: null,
      name: `ovw_${Date.now()}`,
      plural: `ovws_${Date.now()}`,
      allowCustomFields: true,
    })
    .returning();
  if (!et) throw new Error("entity type insert failed");
  entityTypeId = et.id;
  workflowA = await addWorkflow(TENANT_A);
  workflowB = await addWorkflow(TENANT_B);
  workflowD = await addWorkflow(TENANT_D);

  // Tenant D: nine assignees, so one is outside the top 8. Eight have two open records each, "ovw-low" has one,
  // and one record is unassigned.
  for (let i = 1; i <= 8; i++) {
    for (let j = 0; j < 2; j++) {
      await ticket(TENANT_D, workflowD, "open", "2026-12-09T10:00:00", {
        assignedTo: `ovw-top-${i}`,
      });
    }
  }
  await ticket(TENANT_D, workflowD, "open", "2026-12-09T10:00:00", {
    assignedTo: "ovw-low",
  });
  await ticket(TENANT_D, workflowD, "open", "2026-12-09T10:00:00");

  // Tenant F: more active workflows than the filter lists, and states that share a label. Names sort
  // Alpha, Beta, Bulk 000 onward, and Gamma after the last Bulk one.
  // A tenant has one workflow per entity type, so each workflow here gets an entity type of its own.
  const bulkTypes = await db
    .insert(entityTypes)
    .values(
      Array.from({ length: 260 }, (_, i) => ({
        tenantId: TENANT_F,
        name: `ovw_bulk_${i}`,
        plural: `ovw_bulks_${i}`,
        allowCustomFields: true,
      })),
    )
    .returning({ id: entityTypes.id });
  await db.insert(workflows).values(
    bulkTypes.map((t, i) => ({
      tenantId: TENANT_F,
      entityTypeId: t.id,
      name: `Bulk ${String(i).padStart(3, "0")}`,
      initialState: "open",
    })),
  );
  const blue = "#3b82f6";
  const amber = "#f59e0b";
  const alpha = await addStates(TENANT_F, "Alpha", [
    ["open", "Open", blue],
    ["review_a", "Review", amber],
    ["review_b", "Review", amber],
  ]);
  const beta = await addStates(TENANT_F, "Beta", [
    ["open", "Open", blue],
    ["waiting", "Waiting", "#ef4444"],
  ]);
  const gamma = await addStates(TENANT_F, "Gamma", [
    ["waiting", "Waiting", "#10b981"],
  ]);
  workflowFAlpha = alpha;
  for (const [wf, state, times] of [
    [alpha, "open", 2],
    [alpha, "review_a", 1],
    [alpha, "review_b", 1],
    [beta, "open", 1],
    [beta, "waiting", 1],
    [gamma, "waiting", 1],
  ] as const) {
    for (let i = 0; i < times; i++) {
      await ticket(TENANT_F, wf, state, "2026-12-09T10:00:00");
    }
  }

  // Tenant C: three open states, one with no SLA, one with a zero SLA and one with a real SLA, and an old
  // open record in each. Only the last may count as past SLA.
  const [wfC] = await db
    .insert(workflows)
    .values({
      tenantId: TENANT_C,
      entityTypeId,
      name: "Overview C",
      initialState: "waiting",
    })
    .returning({ id: workflows.id });
  if (!wfC) throw new Error("workflow insert failed");
  workflowC = wfC.id;
  await db.insert(workflowStates).values([
    {
      tenantId: TENANT_C,
      workflowId: workflowC,
      name: "waiting",
      label: "Waiting",
      sortOrder: 0,
    },
    {
      tenantId: TENANT_C,
      workflowId: workflowC,
      name: "paused",
      label: "Paused",
      slaHours: 0,
      sortOrder: 1,
    },
    {
      tenantId: TENANT_C,
      workflowId: workflowC,
      name: "doing",
      label: "Doing",
      slaHours: 24,
      sortOrder: 2,
    },
  ]);
  for (const state of ["waiting", "paused", "doing"]) {
    await ticket(TENANT_C, workflowC, state, "2026-11-30T10:00:00");
  }

  await db.insert(tenantUsers).values([
    { tenantId: TENANT_A, userId: U1, displayName: "Asha from A" },
    { tenantId: TENANT_B, userId: U1, displayName: "Someone Else in B" },
  ]);

  // Tenant A. Fixed clock: 2026-12-10T12:00Z; a 7-day window starts 12-03T12:00, the one before 11-26T12:00.
  created.push(
    // open, 18 hours old, overdue, high severity, Asha's
    await ticket(TENANT_A, workflowA, "open", "2026-12-09T18:00:00", {
      dueDate: at("2026-12-08T09:00:00"),
      severity: "high",
      assignedTo: U1,
      fields: { subject: "Reset password" },
    }),
    // in progress, about 5 days old, due later, no severity, Asha's
    await ticket(TENANT_A, workflowA, "in_progress", "2026-12-05T10:00:00", {
      dueDate: at("2026-12-20T09:00:00"),
      assignedTo: U1,
      fields: { title: "Printer jam" },
    }),
    // open, 20 days old, unassigned, medium; re-opened 2 days ago (see the event below). Its `name` is a
    // line-items-shaped object, not text: it must not become the title.
    await ticket(TENANT_A, workflowA, "open", "2026-11-20T10:00:00", {
      severity: "medium",
      fields: { name: { rows: [{ code: "X" }] } },
    }),
  );
  // The 20-day-old record entered "open" again on 12-08T12:00: past SLA is counted from there (48 h in
  // the state, 36 h past a 12 h SLA), not from its creation.
  await db.insert(workflowEvents).values({
    tenantId: TENANT_A,
    instanceId: created[2] as string, // pushed just above, in this order
    workflowId: workflowA,
    fromState: "resolved",
    toState: "open",
    triggeredBy: "user",
    actorId: U1,
    createdAt: at("2026-12-08T12:00:00"),
  });
  // Events that are not transitions, stored with the current state on both sides: a comment on the
  // in-progress record 4 hours ago, a severity change on the open one 1 hour ago. They must not restart
  // the past-SLA clock (#1352 review): both records stay in every figure with the same hours.
  await db.insert(workflowEvents).values([
    {
      tenantId: TENANT_A,
      instanceId: created[1] as string,
      workflowId: workflowA,
      fromState: "in_progress",
      toState: "in_progress",
      triggeredBy: "user",
      actorId: U1,
      comment: "a comment on a breached ticket",
      metadata: { type: "comment" },
      createdAt: at("2026-12-10T08:00:00"),
    },
    {
      tenantId: TENANT_A,
      instanceId: created[0] as string,
      workflowId: workflowA,
      fromState: "open",
      toState: "open",
      triggeredBy: "user",
      actorId: U1,
      metadata: { type: "severity_change" },
      createdAt: at("2026-12-10T11:00:00"),
    },
  ]);
  const resolvedNow = await ticket(
    TENANT_A,
    workflowA,
    "resolved",
    "2026-12-04T08:00:00",
  );
  await resolve(TENANT_A, workflowA, resolvedNow, "2026-12-06T08:00:00");
  const resolvedBefore = await ticket(
    TENANT_A,
    workflowA,
    "resolved",
    "2026-11-28T08:00:00",
  );
  await resolve(TENANT_A, workflowA, resolvedBefore, "2026-11-30T08:00:00");
  created.push(resolvedNow, resolvedBefore);
  // left out: a deleted ticket, a record with no workflow
  created.push(
    await ticket(TENANT_A, workflowA, "open", "2026-12-09T10:00:00", {
      deletedAt: at("2026-12-09T11:00:00"),
    }),
    await ticket(TENANT_A, null, "open", "2026-12-09T10:00:00"),
  );

  // Tenant B: must never show in A's numbers.
  created.push(
    await ticket(TENANT_B, workflowB, "open", "2026-12-09T18:00:00", {
      assignedTo: U1,
      severity: "critical",
      dueDate: at("2026-12-01T09:00:00"),
    }),
    await ticket(TENANT_B, workflowB, "open", "2026-12-08T18:00:00", {
      assignedTo: U1,
    }),
  );
});

afterAll(async () => {
  await clearOverviewCache();
  const all = [TENANT_A, TENANT_B, TENANT_C, TENANT_D, TENANT_E, TENANT_F];
  await db.delete(workflowEvents).where(inArray(workflowEvents.tenantId, all));
  await db
    .delete(entityInstances)
    .where(inArray(entityInstances.tenantId, all));
  await db.delete(workflowStates).where(inArray(workflowStates.tenantId, all));
  await db.delete(workflows).where(inArray(workflows.tenantId, all));
  await db.delete(entityTypes).where(inArray(entityTypes.tenantId, all));
  await db.delete(tenantUsers).where(inArray(tenantUsers.tenantId, all));
  await db.delete(tenants).where(inArray(tenants.id, all));
  await db.delete(entityTypes).where(eq(entityTypes.id, entityTypeId));
});

describe("buildOverview numbers (tenant A, 7 days, fixed clock)", () => {
  it("counts open, overdue, created and resolved, against the previous period", async () => {
    const o = await buildOverview(TENANT_A, 7, undefined, NOW);
    expect(o.kpis.open).toBe(3);
    expect(o.kpis.overdue).toBe(1);
    expect(o.kpis.created).toEqual({ current: 3, previous: 1 });
    expect(o.kpis.resolved).toEqual({ current: 1, previous: 1 });
    expect(o.kpis.avgResolutionHours).toBe(48);
  });

  it("gives a zero-filled day series of the right length with the right days", async () => {
    const o = await buildOverview(TENANT_A, 7, undefined, NOW);
    expect(o.series).toHaveLength(7);
    expect(o.series[0]?.day).toBe("2026-12-04");
    expect(o.series[6]?.day).toBe("2026-12-10");
    const by = new Map(o.series.map((d) => [d.day, d]));
    expect(by.get("2026-12-04")).toEqual({
      day: "2026-12-04",
      created: 1,
      resolved: 0,
    });
    expect(by.get("2026-12-05")?.created).toBe(1);
    expect(by.get("2026-12-06")?.resolved).toBe(1);
    expect(by.get("2026-12-09")?.created).toBe(1);
    expect(by.get("2026-12-07")).toEqual({
      day: "2026-12-07",
      created: 0,
      resolved: 0,
    });
  });

  it("counts by state in the workflow's order, with the terminal flag", async () => {
    const o = await buildOverview(TENANT_A, 7, undefined, NOW);
    expect(o.byState.map((s) => [s.label, s.count, s.isTerminal])).toEqual([
      ["Open", 2, false],
      ["In progress", 1, false],
      ["Resolved", 2, true],
    ]);
  });

  it("counts open work by severity, age and assignee", async () => {
    const o = await buildOverview(TENANT_A, 7, undefined, NOW);
    expect(
      Object.fromEntries(o.bySeverity.map((s) => [s.severity, s.count])),
    ).toEqual({ high: 1, unset: 1, medium: 1 });
    expect(Object.fromEntries(o.aging.map((a) => [a.bucket, a.count]))).toEqual(
      {
        under_1d: 1,
        "1_to_3d": 0,
        "3_to_7d": 1,
        "7_to_14d": 0,
        over_14d: 1,
      },
    );
    expect(o.workload).toEqual([
      { userId: U1, name: "Asha from A", count: 2 },
      { userId: null, name: null, count: 1 },
    ]);
  });

  it("keeps a breached record in every figure when a comment or another event that is not a transition follows (#1352)", async () => {
    // The in-progress record had a comment 4 hours ago and the open one a severity change 1 hour ago. Counted
    // from those events they would be 4 h and 1 h in their state, inside the SLA, and would drop out.
    const o = await buildOverview(TENANT_A, 7, undefined, NOW);
    expect(o.kpis.pastSla).toBe(3);
    expect(o.byWorkflow[0]?.pastSla).toBe(3);
    expect(o.needsAttention.map((r) => [r.id, r.hoursPastSla])).toEqual([
      [created[1], 50],
      [created[2], 36],
      [created[0], 6],
    ]);
  });

  it("never counts an open state with no SLA, or with an SLA of zero hours, as past SLA (#1352)", async () => {
    const o = await buildOverview(TENANT_C, 30, undefined, NOW);
    expect(o.kpis.open).toBe(3);
    expect(o.kpis.pastSla).toBe(1);
    expect(o.needsAttention.map((r) => r.stateLabel)).toEqual(["Doing"]);
    expect(o.byWorkflow.map((w) => [w.open, w.pastSla])).toEqual([[3, 1]]);
  });

  it("leaves out a deleted ticket and a record with no workflow", async () => {
    const o = await buildOverview(TENANT_A, 30, undefined, NOW);
    expect(o.byState.reduce((sum, s) => sum + s.count, 0)).toBe(5);
  });

  it("lists only this tenant's workflows", async () => {
    const o = await buildOverview(TENANT_A, 7, undefined, NOW);
    expect(o.workflows.map((w) => w.id)).toEqual([workflowA]);
  });

  it("counts open records past their state's SLA from the latest entry into the state, not from creation (#1341)", async () => {
    const o = await buildOverview(TENANT_A, 7, undefined, NOW);
    // r1: open 18 h, SLA 12 h -> 6 h past. r2: in progress 122 h (created, no event), SLA 72 h -> 50 h past.
    // r3: re-opened 48 h ago, SLA 12 h -> 36 h past (from creation it would be 458 h).
    expect(o.kpis.pastSla).toBe(3);
    expect(
      o.needsAttention.map((r) => [r.id, r.stateLabel, r.hoursPastSla]),
    ).toEqual([
      [created[1], "In progress", 50],
      [created[2], "Open", 36],
      [created[0], "Open", 6],
    ]);
    expect(o.needsAttention.every((r) => r.workflowId === workflowA)).toBe(
      true,
    );
  });

  it("titles a needs-attention row from subject, title or name, and only when it is text", async () => {
    const o = await buildOverview(TENANT_A, 7, undefined, NOW);
    expect(o.needsAttention.map((r) => r.title)).toEqual([
      "Printer jam",
      null,
      "Reset password",
    ]);
  });

  it("gives one row per workflow with the same numbers as the headline figures (#1341)", async () => {
    const o = await buildOverview(TENANT_A, 7, undefined, NOW);
    expect(o.byWorkflow).toEqual([
      {
        workflowId: workflowA,
        name: expect.stringContaining("Overview"),
        isActive: true,
        total: 5,
        open: 3,
        closed: 2,
        overdue: 1,
        pastSla: 3,
      },
    ]);
    const sum = (key: "open" | "overdue" | "pastSla"): number =>
      o.byWorkflow.reduce((acc, w) => acc + w[key], 0);
    expect(sum("open")).toBe(o.kpis.open);
    expect(sum("overdue")).toBe(o.kpis.overdue);
    expect(sum("pastSla")).toBe(o.kpis.pastSla);
  });

  it("a state with no SLA never counts as past SLA", async () => {
    const o = await buildOverview(TENANT_A, 7, undefined, NOW);
    expect(o.needsAttention.map((r) => r.stateLabel)).not.toContain("Resolved");
  });

  it("lists the newest records first, any state, with title, assignee name and UTC creation time (#1341 step 2)", async () => {
    const o = await buildOverview(TENANT_A, 7, undefined, NOW);
    // Five records in scope (the deleted one and the one with no workflow are left out), newest first.
    expect(
      o.recent.map((r) => [r.title, r.stateLabel, r.assigneeName, r.createdAt]),
    ).toEqual([
      ["Reset password", "Open", "Asha from A", "2026-12-09T18:00:00Z"],
      ["Printer jam", "In progress", "Asha from A", "2026-12-05T10:00:00Z"],
      [null, "Resolved", null, "2026-12-04T08:00:00Z"],
      [null, "Resolved", null, "2026-11-28T08:00:00Z"],
      [null, "Open", null, "2026-11-20T10:00:00Z"],
    ]);
    expect(o.recent.map((r) => r.assignedTo)).toEqual([
      U1,
      U1,
      null,
      null,
      null,
    ]);
    expect(o.recent.every((r) => r.workflowId === workflowA)).toBe(true);
  });
});

describe("workload by person is for admins (#1341, owner decision 2026-12-21)", () => {
  const asAdmin = { userId: "ovw-low", isAdmin: true };
  const asAgent = (userId: string) => ({ userId, isAdmin: false });

  it("shows an admin the top 8 assignees, whoever the admin is", async () => {
    const o = await buildOverview(TENANT_D, 7, undefined, NOW, asAdmin);
    expect(o.workload).toHaveLength(8);
    expect(o.workload.every((w) => w.count === 2)).toBe(true);
    expect(o.workload.map((w) => w.userId)).not.toContain("ovw-low");
  });

  it("shows an agent only their own row and the unassigned row", async () => {
    const o = await buildOverview(
      TENANT_D,
      7,
      undefined,
      NOW,
      asAgent("ovw-top-3"),
    );
    expect(o.workload).toEqual([
      { userId: "ovw-top-3", name: null, count: 2 },
      { userId: null, name: null, count: 1 },
    ]);
  });

  it("still shows an agent who is outside the top 8 their own count", async () => {
    const o = await buildOverview(
      TENANT_D,
      7,
      undefined,
      NOW,
      asAgent("ovw-low"),
    );
    expect(o.workload).toEqual([
      { userId: "ovw-low", name: null, count: 1 },
      { userId: null, name: null, count: 1 },
    ]);
  });

  it("shows an agent with no work only the unassigned row, and no one else's", async () => {
    const o = await buildOverview(
      TENANT_D,
      7,
      undefined,
      NOW,
      asAgent("ovw-nobody"),
    );
    expect(o.workload).toEqual([{ userId: null, name: null, count: 1 }]);
  });

  it("does not change any other figure for an agent", async () => {
    const all = await buildOverview(TENANT_D, 7, undefined, NOW, asAdmin);
    const mine = await buildOverview(
      TENANT_D,
      7,
      undefined,
      NOW,
      asAgent("ovw-low"),
    );
    expect({ ...mine, workload: [] }).toEqual({ ...all, workload: [] });
  });

  it("applies through the route: an agent gets their own row, an admin the top 8, a user with both roles is an admin", async () => {
    const get = async (roles: string[]) => {
      const res = await app({
        tenantId: TENANT_D,
        roles,
        userId: "ovw-low",
      }).request("/overview?days=90");
      expect(res.status).toBe(200);
      return ((await res.json()) as { data: { workload: unknown[] } }).data
        .workload;
    };
    expect(await get(["agent"])).toHaveLength(2);
    expect(await get(["admin"])).toHaveLength(8);
    expect(await get(["agent", "admin"])).toHaveLength(8);
  });

  it("never serves one viewer the workload that was kept for another (cache key)", async () => {
    await clearOverviewCache();
    const get = async (roles: string[], userId: string) => {
      const res = await app({ tenantId: TENANT_D, roles, userId }).request(
        "/overview?days=90",
      );
      expect(res.status).toBe(200);
      return ((await res.json()) as { data: { workload: unknown[] } }).data
        .workload;
    };
    // The admin's answer is kept first; the agent must not be handed it, and the reverse.
    expect(await get(["admin"], "ovw-admin")).toHaveLength(8);
    expect(await get(["agent"], "ovw-low")).toHaveLength(2);
    expect(await get(["admin"], "ovw-admin-2")).toHaveLength(8);
    await clearOverviewCache();
    expect(await get(["agent"], "ovw-low")).toHaveLength(2);
    expect(await get(["admin"], "ovw-admin")).toHaveLength(8);
    // Two agents have their own entries: the second sees only their own row and the unassigned one.
    const other = await get(["agent"], "ovw-nobody");
    expect(other).toHaveLength(1);
    expect(other).not.toEqual(await get(["agent"], "ovw-low"));
  });
});

describe("a tenant with no workflows (#1341)", () => {
  it("returns zero counts, empty lists and a zero-filled series", async () => {
    const o = await buildOverview(TENANT_E, 7, undefined, NOW);
    expect(o.kpis).toEqual({
      open: 0,
      overdue: 0,
      pastSla: 0,
      created: { current: 0, previous: 0 },
      resolved: { current: 0, previous: 0 },
      avgResolutionHours: null,
    });
    expect(o.series).toHaveLength(7);
    expect(o.series.every((d) => d.created === 0 && d.resolved === 0)).toBe(
      true,
    );
    // The age buckets are always listed, all at zero.
    expect(o.aging.every((b) => b.count === 0)).toBe(true);
    for (const list of [
      o.workflows,
      o.byState,
      o.bySeverity,
      o.workload,
      o.byWorkflow,
      o.recent,
      o.needsAttention,
    ]) {
      expect(list).toEqual([]);
    }
  });

  it("answers 200 through the route, for an admin and for an agent", async () => {
    for (const roles of [["admin"], ["agent"]]) {
      const res = await app({ tenantId: TENANT_E, roles }).request(
        "/overview?days=30",
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        data: { workflows: unknown[]; byState: unknown[]; series: unknown[] };
      };
      expect(body.data.workflows).toEqual([]);
      expect(body.data.byState).toEqual([]);
      expect(body.data.series).toHaveLength(30);
    }
  });
});

describe("the workflow filter and the per-workflow table list up to the cap (#1341 S1)", () => {
  it("lists more than the 50 it used to, up to the cap, by name", async () => {
    const o = await buildOverview(TENANT_F, 7, undefined, NOW);
    expect(OVERVIEW_MAX_WORKFLOWS).toBe(200);
    expect(o.workflows).toHaveLength(OVERVIEW_MAX_WORKFLOWS);
    // By name: Alpha, Beta, then the Bulk ones; "Gamma" sorts after all 260 of them and is past the cap.
    expect(o.workflows.slice(0, 4).map((w) => w.name)).toEqual([
      "Alpha",
      "Beta",
      "Bulk 000",
      "Bulk 001",
    ]);
    expect(o.workflows.at(-1)?.name).toBe("Bulk 197");
    expect(o.byWorkflow).toHaveLength(OVERVIEW_MAX_WORKFLOWS);
  });

  it("still lists every workflow of a tenant that has fewer than the cap", async () => {
    const o = await buildOverview(TENANT_A, 7, undefined, NOW);
    expect(o.workflows).toHaveLength(1);
  });
});

describe("records by state (#1341 S2)", () => {
  it("with no workflow selected, groups by label and colour across workflows", async () => {
    const o = await buildOverview(TENANT_F, 30, undefined, NOW);
    expect(
      o.byState
        .map((s) => `${s.label} ${s.color} ${s.count}`)
        .sort((a, b) => a.localeCompare(b)),
    ).toEqual([
      // Alpha and Beta share "Open" in the same colour: one bar. The two Review states of Alpha share a
      // label and a colour too: one bar. "Waiting" in two colours: two bars.
      "Open #3b82f6 3",
      "Review #f59e0b 2",
      "Waiting #10b981 1",
      "Waiting #ef4444 1",
    ]);
  });

  it("with a workflow selected, gives one bar per state even when two share a label", async () => {
    const o = await buildOverview(TENANT_F, 30, workflowFAlpha, NOW);
    expect(o.byState.map((s) => `${s.label} ${s.count}`)).toEqual([
      "Open 2",
      "Review 1",
      "Review 1",
    ]);
  });

  it("keeps the order of the workflow's own states when one is selected", async () => {
    const o = await buildOverview(TENANT_A, 7, workflowA, NOW);
    expect(o.byState.map((s) => s.label)).toEqual([
      "Open",
      "In progress",
      "Resolved",
    ]);
  });
});

describe("tenant isolation", () => {
  it("shows tenant B its own numbers and its own name for the shared user id", async () => {
    const o = await buildOverview(TENANT_B, 7, undefined, NOW);
    expect(o.kpis.open).toBe(2);
    expect(o.kpis.overdue).toBe(1);
    expect(o.workload).toEqual([
      { userId: U1, name: "Someone Else in B", count: 2 },
    ]);
    expect(o.workflows.map((w) => w.id)).toEqual([workflowB]);
    expect(o.byWorkflow.map((w) => [w.workflowId, w.open, w.pastSla])).toEqual([
      [workflowB, 2, 2],
    ]);
    expect(o.needsAttention.map((r) => r.workflowId)).toEqual([
      workflowB,
      workflowB,
    ]);
    // Recent: only B's records, and B's own name for the shared user id.
    expect(o.recent.map((r) => [r.workflowId, r.assigneeName])).toEqual([
      [workflowB, "Someone Else in B"],
      [workflowB, "Someone Else in B"],
    ]);
  });

  it("returns nothing for another tenant's workflow id", async () => {
    const o = await buildOverview(TENANT_A, 7, workflowB, NOW);
    expect(o.kpis.open).toBe(0);
    expect(o.kpis.pastSla).toBe(0);
    expect(o.byState).toEqual([]);
    expect(o.workload).toEqual([]);
    expect(o.byWorkflow).toEqual([]);
    expect(o.needsAttention).toEqual([]);
  });

  it("filters to one workflow", async () => {
    const o = await buildOverview(TENANT_A, 7, workflowA, NOW);
    expect(o.kpis.open).toBe(3);
  });
});

describe("GET /dashboard/overview", () => {
  it.each([["agent"], ["admin"]])("answers a %s", async (role) => {
    const res = await app({ tenantId: TENANT_A, roles: [role] }).request(
      "/overview?days=7",
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { days: number; kpis: { open: number } };
    };
    expect(body.data.days).toBe(7);
    expect(typeof body.data.kpis.open).toBe("number");
  });

  it("refuses a customer", async () => {
    const res = await app({ tenantId: TENANT_A, roles: ["user"] }).request(
      "/overview",
    );
    expect(res.status).toBe(403);
  });

  it("defaults to 30 days and refuses a period it does not offer", async () => {
    const ok = await app({ tenantId: TENANT_A, roles: ["agent"] }).request(
      "/overview",
    );
    expect(((await ok.json()) as { data: { days: number } }).data.days).toBe(
      30,
    );
    for (const bad of [
      "days=5",
      "days=abc",
      "days=0",
      "workflowId=not-a-uuid",
    ]) {
      const res = await app({ tenantId: TENANT_A, roles: ["agent"] }).request(
        `/overview?${bad}`,
      );
      expect([400, 422]).toContain(res.status);
    }
  });

  it("keeps the answer for at most a minute, under the caller's own tenant", async () => {
    const res = await app({
      tenantId: TENANT_A,
      roles: ["admin"],
      userId: "ovw-admin-1",
    }).request("/overview?days=7");
    expect(res.status).toBe(200);
    const keys = await overviewCacheKeys(`overview:*:${TENANT_A}:7:*`);
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      const ttl = await getCacheRedis().ttl(key);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(60);
    }
    // A second admin shares the first admin's entry; the answer is the same.
    const again = await app({
      tenantId: TENANT_A,
      roles: ["admin"],
      userId: "ovw-admin-2",
    }).request("/overview?days=7");
    expect(await again.json()).toEqual(await res.json());
  });

  it("scopes the answer to the caller's tenant", async () => {
    const res = await app({ tenantId: TENANT_B, roles: ["agent"] }).request(
      "/overview?days=90",
    );
    const body = (await res.json()) as {
      data: { workflows: Array<{ id: string }> };
    };
    expect(body.data.workflows.map((w) => w.id)).toEqual([workflowB]);
  });
});
