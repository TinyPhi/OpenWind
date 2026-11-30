/**
 * Tenant isolation for the temporal scheduler tick —
 * docs/specs/temporal-scheduler.md T14, R2/R7. Runs schedulerTick() end to
 * end against a real Postgres instance (no mocking of @platform/db),
 * proving the worker only ever creates tickets in the tenant that owns each
 * due schedule_rule, even when multiple tenants have rules due in the same
 * tick.
 */

import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { inArray, eq } from "drizzle-orm";
import {
  db,
  tenants,
  entityInstances,
  entityTypes,
  entityFields,
  scheduleRules,
  scheduleExecutions,
  adminAuditLog,
  tenantUsers,
} from "@platform/db";
import { createEntityType } from "@platform/entity-engine";
import type { EntityType } from "@platform/entity-engine";
import { env } from "@platform/config";
import { schedulerTick } from "../../src/schedule-tick-worker.js";

const TENANT_A = "aaaaaaaa-2222-4000-a000-000000000001";
const TENANT_B = "bbbbbbbb-2222-4000-b000-000000000002";
// Real-shaped Zitadel user ids (numeric, not UUIDs).
const USER_A = "395069484982800001";
const USER_B = "395069484982800002";

let entityTypeA: EntityType;
let entityTypeB: EntityType;
let ruleAId: string;
let ruleBId: string;

beforeAll(async () => {
  await db.insert(tenants).values([
    {
      id: TENANT_A,
      name: "Schedule Tick Isolation A",
      slug: `schedule-tick-isolation-a-${TENANT_A}`,
    },
    {
      id: TENANT_B,
      name: "Schedule Tick Isolation B",
      slug: `schedule-tick-isolation-b-${TENANT_B}`,
    },
  ]);

  // validateScheduleRuleRefs (packages/scheduler) requires the referenced
  // entity type be named exactly "ticket" (temporal-scheduler is scoped to
  // auto-creating tickets only, per docs/specs/temporal-scheduler.md §C) --
  // tenant-scoped, so each tenant can have its own "ticket" entity type here
  // without colliding.
  entityTypeA = await createEntityType(db, TENANT_A, {
    name: "ticket",
    plural: "tickets",
    allowCustomFields: true,
  });
  entityTypeB = await createEntityType(db, TENANT_B, {
    name: "ticket",
    plural: "tickets",
    allowCustomFields: true,
  });

  // Mandate-fields templates require a valid assignedTo, cross-tenant
  // validated against tenant_users (packages/scheduler/src/cross-tenant-refs.ts).
  await db.insert(tenantUsers).values([
    { tenantId: TENANT_A, userId: USER_A },
    { tenantId: TENANT_B, userId: USER_B },
  ]);

  const [ruleA] = await db
    .insert(scheduleRules)
    .values({
      tenantId: TENANT_A,
      name: "Weekly review A",
      cronExpr: "* * * * *",
      timezone: "UTC",
      entityTypeId: entityTypeA.id,
      template: {
        title: "Weekly review",
        assignedTo: USER_A,
        due_days: 3,
        remark: "Auto-created weekly review",
      },
      status: "active",
      nextFireAt: new Date(Date.now() - 1000),
      createdBy: "u-a",
    })
    .returning({ id: scheduleRules.id });
  const [ruleB] = await db
    .insert(scheduleRules)
    .values({
      tenantId: TENANT_B,
      name: "Weekly review B",
      cronExpr: "* * * * *",
      timezone: "UTC",
      entityTypeId: entityTypeB.id,
      template: {
        title: "Weekly review",
        assignedTo: USER_B,
        due_days: 3,
        remark: "Auto-created weekly review",
      },
      status: "active",
      nextFireAt: new Date(Date.now() - 1000),
      createdBy: "u-b",
    })
    .returning({ id: scheduleRules.id });
  ruleAId = ruleA!.id;
  ruleBId = ruleB!.id;
});

afterAll(async () => {
  await db
    .delete(scheduleExecutions)
    .where(inArray(scheduleExecutions.ruleId, [ruleAId, ruleBId]));
  await db
    .delete(scheduleRules)
    .where(inArray(scheduleRules.id, [ruleAId, ruleBId]));
  await db
    .delete(entityInstances)
    .where(
      inArray(entityInstances.entityTypeId, [entityTypeA.id, entityTypeB.id]),
    );
  await db
    .delete(adminAuditLog)
    .where(inArray(adminAuditLog.tenantId, [TENANT_A, TENANT_B]));
  // PR #659 review (Vijit), S7: entityTypes created in beforeAll were never
  // cleaned up, leaking rows into long-lived CI databases. entity_fields
  // (the auto-seeded required "title" field -- entity-types.ts) references
  // entity_types and must be deleted first or the entityTypes delete below
  // fails its FK constraint.
  await db
    .delete(entityFields)
    .where(
      inArray(entityFields.entityTypeId, [entityTypeA.id, entityTypeB.id]),
    );
  await db
    .delete(entityTypes)
    .where(inArray(entityTypes.id, [entityTypeA.id, entityTypeB.id]));
  await db
    .delete(tenantUsers)
    .where(inArray(tenantUsers.tenantId, [TENANT_A, TENANT_B]));
  await db.delete(tenants).where(inArray(tenants.id, [TENANT_A, TENANT_B]));
});

