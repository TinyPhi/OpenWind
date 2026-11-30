/**
 * #1190 G3 -- migration 0167's partial index for the reporting audit retention batch query
 * (reporting-audit-retention.ts), against a real Postgres database.
 *
 * Verifies the index exists with the predicate the sweep writes, and that the planner picks it for the
 * sweep's exact batch query. A seq scan is switched off for the plan check only: on a small test table the
 * planner would otherwise choose it whatever indexes exist, which would prove nothing.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db, tenants, adminAuditLog } from "@platform/db";

const TENANT_ID = "ffffffff-c000-4000-a000-0000000011c1";
const INDEX_NAME = "admin_audit_log_reporting_created_idx";

beforeAll(async () => {
  await db
    .insert(tenants)
    .values({
      id: TENANT_ID,
      name: "Reporting audit retention index tenant",
      slug: `reporting-audit-retention-index-${Date.now()}`,
    })
    .onConflictDoNothing();

  await db.execute(sql`
    INSERT INTO admin_audit_log
      (tenant_id, actor_id, actor_type, resource_type, resource_id, action, created_at)
    SELECT ${TENANT_ID}::uuid, 'idx-user', 'user', 'entity', gen_random_uuid(), 'updated',
           now() - interval '120 days' + (g * interval '1 minute')
    FROM generate_series(1, 4000) g
  `);
  await db.execute(sql`
    INSERT INTO admin_audit_log
      (tenant_id, actor_id, actor_type, resource_type, resource_id, action, created_at)
    SELECT ${TENANT_ID}::uuid, 'idx-user', 'user', 'dataset', gen_random_uuid(), 'reporting.query_executed',
           now() - interval '100 days' + (g * interval '1 minute')
    FROM generate_series(1, 40) g
  `);
  await db.execute(sql`ANALYZE admin_audit_log`);
});

afterAll(async () => {
  await db.delete(adminAuditLog).where(eq(adminAuditLog.tenantId, TENANT_ID));
  await db.delete(tenants).where(eq(tenants.id, TENANT_ID));
});

describe("reporting audit retention index (#1190 G3)", () => {
  it("exists as a partial index on created_at with the sweep's own predicate", async () => {
    const rows = await db.execute<{ indexdef: string }>(sql`
      SELECT indexdef FROM pg_indexes
      WHERE tablename = 'admin_audit_log' AND indexname = ${INDEX_NAME}
    `);

    expect(rows).toHaveLength(1);
    const def = rows[0]?.indexdef ?? "";
    expect(def).toContain("(created_at)");
    // pg_get_indexdef prints LIKE as the operator ~~.
    expect(def).toMatch(/(LIKE|~~) 'reporting\.%'/);
  });

  it("is chosen for the sweep's batch query", async () => {
    const plan = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);
      const rows = await tx.execute<{ "QUERY PLAN": unknown }>(sql`
        EXPLAIN (FORMAT JSON)
        SELECT id
        FROM admin_audit_log
        WHERE created_at < now() - (${30} || ' days')::interval
          AND action LIKE 'reporting.%'
        ORDER BY created_at
        LIMIT 1000
      `);
      return JSON.stringify(rows[0]?.["QUERY PLAN"]);
    });

    expect(plan).toContain(INDEX_NAME);
  });
});
