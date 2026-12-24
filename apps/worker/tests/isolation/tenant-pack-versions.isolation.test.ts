/**
 * #1474 (ADR-022 Amendment 2): verifies RLS isolation on tenant_pack_versions and confirms
 * platform_admin_role has NO grants on tenant_pack_versions while preserving read-only access
 * on platform_admin_audit_log (including the new nullable metadata column).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import {
  db,
  platformAdminAuditLog,
  recordPlatformAdminAction,
  tenantPackVersions,
  tenants,
  withPlatformAdminContext,
  withTenantContext,
} from "@platform/db";

const TENANT_A = "eeeeeeee-1474-4000-e000-00000000000a";
const TENANT_B = "eeeeeeee-1474-4000-e000-00000000000b";

beforeAll(async () => {
  await db
    .insert(tenants)
    .values([
      {
        id: TENANT_A,
        name: "Solution pack tenant A",
        slug: `sol-pack-a-${Date.now()}`,
        isSandbox: false,
        status: "active",
      },
      {
        id: TENANT_B,
        name: "Solution pack tenant B",
        slug: `sol-pack-b-${Date.now()}`,
        isSandbox: false,
        status: "active",
      },
    ])
    .onConflictDoNothing();
});

afterAll(async () => {
  await db
    .delete(platformAdminAuditLog)
    .where(eq(platformAdminAuditLog.targetTenantId, TENANT_A));
  await db.delete(tenants).where(eq(tenants.id, TENANT_A));
  await db.delete(tenants).where(eq(tenants.id, TENANT_B));
});

async function expectPgError(
  fn: () => Promise<unknown>,
  pattern: RegExp,
): Promise<void> {
  let caught: unknown;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeDefined();
  const msg = caught instanceof Error ? caught.message : String(caught);
  const causeMsg =
    caught instanceof Error && caught.cause instanceof Error
      ? caught.cause.message
      : "";
  expect(`${msg}\n${causeMsg}`).toMatch(pattern);
}

describe("tenant_pack_versions isolation (#1474)", () => {
  it("isolates rows per tenant under app_user RLS", async () => {
    await withTenantContext(TENANT_A, async (tx) => {
      await tx.insert(tenantPackVersions).values({
        tenantId: TENANT_A,
        packId: "acme-solution",
        appliedVersion: 1,
        appliedBy: "admin-a",
        rowHashes: { "automation_rule:Hook": "abc123" },
      });
    });

    const visibleToA = await withTenantContext(TENANT_A, (tx) =>
      tx
        .select()
        .from(tenantPackVersions)
        .where(eq(tenantPackVersions.tenantId, TENANT_A)),
    );
    expect(visibleToA).toHaveLength(1);
    expect(visibleToA[0]?.packId).toBe("acme-solution");

    const visibleToB = await withTenantContext(TENANT_B, (tx) =>
      tx
        .select()
        .from(tenantPackVersions)
        .where(eq(tenantPackVersions.tenantId, TENANT_A)),
    );
    expect(visibleToB).toHaveLength(0);
  });

  it("denies platform_admin_role access to tenant_pack_versions", async () => {
    await expectPgError(
      () =>
        withPlatformAdminContext((tx) =>
          tx.execute(sql`SELECT * FROM tenant_pack_versions LIMIT 1`),
        ),
      /permission denied/i,
    );
  });

  it("returns 0 rows for app_user when app.tenant_id is unset", async () => {
    const rows = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL ROLE app_user`);
      await tx.execute(sql`SELECT set_config('app.tenant_id', '', true)`);
      return tx.select().from(tenantPackVersions);
    });
    expect(rows).toHaveLength(0);
  });

  it("rejects cross-tenant INSERT and UPDATE via RLS WITH CHECK", async () => {
    await expectPgError(
      () =>
        withTenantContext(TENANT_B, (tx) =>
          tx.insert(tenantPackVersions).values({
            tenantId: TENANT_A,
            packId: "cross-tenant-insert",
            appliedVersion: 1,
            appliedBy: "admin-b",
            rowHashes: {},
          }),
        ),
      /row-level security/i,
    );

    await expectPgError(
      () =>
        withTenantContext(TENANT_A, (tx) =>
          tx
            .update(tenantPackVersions)
            .set({ tenantId: TENANT_B })
            .where(eq(tenantPackVersions.packId, "acme-solution")),
        ),
      /row-level security/i,
    );
  });

  it("has FORCE ROW LEVEL SECURITY enabled on tenant_pack_versions", async () => {
    const res = await db.execute(
      sql`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'tenant_pack_versions' LIMIT 1`,
    );
    type PgClassRow = {
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    };
    const row = Array.isArray(res)
      ? (res[0] as PgClassRow | undefined)
      : (res as { rows?: PgClassRow[] }).rows?.[0];
    expect(row?.relrowsecurity).toBe(true);
    expect(row?.relforcerowsecurity).toBe(true);
  });

  it("stores nullable metadata on platform_admin_audit_log for pack.applied", async () => {
    await recordPlatformAdminAction({
      actorSub: "pa-1474",
      action: "pack.applied",
      targetTenantId: TENANT_A,
      metadata: { packId: "acme-solution", version: 1, mode: "solution" },
    });

    const [row] = await withPlatformAdminContext((tx) =>
      tx
        .select()
        .from(platformAdminAuditLog)
        .where(eq(platformAdminAuditLog.targetTenantId, TENANT_A))
        .limit(1),
    );
    expect(row?.action).toBe("pack.applied");
    expect(row?.metadata).toEqual({
      packId: "acme-solution",
      version: 1,
      mode: "solution",
    });
  });
});