describe("schedulerTick — tenant isolation", () => {
  it("creates each rule's ticket only in its own tenant, never crossing over", async () => {
    await schedulerTick();

    const instancesA = await db
      .select({ id: entityInstances.id, tenantId: entityInstances.tenantId })
      .from(entityInstances)
      .where(eq(entityInstances.entityTypeId, entityTypeA.id));
    const instancesB = await db
      .select({ id: entityInstances.id, tenantId: entityInstances.tenantId })
      .from(entityInstances)
      .where(eq(entityInstances.entityTypeId, entityTypeB.id));

    expect(instancesA).toHaveLength(1);
    expect(instancesA[0]?.tenantId).toBe(TENANT_A);
    expect(instancesB).toHaveLength(1);
    expect(instancesB[0]?.tenantId).toBe(TENANT_B);

    const executionsA = await db
      .select({
        tenantId: scheduleExecutions.tenantId,
        status: scheduleExecutions.status,
      })
      .from(scheduleExecutions)
      .where(eq(scheduleExecutions.ruleId, ruleAId));
    const executionsB = await db
      .select({
        tenantId: scheduleExecutions.tenantId,
        status: scheduleExecutions.status,
      })
      .from(scheduleExecutions)
      .where(eq(scheduleExecutions.ruleId, ruleBId));

    expect(executionsA).toHaveLength(1);
    expect(executionsA[0]?.tenantId).toBe(TENANT_A);
    expect(executionsA[0]?.status).toBe("success");
    expect(executionsB).toHaveLength(1);
    expect(executionsB[0]?.tenantId).toBe(TENANT_B);
    expect(executionsB[0]?.status).toBe("success");
  });
});

// ADR-017 addendum 2026-11-30, Decision A2: the minimum fire interval. Rule A is "* * * * *", which
// the floor must thin; the file's own config runs with a floor of one minute.
describe("schedulerTick — minimum fire interval (ADR-017 Decision A2)", () => {
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;

  async function makeRuleADue(slot: Date, catchUp = false): Promise<void> {
    await db
      .delete(scheduleExecutions)
      .where(eq(scheduleExecutions.ruleId, ruleAId));
    await db
      .update(scheduleRules)
      .set({ nextFireAt: slot, catchUp, status: "active" })
      .where(eq(scheduleRules.id, ruleAId));
  }

  async function nextFireOfRuleA(): Promise<Date> {
    const [row] = await db
      .select({ nextFireAt: scheduleRules.nextFireAt })
      .from(scheduleRules)
      .where(eq(scheduleRules.id, ruleAId));
    return row!.nextFireAt!;
  }

  afterEach(() => {
    env.SCHEDULE_MIN_INTERVAL_MINUTES = 1;
  });

  it("pushes a per-minute rule's next fire out by the floor, not by a minute", async () => {
    env.SCHEDULE_MIN_INTERVAL_MINUTES = 60;
    const slot = new Date(Math.floor(Date.now() / MINUTE) * MINUTE - MINUTE);
    await makeRuleADue(slot);

    await schedulerTick();

    const next = await nextFireOfRuleA();
    expect(next.getTime()).toBeGreaterThanOrEqual(slot.getTime() + HOUR);
    expect(next.getTime()).toBeLessThan(slot.getTime() + HOUR + 2 * MINUTE);
  });

  it("is unchanged for a floor of one minute (control)", async () => {
    env.SCHEDULE_MIN_INTERVAL_MINUTES = 1;
    const slot = new Date(Math.floor(Date.now() / MINUTE) * MINUTE - MINUTE);
    await makeRuleADue(slot);

    await schedulerTick();

    const next = await nextFireOfRuleA();
    expect(next.getTime()).toBeLessThan(slot.getTime() + 5 * MINUTE);
  });

  it("thins a catch-up window to the floor: three hours missed is a few fires, not the cap", async () => {
    const slot = new Date(Math.floor(Date.now() / MINUTE) * MINUTE - 3 * HOUR);

    env.SCHEDULE_MIN_INTERVAL_MINUTES = 60;
    await makeRuleADue(slot);
    await schedulerTick();
    const thinned = await db
      .select({ id: scheduleExecutions.id })
      .from(scheduleExecutions)
      .where(eq(scheduleExecutions.ruleId, ruleAId));

    env.SCHEDULE_MIN_INTERVAL_MINUTES = 1;
    await makeRuleADue(slot);
    await schedulerTick();
    const plain = await db
      .select({ id: scheduleExecutions.id })
      .from(scheduleExecutions)
      .where(eq(scheduleExecutions.ruleId, ruleAId));

    expect(thinned.length).toBeLessThanOrEqual(4);
    expect(plain.length).toBeGreaterThan(10);
  });
});
