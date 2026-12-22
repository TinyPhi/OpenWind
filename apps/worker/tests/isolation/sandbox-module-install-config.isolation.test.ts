/**
 * The sandbox core-module install changes only `installed_modules` in the
 * tenant config (#1220 review B-1, ADR-025 Decisions 4 and 5).
 *
 * The tenant config also holds each user's WhatsApp consent and number. If the
 * install read the config and then wrote the whole object back, a withdrawal
 * made in between would be undone and the old number would return.
 *
 * Real Postgres. The module seed SQL is not under test and is skipped; the
 * user's withdrawal is written just before the install's write transaction
 * starts.
 */
import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import type * as PlatformDb from "@platform/db";

const TENANT = "bbbbbbbb-1220-4000-b000-0000000000b2";
const USER = "u-sandbox-module-config";

const WITHDRAWN = {
  enabled: false,
  phone: null,
  updatedAt: "2026-12-22T10:00:00.000Z",
  policyVersion: "1",
};

const hooks = vi.hoisted(() => ({
  beforeWrite: null as null | (() => Promise<void>),
}));

vi.mock("@platform/db", async (importOriginal) => {
  const actual = await importOriginal<typeof PlatformDb>();
  return {
    ...actual,
    executeRawInTenantContext: () => Promise.resolve(),
    withTenantContext: async <T>(
      tenantId: string,
      fn: (tx: PlatformDb.DbOrTx) => Promise<T>,
    ): Promise<T> => {
      const hook = hooks.beforeWrite;
      hooks.beforeWrite = null;
      await hook?.();
      return actual.withTenantContext(tenantId, fn);
    },
  };
});

const { db, tenants, tenantModuleVersions, syncModuleCatalog } =
  await import("@platform/db");
const { installCoreModulesForSandbox } =
  await import("../../src/sandbox-module-install.js");

async function withdraw(): Promise<void> {
  await db
    .update(tenants)
    .set({
      config: sql`jsonb_set(
        COALESCE(config, '{}'::jsonb),
        ARRAY['whatsapp_consent', ${USER}::text],
        ${JSON.stringify(WITHDRAWN)}::jsonb,
        true
      )`,
    })
    .where(eq(tenants.id, TENANT));
}

async function cleanUp(): Promise<void> {
  await db
    .delete(tenantModuleVersions)
    .where(eq(tenantModuleVersions.tenantId, TENANT));
  await db.delete(tenants).where(eq(tenants.id, TENANT));
}

beforeEach(async () => {
  hooks.beforeWrite = null;
  await cleanUp();
  await syncModuleCatalog(db);
  await db.insert(tenants).values({
    id: TENANT,
    name: "Sandbox Module Config",
    slug: `sandbox-module-config-${TENANT}`,
    isSandbox: true,
    config: {
      installed_modules: [],
      whatsapp_consent: {
        [USER]: {
          enabled: true,
          phone: "+15550122002",
          updatedAt: "2026-12-01T10:00:00.000Z",
          policyVersion: "1",
        },
      },
    },
  });
});

afterAll(cleanUp);

describe("sandbox core-module install changes only installed_modules (#1220 B-1)", () => {
  it("a withdrawal made before the install's write survives it", async () => {
    hooks.beforeWrite = withdraw;

    const result = await installCoreModulesForSandbox(TENANT);

    expect(result.succeeded.length).toBeGreaterThan(0);
    const [row] = await db
      .select({ config: tenants.config })
      .from(tenants)
      .where(eq(tenants.id, TENANT));
    const config = (row?.config ?? {}) as Record<string, unknown>;
    expect(config["installed_modules"]).toEqual(result.succeeded);
    expect(config["whatsapp_consent"]).toEqual({ [USER]: WITHDRAWN });
  });
});
