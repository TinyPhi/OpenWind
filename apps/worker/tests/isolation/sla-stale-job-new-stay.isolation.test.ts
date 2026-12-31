/**
 * #1494 (PR #1486 review S-3): an SLA job left in Redis from an earlier stay in a state must not
 * raise a breach for a later stay in the same state. Real Postgres and the real workflow engine:
 * the instance enters `review`, leaves, and enters it again, and the job data for each stay is
 * built from its real `workflow.sla_scheduled` row, as the scheduler builds it. The queue is not
 * involved; the BullMQ worker wrapper is replaced and the processor is called directly.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import {
  db,
  withTenantContext,
  tenants,
  entityInstances,
  entityTypes,
  workflows,
  workflowStates,
  workflowTransitions,
  workflowEvents,
  outboxEvents,
} from "@platform/db";
import { archiveEntity, restoreEntity } from "@platform/entity-engine";
import { executeTransition } from "@platform/workflow-engine";

type Processor = (job: { id: string; data: unknown }) => Promise<void>;

const captured = vi.hoisted(() => ({ processor: null as Processor | null }));

vi.mock("../../src/queues.js", () => ({ connection: {} }));
vi.mock("@platform/telemetry", () => ({
  Worker: class {
    constructor(_queue: string, processor: Processor) {
      captured.processor = processor;
    }
    on(): void {}
  },
}));

await import("../../src/sla-breacher.js");

const TENANT = randomUUID();
const OTHER_TENANT = randomUUID();
const ACTOR = "u-1494-agent";

let entityTypeId: string;
let workflowId: string;
let submitId: string;
let backId: string;
const instanceIds: string[] = [];

async function newInstance(): Promise<string> {
  const [row] = await db
    .insert(entityInstances)
    .values({
      tenantId: TENANT,
      entityTypeId,
      workflowId,
      currentState: "draft",
      fields: {},
      createdBy: ACTOR,
    })
    .returning({ id: entityInstances.id });
  instanceIds.push(row!.id);
  return row!.id;
}

function move(instanceId: string, transitionId: string) {
  return withTenantContext(TENANT, (tx) =>
    executeTransition(tx, TENANT, {
      instanceId,
      transitionId,
      actorId: ACTOR,
      actorRoles: ["agent"],
    }),
  );
}

type SlaRow = { id: string; payload: Record<string, unknown> };

async function scheduledRows(instanceId: string): Promise<SlaRow[]> {
  const rows = await db
    .select({
      id: outboxEvents.id,
      payload: outboxEvents.payload,
      createdAt: outboxEvents.createdAt,
    })
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.tenantId, TENANT),
        eq(outboxEvents.eventType, "workflow.sla_scheduled"),
      ),
    );
  return rows
    .filter(
      (r) => (r.payload as { instanceId?: string }).instanceId === instanceId,
    )
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .map((r) => ({ id: r.id, payload: r.payload as Record<string, unknown> }));
}

function jobFrom(row: SlaRow) {
  const p = row.payload as {
    instanceId: string;
    workflowId: string;
    stateName: string;
    slaHours: number;
    fireAt: string;
  };
  return {
    id: `sla-${row.id}`,
    data: {
      outboxEventId: row.id,
      tenantId: TENANT,
      instanceId: p.instanceId,
      workflowId: p.workflowId,
      stateName: p.stateName,
      slaHours: p.slaHours,
      fireAt: p.fireAt,
    },
  };
}

async function breaches(instanceId: string): Promise<number> {
  const rows = await db
    .select({ payload: outboxEvents.payload })
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.tenantId, TENANT),
        eq(outboxEvents.eventType, "workflow.sla_breached"),
      ),
    );
  return rows.filter(
    (r) => (r.payload as { instanceId?: string }).instanceId === instanceId,
  ).length;
}

beforeAll(async () => {
  await db.insert(tenants).values(
    [TENANT, OTHER_TENANT].map((id) => ({
      id,
      name: `sla-stay ${id}`,
      slug: `sla-stay-${id}`,
    })),
  );
  const [et] = await db
    .insert(entityTypes)
    .values({
      tenantId: null,
      name: `sla_stay_${Date.now()}`,
      plural: `sla_stays_${Date.now()}`,
      allowCustomFields: true,
    })
    .returning({ id: entityTypes.id });
  entityTypeId = et!.id;

  const [wf] = await db
    .insert(workflows)
    .values({
      tenantId: TENANT,
      entityTypeId,
      name: "SLA stay workflow",
      initialState: "draft",
    })
    .returning({ id: workflows.id });
  workflowId = wf!.id;

  await db.insert(workflowStates).values(
    [
      ["draft", null],
      ["review", 4],
    ].map(([name, sla], i) => ({
      tenantId: TENANT,
      workflowId,
      name: name as string,
      label: name as string,
      isTerminal: false,
      slaHours: sla as number | null,
      sortOrder: i,
    })),
  );
  const transitions = await db
    .insert(workflowTransitions)
    .values([
      {
        tenantId: TENANT,
        workflowId,
        fromState: "draft",
        toState: "review",
        label: "submit",
        allowedRoles: [],
        requiresComment: false,
        requiresFields: [],
      },
      {
        tenantId: TENANT,
        workflowId,
        fromState: "review",
        toState: "draft",
        label: "back",
        allowedRoles: [],
        requiresComment: false,
        requiresFields: [],
      },
    ])
    .returning({
      id: workflowTransitions.id,
      label: workflowTransitions.label,
    });
  submitId = transitions.find((t) => t.label === "submit")!.id;
  backId = transitions.find((t) => t.label === "back")!.id;
});

afterAll(async () => {
  if (instanceIds.length > 0) {
    await db
      .delete(workflowEvents)
      .where(inArray(workflowEvents.instanceId, instanceIds));
    await db
      .delete(entityInstances)
      .where(inArray(entityInstances.id, instanceIds));
  }
  await db
    .delete(outboxEvents)
    .where(inArray(outboxEvents.tenantId, [TENANT, OTHER_TENANT]));
  await db
    .delete(workflowTransitions)
    .where(eq(workflowTransitions.tenantId, TENANT));
  await db.delete(workflowStates).where(eq(workflowStates.tenantId, TENANT));
  await db.delete(workflows).where(eq(workflows.tenantId, TENANT));
  await db.delete(entityTypes).where(eq(entityTypes.id, entityTypeId));
  await db.delete(tenants).where(inArray(tenants.id, [TENANT, OTHER_TENANT]));
});

describe("an SLA job from an earlier stay (#1494)", () => {
  it("raises a breach for the only stay in the state", async () => {
    const id = await newInstance();
    await move(id, submitId);
    const [stay1] = await scheduledRows(id);

    await captured.processor!(jobFrom(stay1!));

    expect(await breaches(id)).toBe(1);
  });

  it("raises no breach for a later stay when the job of the earlier stay fires", async () => {
    const id = await newInstance();
    await move(id, submitId); // stay 1 in review
    await move(id, backId); // leaves before the job fires
    await move(id, submitId); // stay 2 in review
    const [stay1, stay2] = await scheduledRows(id);
    expect(stay2).toBeDefined();

    await captured.processor!(jobFrom(stay1!)); // the old job, still in Redis

    expect(await breaches(id)).toBe(0);
  });

  it("raises a breach for the later stay when its own job fires", async () => {
    const id = await newInstance();
    await move(id, submitId);
    await move(id, backId);
    await move(id, submitId);
    const [stay1, stay2] = await scheduledRows(id);

    await captured.processor!(jobFrom(stay1!));
    await captured.processor!(jobFrom(stay2!));

    expect(await breaches(id)).toBe(1);
  });

  it("does not let another tenant's newer row for the same instance id and state suppress a breach", async () => {
    const id = await newInstance();
    await move(id, submitId);
    const [stay1] = await scheduledRows(id);
    await db.insert(outboxEvents).values({
      tenantId: OTHER_TENANT,
      eventType: "workflow.sla_scheduled",
      version: 1,
      payload: {
        instanceId: id,
        workflowId,
        stateName: "review",
        slaHours: 4,
        fireAt: new Date(Date.now() + 4 * 3_600_000).toISOString(),
      },
    });

    await captured.processor!(jobFrom(stay1!));

    expect(await breaches(id)).toBe(1);
  });
});

describe("an SLA job of an archived ticket (#1769)", () => {
  const archive = (id: string) =>
    withTenantContext(TENANT, (tx) => archiveEntity(tx, TENANT, id));
  const restore = (id: string) =>
    withTenantContext(TENANT, (tx) => restoreEntity(tx, TENANT, id));

  it("raises a breach when the ticket was restored before the job fires", async () => {
    const id = await newInstance();
    await move(id, submitId);
    const [stay] = await scheduledRows(id);

    await archive(id);
    await restore(id);
    await captured.processor!(jobFrom(stay!));

    expect(await breaches(id)).toBe(1);
  });

  it("raises none for that stay when the ticket is restored after the job fired, and one for the next stay", async () => {
    const id = await newInstance();
    await move(id, submitId);
    const [stay] = await scheduledRows(id);

    await archive(id);
    await captured.processor!(jobFrom(stay!));
    await restore(id);

    expect(await breaches(id)).toBe(0);
    // Restoring starts no new SLA clock; entering the state again does.
    expect(await scheduledRows(id)).toHaveLength(1);
    await move(id, backId);
    await move(id, submitId);
    const [, nextStay] = await scheduledRows(id);
    await captured.processor!(jobFrom(nextStay!));
    expect(await breaches(id)).toBe(1);
  });
});
