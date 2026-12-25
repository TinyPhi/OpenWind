/**
 * Migration 0190: the Third-Party Access Log's key filter can use admin_audit_log_tenant_api_key_idx
 * for its metadata.apiKeyId arm (#1473). Planner-only: with sequential scans switched off the planner
 * takes an index whenever one fits, so a plan without the index means the filter and the index
 * expression have drifted apart (a renamed key or a cast). It does not measure speed and needs no rows.
 */
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@platform/db";

const INDEX = "admin_audit_log_tenant_api_key_idx";

async function planFor(query: ReturnType<typeof sql>): Promise<string> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL enable_seqscan = off`);
    const rows = await tx.execute<{ "QUERY PLAN": string }>(
      sql`EXPLAIN ${query}`,
    );
    return rows.map((r) => r["QUERY PLAN"]).join("\n");
  });
}

describe("admin_audit_log_tenant_api_key_idx", () => {
  const tenantId = randomUUID();
  const keyA = randomUUID();
  const keyB = randomUUID();

  it("exists on (tenant_id, metadata ->> 'apiKeyId')", async () => {
    const rows = await db.execute<{ indexdef: string }>(
      sql`SELECT indexdef FROM pg_indexes WHERE tablename = 'admin_audit_log' AND indexname = ${INDEX}`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.indexdef).toContain(
      "(tenant_id, ((metadata ->> 'apiKeyId'::text)))",
    );
  });

  // The same shape as queryAuditLog's actorOrApiKeyId condition with the Access
  // Log's tenant and actor-type filters. No ORDER BY: that would test the
  // created_at index instead of the filter.
  it("serves the Access Log key filter (actor_id or metadata.apiKeyId)", async () => {
    const plan = await planFor(sql`
      SELECT id FROM admin_audit_log
      WHERE tenant_id = ${tenantId}
        AND actor_type IN ('api_key', 'service')
        AND (actor_id IN (${keyA}, ${keyB})
          OR (metadata ->> 'apiKeyId') IN (${keyA}, ${keyB}))
    `);
    expect(plan).toContain(INDEX);
  });

  it("serves a lookup on the key id alone", async () => {
    const plan = await planFor(sql`
      SELECT id FROM admin_audit_log
      WHERE tenant_id = ${tenantId}
        AND (metadata ->> 'apiKeyId') IN (${keyA}, ${keyB})
    `);
    expect(plan).toContain(INDEX);
  });
});
