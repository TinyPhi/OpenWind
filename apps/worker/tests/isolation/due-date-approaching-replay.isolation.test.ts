/**
 * docs/specs/due-date.md R7 and B3 (#1503): the approaching job against a real Postgres. A job that
 * runs twice for one scheduled row, or two jobs for the same date (a restore re-arms a second one
 * while the first is still queued), write one `entity.due_date_approaching` event, so the people
 * on the ticket get one warning. Only the BullMQ worker wrapper and the Redis connection are stood
 * in for; the processor is captured and called directly, so each case is deterministic.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import {
  db,
  tenants,
  entityTypes,
  entityInstances,
  outboxEvents,
} from "@platform/db";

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

await import("../../src/due-date-approaching-worker.js");

const TENANT = randomUUID();
const OTHER_TENANT = randomUUID();
const DAY = 86_400_000;

let entityTypeId: string;

async function insertTicket(dueDate: Date | null): Promise<string> {
  const [row] = await db
    .insert(entityInstances)
    .values({
      tenantId: TENANT,
      entityTypeId,
      fields: { title: "Approaching replay" },
      currentState: "open",
      dueDate,
    })
    .returning({ id: entityInstances.id });
  return row!.id;
}

function jobFor(instanceId: string, dueDate: Date, outboxEventId: string) {
  return {
    id: `duedate-approaching-${outboxEventId}`,
    data: {
      outboxEventId,
      tenantId: TENANT,
      instanceId,
      entityTypeId,
      dueDate: dueDate.toISOString(),
    },
  };
}

async function approachingRows(
  instanceId: string,
  tenantId: string = TENANT,
): Promise<number> {
  const rows = await db
    .select({ id: outboxEvents.id })
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.tenantId, tenantId),
        eq(outboxEvents.eventType, "entity.due_date_approaching"),
        sql`${outboxEvents.payload} ->> 'instanceId' = ${instanceId}`,
      ),
    );
  return rows.length;
}

beforeAll(async () => {
  await db.insert(tenants).values([
    {
      id: TENANT,
      name: `approaching ${TENANT}`,
      slug: `approaching-${TENANT}`,
    },
    {
      id: OTHER_TENANT,
      name: `approaching ${OTHER_TENANT}`,
      slug: `approaching-${OTHER_TENANT}`,
    },
  ]);
  const [type] = await db
    .insert(entityTypes)
    .values({
      tenantId: TENANT,
      name: `approaching_replay_${Date.now()}`,
      plural: "approaching_replays",
    })
    .returning({ id: entityTypes.id });
  entityTypeId = type!.id;
});

afterAll(async () => {
  for (const table of ["outbox_events", "entity_instances", "entity_types"]) {
    await db.execute(
      sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (${TENANT}, ${OTHER_TENANT})`,
    );
  }
  await db.execute(
    sql`DELETE FROM tenants WHERE id IN (${TENANT}, ${OTHER_TENANT})`,
  );
});

describe("the approaching job (#1503)", () => {
  it("writes one approaching event for a ticket whose due date has not changed", async () => {
    const due = new Date(Date.now() + 5 * DAY);
    const id = await insertTicket(due);

    await captured.processor!(jobFor(id, due, randomUUID()));

    expect(await approachingRows(id)).toBe(1);
  });

  it("writes one approaching event when the same job runs twice", async () => {
    const due = new Date(Date.now() + 5 * DAY);
    const id = await insertTicket(due);
    const job = jobFor(id, due, randomUUID());

    await captured.processor!(job);
    await captured.processor!(job);

    expect(await approachingRows(id)).toBe(1);
  });

  it("writes one approaching event when two jobs for the same due date run at once", async () => {
    const due = new Date(Date.now() + 5 * DAY);
    const id = await insertTicket(due);

    await Promise.all([
      captured.processor!(jobFor(id, due, randomUUID())),
      captured.processor!(jobFor(id, due, randomUUID())),
    ]);

    expect(await approachingRows(id)).toBe(1);
  });

  it("writes a second approaching event once the due date has moved to a new date", async () => {
    const first = new Date(Date.now() + 4 * DAY);
    const id = await insertTicket(first);
    await captured.processor!(jobFor(id, first, randomUUID()));

    const second = new Date(Date.now() + 6 * DAY);
    await db
      .update(entityInstances)
      .set({ dueDate: second })
      .where(eq(entityInstances.id, id));
    await captured.processor!(jobFor(id, second, randomUUID()));

    expect(await approachingRows(id)).toBe(2);
  });

  it("does not count another tenant's approaching event for the same instance id", async () => {
    const due = new Date(Date.now() + 5 * DAY);
    const id = await insertTicket(due);
    await db.insert(outboxEvents).values({
      tenantId: OTHER_TENANT,
      eventType: "entity.due_date_approaching",
      version: 1,
      payload: {
        eventType: "entity.due_date_approaching",
        version: 1,
        tenantId: OTHER_TENANT,
        instanceId: id,
        entityTypeId,
        dueDate: due.toISOString(),
      },
    });

    await captured.processor!(jobFor(id, due, randomUUID()));

    expect(await approachingRows(id)).toBe(1);
  });
});
