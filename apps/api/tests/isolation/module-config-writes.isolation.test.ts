/**
 * Module install and uninstall change only `installed_modules` in the tenant
 * config (#1220 review B-1, ADR-025 Decisions 4 and 5).
 *
 * The tenant config also holds each user's WhatsApp consent and number. An
 * install reads the tenant, runs the module's seed SQL (seconds), then writes
 * the module list. If that write sent back the whole config read at the
 * start, a withdrawal or an erasure made during the seed would be undone: the
 * old consent, with the full number, would return.
 *
 * Real Postgres. The seed step is replaced by a write of a new consent entry,
 * made from another connection exactly where a user could withdraw during the
 * seed. For uninstall the write is made inside the uninstall's own
 * transaction, between its read and its write.
 *
 * Also here, because they need the same stand-in for the seed: a tenant that is
 * gone by the time the list is written, and two installs at once (#1438).
 */
import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  afterAll,
  vi,
} from "vitest";
import { eq, sql } from "drizzle-orm";
import { logger } from "@platform/logger";
import type * as PlatformDb from "@platform/db";

const TENANT = "bbbbbbbb-1220-4000-b000-0000000000b1";
const USER = "u-module-config-writes";
const SLUG = "helpdesk";

const WITHDRAWN = {
  enabled: false,
  phone: null,
  updatedAt: "2026-12-22T10:00:00.000Z",
  policyVersion: "1",
};

const hooks = vi.hoisted(() => ({
  duringSeed: null as null | (() => Promise<void>),
  beforeUpdate: null as null | ((tx: unknown) => Promise<void>),
}));

vi.mock("@platform/db", async (importOriginal) => {
  const actual = await importOriginal<typeof PlatformDb>();
  return {
    ...actual,
    // The seed SQL is not under test: stand in the user's withdrawal instead.
    executeRawInTenantContext: async () => {
      await hooks.duringSeed?.();
    },
    withTenantContext: <T>(
      tenantId: string,
      fn: (tx: PlatformDb.DbOrTx) => Promise<T>,
    ) =>
      actual.withTenantContext(tenantId, (tx) => {
        const hook = hooks.beforeUpdate;
        if (hook === null) return fn(tx);
        hooks.beforeUpdate = null;
        const wrapped = new Proxy(tx, {
          get(target, prop, receiver) {
            if (prop !== "update") return Reflect.get(target, prop, receiver);
            return (...args: unknown[]) => ({
              set: (values: unknown) => ({
                where: async (cond: unknown) => {
                  await hook(target);
                  return (
                    target.update as (...a: unknown[]) => {
                      set: (v: unknown) => { where: (c: unknown) => unknown };
                    }
                  )(...args)
                    .set(values)
                    .where(cond);
                },
              }),
            });
          },
        });
        return fn(wrapped as PlatformDb.DbOrTx);
      }),
  };
});

const { db, tenants, tenantModuleVersions, syncModuleCatalog } =
  await import("@platform/db");
const { ModuleService } = await import("../../src/services/module-service.js");

