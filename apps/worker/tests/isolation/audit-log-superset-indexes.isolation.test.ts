/**
 * #1232 -- migration 0173 drops admin_audit_log_superset_breached_idx (0169's index for the old Superset
 * reconcile sweep, which no longer reads the audit log) and deliberately KEEPS admin_audit_log_erasure_source_idx,
 * which still answers the audit log's "who was deleted / which tenant was purged" filter. Against a real
 * Postgres database.
 *
 * A seq scan is switched off for the plan check only: on a small test table the planner would otherwise
 * choose it whatever indexes exist, which would prove nothing.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db, tenants, adminAuditLog } from "@platform/db";

const TENANT_ID = "ffffffff-c000-4000-a000-0000000012c1";
const KEPT_INDEX = "admin_audit_log_erasure_source_idx";
const DROPPED_INDEX = "admin_audit_log_superset_breached_idx";

beforeAll(async () => {
  await db
    .insert(tenants)
    .values({
      id: TENANT_ID,
      name: "Audit log superset indexes tenant",
      slug: `audit-log-superset-indexes-${Date.now()}`,
    })
    .onConflictDoNothing();

  await db.execute(sql`
    INSERT INTO admin_audit_log
      (tenant_id, actor_id, actor_type, resource_type, resource_id, action, created_at)
    SELECT ${TENANT_ID}::uuid, 'idx-user', 'user', 'user', gen_random_uuid(), 'updated',
           now() - interval '120 days' + (g * interval '1 minute')
    FROM generate_series(1, 4000) g
  `);
  await db.execute(sql`
    INSERT INTO admin_audit_log
      (tenant_id, actor_id, actor_type, resource_type, resource_id, action, created_at)
    SELECT ${TENANT_ID}::uuid, 'idx-user', 'user', 'user', gen_random_uuid(), 'deleted',
           now() - interval '100 days' + (g * interval '1 hour')
    FROM generate_series(1, 20) g
  `);
  await db.execute(sql`ANALYZE admin_audit_log`);
});

afterAll(async () => {
  await db.delete(adminAuditLog).where(eq(adminAuditLog.tenantId, TENANT_ID));
  await db.delete(tenants).where(eq(tenants.id, TENANT_ID));
});

async function indexDef(name: string): Promise<string | undefined> {
  const rows = await db.execute<{ indexdef: string }>(sql`
    SELECT indexdef FROM pg_indexes
    WHERE tablename = 'admin_audit_log' AND indexname = ${name}
  `);
  return rows[0]?.indexdef;
}

describe("admin_audit_log Superset indexes (#1232)", () => {
  it("no longer has the breached-marker index the old sweep needed", async () => {
    expect(await indexDef(DROPPED_INDEX)).toBeUndefined();
  });

  it("keeps the erasure-source index, with both of its predicates", async () => {
    const def = await indexDef(KEPT_INDEX);

    expect(def).toBeDefined();
    expect(def).toContain("(tenant_id, created_at)");
    expect(def).toContain("'deleted'");
    expect(def).toContain("'purge.completed'");
  });

  it("still serves the audit log's deleted-user filter from the kept index", async () => {
    // The shape of queryAuditLog with action=deleted and resourceType=user, for one tenant.
    const plan = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);
      const rows = await tx.execute<{ "QUERY PLAN": unknown }>(sql`
        EXPLAIN (FORMAT JSON)
        SELECT id
        FROM admin_audit_log
        WHERE tenant_id = ${TENANT_ID}::uuid
          AND resource_type = 'user'
          AND action = 'deleted'
        ORDER BY created_at DESC, id DESC
        LIMIT 51
      `);
      return JSON.stringify(rows[0]?.["QUERY PLAN"]);
    });

    expect(plan).toContain(KEPT_INDEX);
  });

  it("still answers a filter on the breached action, without its index", async () => {
    const rows = await db.execute<{ n: string }>(sql`
      SELECT count(*)::text AS n
      FROM admin_audit_log
      WHERE tenant_id = ${TENANT_ID}::uuid AND action = 'superset_erasure.breached'
    `);

    expect(rows[0]?.n).toBe("0");
  });
});
