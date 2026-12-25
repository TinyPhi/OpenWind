/**
 * Migration 0188: the "already written for this instance" checks on outbox_events can use
 * outbox_events_instance_idx. Planner-only: with sequential scans switched off the planner takes an
 * index whenever one fits the query, so a plan that still shows no `outbox_events_instance_idx` means
 * the query and the index expression have drifted apart (a changed key name or cast), which is
 * what this test exists to catch. It does not measure speed.
 *
 * A query that also filters on `delivered_at IS NULL` can be served by outbox_events_undelivered_idx
 * too, and on a table with few undelivered rows that index is cheaper, so the plan depended on what
 * other tests had left behind (#1533). Each probe therefore seeds undelivered rows for its own tenant
 * and runs ANALYZE inside one transaction that is rolled back: the planner sees a table where
 * `delivered_at IS NULL` is not selective, and no other session (the cross-tenant outbox poller tests
 * included) ever sees the rows. The column statistics roll back with it, but ANALYZE writes the
 * row and page counts in pg_class in place, so those stay; afterAll runs a plain ANALYZE to put
 * them back to the table's real size.
 */
import { afterAll, describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@platform/db";

const INDEX = "outbox_events_instance_idx";
const SEEDED_UNDELIVERED_ROWS = 5000;

class PlanCaptured extends Error {
  constructor(readonly plan: string) {
    super("rollback after EXPLAIN");
  }
}

async function planFor(
  tenantId: string,
  query: ReturnType<typeof sql>,
): Promise<string> {
  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql`
        INSERT INTO outbox_events (tenant_id, event_type, payload)
        SELECT ${tenantId}::uuid, 'entity.due_date_scheduled',
               jsonb_build_object('instanceId', gen_random_uuid()::text)
        FROM generate_series(1, ${SEEDED_UNDELIVERED_ROWS})
      `);
      // ANALYZE counts rows this transaction inserted; only its column statistics roll back.
      await tx.execute(sql`ANALYZE outbox_events`);
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);
      const rows = await tx.execute<{ "QUERY PLAN": string }>(
        sql`EXPLAIN ${query}`,
      );
      throw new PlanCaptured(rows.map((r) => r["QUERY PLAN"]).join("\n"));
    });
  } catch (err) {
    if (err instanceof PlanCaptured) return err.plan;
    throw err;
  }
  throw new Error("planFor: transaction committed instead of rolling back");
}

describe("outbox_events_instance_idx", () => {
  afterAll(async () => {
    await db.execute(sql`ANALYZE outbox_events`);
  });

  const tenantId = randomUUID();
  const instanceId = randomUUID();
  const dueDate = new Date().toISOString();

  it("exists on (tenant_id, event_type, payload ->> 'instanceId')", async () => {
    const rows = await db.execute<{ indexdef: string }>(
      sql`SELECT indexdef FROM pg_indexes WHERE tablename = 'outbox_events' AND indexname = ${INDEX}`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.indexdef).toContain(
      "(tenant_id, event_type, ((payload ->> 'instanceId'::text)))",
    );
  });

  it.each([
    ["overdue", "entity.due_date_overdue"],
    ["approaching", "entity.due_date_approaching"],
  ])("serves the %s due-date already-fired check", async (_name, eventType) => {
    const plan = await planFor(
      tenantId,
      sql`
        SELECT id FROM outbox_events
        WHERE tenant_id = ${tenantId}
          AND event_type = ${eventType}
          AND payload ->> 'instanceId' = ${instanceId}
          AND payload ->> 'dueDate' = ${dueDate}
        LIMIT 1
      `,
    );
    expect(plan).toContain(INDEX);
  });

  it("serves the SLA newer-stay check", async () => {
    const plan = await planFor(
      tenantId,
      sql`
      SELECT newer.id
      FROM outbox_events AS own
      JOIN outbox_events AS newer
        ON newer.tenant_id = own.tenant_id
        AND newer.event_type = 'workflow.sla_scheduled'
        AND newer.payload ->> 'instanceId' = ${instanceId}
        AND newer.payload ->> 'stateName' = ${"open"}
        AND newer.created_at > own.created_at
      WHERE own.id = ${randomUUID()}
        AND own.tenant_id = ${tenantId}
      LIMIT 1
    `,
    );
    expect(plan).toContain(INDEX);
  });

  it("serves the reschedule that clears a pending due-date row", async () => {
    // The real reschedule UPDATE, `delivered_at IS NULL` included (#1533).
    const plan = await planFor(
      tenantId,
      sql`
      UPDATE outbox_events
      SET delivered_at = now()
      WHERE delivered_at IS NULL
        AND event_type = 'entity.due_date_scheduled'
        AND tenant_id = ${tenantId}
        AND payload ->> 'instanceId' = ${instanceId}
    `,
    );
    expect(plan).toContain(INDEX);
  });
});