/** The user's withdrawal: changes only their consent entry, as the route does. */
async function withdraw(conn: PlatformDb.DbOrTx): Promise<void> {
  await conn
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

async function config(): Promise<Record<string, unknown>> {
  const [row] = await db
    .select({ config: tenants.config })
    .from(tenants)
    .where(eq(tenants.id, TENANT));
  return (row?.config ?? {}) as Record<string, unknown>;
}

async function cleanUp(): Promise<void> {
  await db
    .delete(tenantModuleVersions)
    .where(eq(tenantModuleVersions.tenantId, TENANT));
  await db.delete(tenants).where(eq(tenants.id, TENANT));
}

beforeEach(async () => {
  hooks.duringSeed = null;
  hooks.beforeUpdate = null;
  await cleanUp();
  await syncModuleCatalog(db);
  await db.insert(tenants).values({
    id: TENANT,
    name: "Module Config Writes",
    slug: `module-config-writes-${TENANT}`,
    config: {
      installed_modules: [],
      whatsapp_consent: {
        [USER]: {
          enabled: true,
          phone: "+15550122001",
          updatedAt: "2026-12-01T10:00:00.000Z",
          policyVersion: "1",
        },
      },
    },
  });
});

afterAll(cleanUp);

describe("module install and uninstall change only installed_modules (#1220 B-1)", () => {
  it("a withdrawal made while the seed runs survives the install", async () => {
    hooks.duringSeed = () => withdraw(db);

    await ModuleService.installModule(TENANT, SLUG);

    const after = await config();
    expect(after["installed_modules"]).toEqual([SLUG]);
    expect(after["whatsapp_consent"]).toEqual({ [USER]: WITHDRAWN });
  });

  it("a withdrawal made between the uninstall's read and write survives it", async () => {
    await db
      .update(tenants)
      .set({
        config: sql`jsonb_set(config, '{installed_modules}', ${JSON.stringify([SLUG, "crm"])}::jsonb)`,
      })
      .where(eq(tenants.id, TENANT));
    hooks.beforeUpdate = (tx) => withdraw(tx as PlatformDb.DbOrTx);

    await ModuleService.uninstallModule(TENANT, SLUG);

    const after = await config();
    expect(after["installed_modules"]).toEqual(["crm"]);
    expect(after["whatsapp_consent"]).toEqual({ [USER]: WITHDRAWN });
  });
});

describe("entries in installed_modules that are not module slugs (#1468, #1547)", () => {
  // A hand-edited config can hold anything in the list. Only the module slugs
  // count; the rest is dropped when the list is next written.
  const MIXED = ["crm", 5, null, { slug: "x" }, ["y"], true, "", "Not A Slug"];

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function setInstalled(list: unknown[]): Promise<void> {
    await db
      .update(tenants)
      .set({
        config: sql`jsonb_set(config, '{installed_modules}', ${JSON.stringify(list)}::jsonb)`,
      })
      .where(eq(tenants.id, TENANT));
  }

  /** The warnings that say entries were removed. */
  function removals(warn: { mock: { calls: unknown[][] } }): unknown[] {
    return warn.mock.calls
      .map(([details]) => details)
      .filter((details) => Object.hasOwn(details as object, "dropped"));
  }

  it("the module list still marks the slugs as installed, without a warning", async () => {
    await setInstalled([5, null, "", SLUG]);
    const warn = vi.spyOn(logger, "warn");

    const listed = await ModuleService.listModules(TENANT, true);

    expect(warn).not.toHaveBeenCalled();
    expect(listed.find((m) => m["slug"] === SLUG)?.["installed"]).toBe(true);
  });

  it("install writes back only the slugs, and warns once that it dropped the rest", async () => {
    await setInstalled(MIXED);
    const warn = vi.spyOn(logger, "warn");

    await ModuleService.installModule(TENANT, SLUG);

    expect(removals(warn)).toEqual([{ tenantId: TENANT, dropped: 7 }]);
    expect((await config())["installed_modules"]).toEqual(["crm", SLUG]);
  });

  it("uninstall writes back only the slugs, with the same warning", async () => {
    await setInstalled([...MIXED, SLUG]);
    const warn = vi.spyOn(logger, "warn");

    await ModuleService.uninstallModule(TENANT, SLUG);

    expect(removals(warn)).toEqual([{ tenantId: TENANT, dropped: 7 }]);
    expect((await config())["installed_modules"]).toEqual(["crm"]);
  });

  it("uninstall of a module that is not installed writes nothing, so it does not warn", async () => {
    await setInstalled(MIXED);
    const warn = vi.spyOn(logger, "warn");

    await ModuleService.uninstallModule(TENANT, SLUG);

    expect(removals(warn)).toEqual([]);
    expect((await config())["installed_modules"]).toEqual(MIXED);
  });
});

describe("a tenant that no longer exists (#1438)", () => {
  it("install fails when the tenant is deleted while the seed runs", async () => {
    hooks.duringSeed = cleanUp;

    await expect(ModuleService.installModule(TENANT, SLUG)).rejects.toThrow(
      `Tenant not found: ${TENANT}`,
    );
  });

  it("uninstall fails when the tenant is gone", async () => {
    await cleanUp();

    await expect(ModuleService.uninstallModule(TENANT, SLUG)).rejects.toThrow(
      `Tenant not found: ${TENANT}`,
    );
  });
});

describe("two installs for one tenant at once (#1438)", () => {
  it("keeps both modules in installed_modules", async () => {
    // Neither seed ends until both installs are past their first check.
    let waiting = 0;
    let release = (): void => undefined;
    const bothSeeding = new Promise<void>((resolve) => {
      release = resolve;
    });
    hooks.duringSeed = async () => {
      waiting += 1;
      if (waiting === 2) release();
      await bothSeeding;
    };
    // The first to write pauses between its read and its write. The other must
    // wait for the row lock; without it, it would read the same list and one of
    // the two modules would be lost.
    hooks.beforeUpdate = () =>
      new Promise((resolve) => setTimeout(resolve, 500));

    await Promise.all([
      ModuleService.installModule(TENANT, SLUG),
      ModuleService.installModule(TENANT, "crm"),
    ]);

    const installed = (await config())["installed_modules"] as string[];
    expect([...installed].sort()).toEqual(["crm", SLUG]);
  });
});
