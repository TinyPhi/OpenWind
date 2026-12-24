/**
 * Migration 0188: the "already written for this instance" checks on outbox_events can use
 * outbox_events_instance_idx. Planner-only: with sequential scans switched off the planner takes an
 * index whenever one fits the query, so a plan that still shows no `outbox_events_instance_idx` means
 * the query and the index expression have drifted apart (a changed key name or cast), which is
 * what this test exists to catch. It does not measure speed, and it needs no rows.
 */
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@platform/db";

const INDEX = "outbox_events_instance_idx";

async function planFor(query: ReturnType<typeof sql>): Promise<string> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL enable_seqscan = off`);
    const rows = await tx.execute<{ "QUERY PLAN": string }>(
      sql`EXPLAIN ${query}`,
    );
    return rows.map((r) => r["QUERY PLAN"]).join("\n");
  });
}

describe("outbox_events_instance_idx", () => {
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
    const plan = await planFor(sql`
        SELECT id FROM outbox_events
        WHERE tenant_id = ${tenantId}
          AND event_type = ${eventType}
          AND payload ->> 'instanceId' = ${instanceId}
          AND payload ->> 'dueDate' = ${dueDate}
        LIMIT 1
      `);
    expect(plan).toContain(INDEX);
  });

  it("serves the SLA newer-stay check", async () => {
    const plan = await planFor(sql`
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
    `);
    expect(plan).toContain(INDEX);
  });

  it("serves the reschedule that clears a pending due-date row", async () => {
    // Omit `delivered_at IS NULL` in this planner-only probe: on a near-empty
    // table, `outbox_events_undelivered_idx` can cost less than
    // `outbox_events_instance_idx` even though the reschedule query still
    // matches `(tenant_id, event_type, payload ->> 'instanceId')`.
    const plan = await planFor(sql`
      UPDATE outbox_events
      SET delivered_at = now()
      WHERE event_type = 'entity.due_date_scheduled'
        AND tenant_id = ${tenantId}
        AND payload ->> 'instanceId' = ${instanceId}
    `);
    expect(plan).toContain(INDEX);
  });
});
