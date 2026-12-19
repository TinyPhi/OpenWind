/**
 * Tenant isolation tests for the tenant_module_versions table (#1253).
 *
 * docs/specs/module-upgrade-workflow.md T1 + T6 -- the last module version applied to a tenant,
 * and the installer that records it. Requires a live Postgres instance (run with docker compose up -d).
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, tenantModuleVersions, tenants } from "@platform/db";
import { ModuleService } from "../../src/services/module-service.js";

const TENANT_A = "aaaaaaaa-5555-4000-a000-000000000001";
const TENANT_B = "bbbbbbbb-5555-4000-b000-000000000002";
const TENANT_INSTALL = "cccccccc-5555-4000-c000-000000000003";
const TENANT_CASCADE = "dddddddd-5555-4000-d000-000000000004";
const ALL = [TENANT_A, TENANT_B, TENANT_INSTALL, TENANT_CASCADE];

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// A transaction as app_user (RLS applies) with the tenant GUC set, or unset when tenantId is null.
async function asAppUser<T>(
  tenantId: string | null,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL ROLE app_user`);
    if (tenantId !== null) {
      await tx.execute(
        sql`SELECT set_config('app.tenant_id', ${tenantId}, true)`,
      );
    }
    return fn(tx);
  });
}

async function versionRow(
  tenantId: string,
  moduleSlug: string,
): Promise<typeof tenantModuleVersions.$inferSelect | undefined> {
  const [row] = await db
    .select()
    .from(tenantModuleVersions)
    .where(
      and(
        eq(tenantModuleVersions.tenantId, tenantId),
        eq(tenantModuleVersions.moduleSlug, moduleSlug),
      ),
    );
  return row;
}

beforeAll(async () => {
  await db.insert(tenants).values(
    ALL.map((id, i) => ({
      id,
      name: `Module Versions Isolation ${i}`,
      slug: `module-versions-isolation-${id}`,
      config: { installed_modules: [] },
    })),
  );
  await db.insert(tenantModuleVersions).values([
    { tenantId: TENANT_A, moduleSlug: "helpdesk" },
    { tenantId: TENANT_B, moduleSlug: "helpdesk" },
  ]);
});

afterAll(async () => {
  await db
    .delete(tenantModuleVersions)
    .where(inArray(tenantModuleVersions.tenantId, ALL));
  await db.delete(tenants).where(inArray(tenants.id, ALL));
});

describe("tenant_module_versions -- row level security as app_user", () => {
  it("a tenant reads its own row and never another tenant's", async () => {
    const rows = await asAppUser(TENANT_A, (tx) =>
      tx.select().from(tenantModuleVersions),
    );
    expect(rows.map((r) => r.tenantId)).toEqual([TENANT_A]);

    const other = await asAppUser(TENANT_A, (tx) =>
      tx
        .select()
        .from(tenantModuleVersions)
        .where(eq(tenantModuleVersions.tenantId, TENANT_B)),
    );
    expect(other).toHaveLength(0);
  });

  it("sees no rows when no tenant is set", async () => {
    const rows = await asAppUser(null, (tx) =>
      tx.select().from(tenantModuleVersions),
    );
    expect(rows).toHaveLength(0);
  });

  it("refuses an insert for another tenant (WITH CHECK)", async () => {
    await expect(
      asAppUser(TENANT_A, (tx) =>
        tx
          .insert(tenantModuleVersions)
          .values({ tenantId: TENANT_B, moduleSlug: "crm" }),
      ),
    ).rejects.toThrow();
    expect(await versionRow(TENANT_B, "crm")).toBeUndefined();
  });

  it("refuses an update that would move a row to another tenant (WITH CHECK)", async () => {
    await expect(
      asAppUser(TENANT_A, (tx) =>
        tx
          .update(tenantModuleVersions)
          .set({ tenantId: TENANT_B, moduleSlug: "moved" })
          .where(eq(tenantModuleVersions.tenantId, TENANT_A)),
      ),
    ).rejects.toThrow();
    expect(await versionRow(TENANT_A, "helpdesk")).toBeDefined();
  });

  it("changes and deletes no row of another tenant", async () => {
    await asAppUser(TENANT_A, async (tx) => {
      await tx
        .update(tenantModuleVersions)
        .set({ appliedVersion: "9.9.9", lastError: "x" })
        .where(eq(tenantModuleVersions.tenantId, TENANT_B));
      await tx
        .delete(tenantModuleVersions)
        .where(eq(tenantModuleVersions.tenantId, TENANT_B));
    });
    const row = await versionRow(TENANT_B, "helpdesk");
    expect(row?.appliedVersion).toBe("0.0.1");
    expect(row?.lastError).toBeNull();
  });
});

describe("tenant_module_versions -- constraints", () => {
  it.each(["1.0", "v1.0.0", "1.0.0-rc1", "1.0.0 ", ""])(
    "rejects applied_version %j",
    async (bad) => {
      await expect(
        db.insert(tenantModuleVersions).values({
          tenantId: TENANT_A,
          moduleSlug: "badversion",
          appliedVersion: bad,
        }),
      ).rejects.toThrow();
    },
  );

  it("rejects a module slug the installer would refuse", async () => {
    await expect(
      db
        .insert(tenantModuleVersions)
        .values({ tenantId: TENANT_A, moduleSlug: "../Helpdesk" }),
    ).rejects.toThrow();
  });

  it("caps last_error at 200 characters, so database error detail cannot be stored", async () => {
    await expect(
      db.insert(tenantModuleVersions).values({
        tenantId: TENANT_A,
        moduleSlug: "longerror",
        lastError: "x".repeat(201),
      }),
    ).rejects.toThrow();
    await db.insert(tenantModuleVersions).values({
      tenantId: TENANT_A,
      moduleSlug: "okerror",
      lastError: "x".repeat(200),
    });
    expect((await versionRow(TENANT_A, "okerror"))?.lastError).toHaveLength(
      200,
    );
  });

  it("defaults a row to the baseline 0.0.1 with no applied_at, error or retry time", async () => {
    const row = await versionRow(TENANT_A, "helpdesk");
    expect(row).toMatchObject({
      appliedVersion: "0.0.1",
      appliedAt: null,
      lastError: null,
      nextAttemptAt: null,
    });
  });

  it("is removed with its tenant", async () => {
    await db
      .insert(tenantModuleVersions)
      .values({ tenantId: TENANT_CASCADE, moduleSlug: "crm" });
    await db.delete(tenants).where(eq(tenants.id, TENANT_CASCADE));
    expect(await versionRow(TENANT_CASCADE, "crm")).toBeUndefined();
  });
});

describe("tenant_module_versions -- the installer records the version (T6, R11)", () => {
  it("writes the baseline row when a module is installed, under RLS as app_user", async () => {
    expect(await versionRow(TENANT_INSTALL, "helpdesk")).toBeUndefined();

    await ModuleService.installModule(TENANT_INSTALL, "helpdesk");

    const row = await versionRow(TENANT_INSTALL, "helpdesk");
    expect(row?.appliedVersion).toBe("0.0.1");
    expect(row?.appliedAt).toBeInstanceOf(Date);
    expect(row?.lastError).toBeNull();
  });

  it("leaves the row alone when the module is already installed", async () => {
    const before = await versionRow(TENANT_INSTALL, "helpdesk");
    await ModuleService.installModule(TENANT_INSTALL, "helpdesk");
    expect(await versionRow(TENANT_INSTALL, "helpdesk")).toEqual(before);
  });

  it("keeps the row when the module is uninstalled: the row is not evidence of an install", async () => {
    await ModuleService.uninstallModule(TENANT_INSTALL, "helpdesk");

    const [tenant] = await db
      .select({ config: tenants.config })
      .from(tenants)
      .where(eq(tenants.id, TENANT_INSTALL));
    expect(
      (tenant?.config as { installed_modules: string[] }).installed_modules,
    ).not.toContain("helpdesk");
    expect(await versionRow(TENANT_INSTALL, "helpdesk")).toBeDefined();
  });

  it("resets a stale or failed row when the module is installed again", async () => {
    await db
      .update(tenantModuleVersions)
      .set({
        appliedVersion: "0.0.0",
        appliedAt: null,
        lastError: "XX000 001_x.sql",
        nextAttemptAt: new Date(Date.now() + 3_600_000),
      })
      .where(
        and(
          eq(tenantModuleVersions.tenantId, TENANT_INSTALL),
          eq(tenantModuleVersions.moduleSlug, "helpdesk"),
        ),
      );

    await ModuleService.installModule(TENANT_INSTALL, "helpdesk");

    const row = await versionRow(TENANT_INSTALL, "helpdesk");
    expect(row?.appliedVersion).toBe("0.0.1");
    expect(row?.appliedAt).toBeInstanceOf(Date);
    expect(row?.lastError).toBeNull();
    expect(row?.nextAttemptAt).toBeNull();
  });
});
