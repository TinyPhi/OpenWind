/**
 * Real-Postgres CHECK constraint verification for admin_audit_log.actor_type = 'service'
 * (#1473 PR 3, migration 0189).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db, tenants, adminAuditLog, withTenantContext } from "@platform/db";

const TENANT_ID = "cccccccc-1473-4000-c000-000000000003";

beforeAll(async () => {
  await db.insert(tenants).values({
    id: TENANT_ID,
    name: "Audit Service Actor Isolation",
    slug: `audit-service-actor-${TENANT_ID}`,
  });
});

afterAll(async () => {
  await db.delete(adminAuditLog).where(eq(adminAuditLog.tenantId, TENANT_ID));
  await db.delete(tenants).where(eq(tenants.id, TENANT_ID));
});

describe("admin_audit_log — actor_type = 'service' (migration 0189)", () => {
  it("accepts actor_type = 'service' inside tenant context", async () => {
    const [row] = await withTenantContext(TENANT_ID, (tx) =>
      tx
        .insert(adminAuditLog)
        .values({
          tenantId: TENANT_ID,
          actorId: "service:svc-1",
          actorType: "service",
          resourceType: "ticket",
          resourceId: "00000000-0000-4000-8000-000000000001",
          action: "created",
        })
        .returning({
          id: adminAuditLog.id,
          actorType: adminAuditLog.actorType,
        }),
    );
    expect(row?.actorType).toBe("service");
  });

  it("rejects unknown actor_type values via audit_log_actor_type_check", async () => {
    await expect(
      db.execute(sql`
        INSERT INTO admin_audit_log (tenant_id, actor_id, actor_type, resource_type, resource_id, action)
        VALUES (${TENANT_ID}, 'bot:1', 'bot', 'ticket', '00000000-0000-4000-8000-000000000002', 'created')
      `),
    ).rejects.toBeTruthy();
  });
});
