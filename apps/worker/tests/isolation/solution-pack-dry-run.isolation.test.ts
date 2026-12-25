/**
 * #1497 (ADR-022 Amendment 2, Decision 5): a solution-pack dry run runs config/*.sql against a real
 * Postgres inside the apply transaction, reports what each statement did, and rolls it all back.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db, tenants, tenantUsers } from "@platform/db";
import { applyPack } from "../../src/demo-pack/apply.js";
import { PackApplyError } from "../../src/demo-pack/apply-config.js";
import type { LoadedPack } from "../../src/demo-pack/loader.js";

const TENANT = "cccccccc-1497-4000-c000-0000000000c1";
// A second real tenant whose rows a dry run must never touch.
const OTHER = "cccccccc-1497-4000-c000-0000000000c2";
const OWNER = "u-sol-dry-run-owner";
const ACTOR = "pa-dry-run";

// The apply reads the owner's roles from Zitadel (#1498); answer as an admin so this test does not
// depend on a live Zitadel.
vi.mock("@platform/auth", () => ({
  readUserRoles: async () => ({
    rolesByUserId: new Map([[OWNER, ["admin"]]]),
    complete: true,
  }),
  readUserState: async () => ({ complete: true, state: "USER_STATE_ACTIVE" }),
}));

const CONFIG_SQL = `
INSERT INTO entity_types (id, tenant_id, name, plural, icon, allow_custom_fields)
SELECT gen_random_uuid(), '{TENANT_ID}', 'Inspection', 'Inspections', 'clipboard', true
WHERE NOT EXISTS (SELECT 1 FROM entity_types WHERE name = 'Inspection' AND tenant_id = '{TENANT_ID}');
INSERT INTO entity_fields (id, entity_type_id, tenant_id, name, label, field_type, is_required, is_indexed, sort_order, config, is_system)
VALUES (gen_random_uuid(), (SELECT id FROM entity_types WHERE name = 'Inspection' AND tenant_id = '{TENANT_ID}'), '{TENANT_ID}', 'title', 'Title', 'text', true, true, 0, '{}'::jsonb, true)
ON CONFLICT (entity_type_id, name) DO NOTHING;
UPDATE entity_types SET icon = 'search' WHERE name = 'Inspection' AND tenant_id = '{TENANT_ID}';
`;

function solutionPack(configSql: LoadedPack["configSql"]): LoadedPack {
  return {
    dir: "/tmp/sol-dry-run",
    manifest: {
      id: "dry-run-sol",
      version: 1,
      title: "Dry-run solution",
      vertical: "ops",
      mode: "solution",
      rngSeed: 1,
      requiresModules: [],
      personas: [],
      outboundActions: [],
    },
    configSql,
    plan: {
      entities: [],
      teams: [],
      services: [],
      onCallSchedules: [],
      scheduleRules: [],
      automationRules: [
        {
          name: "Dry-run rule",
          enabled: false,
          trigger: "workflow.transitioned",
          triggerConfig: { to: "closed" },
          actions: [],
          priority: 1,
        },
      ],
    },
    verify: null,
    demoGuide: null,
  };
}

async function countFor(table: string): Promise<number> {
  const rows = await db.execute<{ n: number }>(
    sql.raw(
      `SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = '${TENANT}'`,
    ),
  );
  return Number(rows[0]?.n ?? 0);
}

async function snapshot(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const table of [
    "entity_types",
    "entity_fields",
    "automation_rules",
    "tenant_pack_versions",
    "admin_audit_log",
  ]) {
    out[table] = await countFor(table);
  }
  const platform = await db.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM platform_admin_audit_log WHERE target_tenant_id = ${TENANT}`,
  );
  out["platform_admin_audit_log"] = Number(platform[0]?.n ?? 0);
  return out;
}

async function purge(): Promise<void> {
  for (const id of [TENANT, OTHER]) {
    for (const table of [
      "entity_fields",
      "entity_types",
      "automation_rules",
      "tenant_pack_versions",
      "tenant_users",
    ]) {
      await db.execute(
        sql.raw(`DELETE FROM ${table} WHERE tenant_id = '${id}'`),
      );
    }
    await db.delete(tenants).where(eq(tenants.id, id));
  }
}

async function otherTenantTypes(): Promise<number> {
  const rows = await db.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM entity_types WHERE tenant_id = ${OTHER}`,
  );
  return Number(rows[0]?.n ?? 0);
}

beforeAll(async () => {
  await purge().catch(() => undefined);
  await db.insert(tenants).values({
    id: TENANT,
    name: "Solution dry-run tenant",
    slug: "sol-dry-run-1497",
    isSandbox: false,
    zitadelOrgId: "org-sol-dry-run-1497",
    config: { installed_modules: [] },
  });
  await db.insert(tenantUsers).values({
    tenantId: TENANT,
    userId: OWNER,
    email: "owner@sol-dry-run.test",
    displayName: "Owner",
  });
  await db.insert(tenants).values({
    id: OTHER,
    name: "Solution dry-run other tenant",
    slug: "sol-dry-run-1497-other",
    isSandbox: false,
    config: { installed_modules: [] },
  });
  // Committed rows: one in the other tenant, one in this tenant for the lock-timeout case.
  await db.execute(sql`
    INSERT INTO entity_types (id, tenant_id, name, plural, icon, allow_custom_fields) VALUES
      (gen_random_uuid(), ${OTHER}, 'Inspection', 'Inspections', 'other', true),
      (gen_random_uuid(), ${TENANT}, 'Locked', 'Locked', 'lock', true)`);
});

afterAll(async () => {
  await purge().catch(() => undefined);
});

describe("solution pack dry-run against real Postgres (#1497)", () => {
  it("previews each config statement and leaves no row behind", async () => {
    const before = await snapshot();

    const result = await applyPack(
      solutionPack([{ path: "config/001_types.sql", sql: CONFIG_SQL }]),
      { tenantId: TENANT, ownerUserId: OWNER, actorSub: ACTOR, dryRun: true },
    );

    expect(result.dryRun).toBe(true);
    expect(result.configPreview).toEqual([
      {
        file: "config/001_types.sql",
        tables: [
          {
            table: "public.entity_fields",
            inserted: 1,
            updated: 0,
            deleted: 0,
          },
          { table: "public.entity_types", inserted: 1, updated: 1, deleted: 0 },
        ],
      },
    ]);
    expect(result.plannedChanges).toEqual([
      { kind: "automation_rule", name: "Dry-run rule", action: "add" },
    ]);
    expect(await snapshot()).toEqual(before);
    expect(await otherTenantTypes()).toBe(1);
  });

  it("refuses config SQL that writes another tenant's row, and rolls everything back", async () => {
    const before = await snapshot();

    const err = await applyPack(
      solutionPack([
        { path: "config/001_types.sql", sql: CONFIG_SQL },
        {
          path: "config/002_cross.sql",
          sql: `INSERT INTO entity_types (id, tenant_id, name, plural, icon, allow_custom_fields)
VALUES (gen_random_uuid(), '${OTHER}', 'Planted', 'Planted', 'x', true);`,
        },
      ]),
      { tenantId: TENANT, ownerUserId: OWNER, actorSub: ACTOR, dryRun: true },
    ).catch((e: unknown) => e);

    if (!(err instanceof PackApplyError)) throw err;
    expect(err.problems[0]).toContain("dry-run: config/002_cross.sql failed");
    // Row-level security refuses the row: insufficient_privilege.
    expect(err.problems[0]).toContain("SQLSTATE 42501");
    expect(await snapshot()).toEqual(before);
    expect(await otherTenantTypes()).toBe(1);
  });

  it("gives up after the lock timeout instead of waiting on a row the tenant holds", async () => {
    await db.transaction(async (holder) => {
      await holder.execute(
        sql`SELECT id FROM entity_types WHERE tenant_id = ${TENANT} AND name = 'Locked' FOR UPDATE`,
      );
      const started = Date.now();
      const err = await applyPack(
        solutionPack([
          {
            path: "config/001_touch.sql",
            sql: "UPDATE entity_types SET icon = 'x' WHERE name = 'Locked' AND tenant_id = '{TENANT_ID}';",
          },
        ]),
        { tenantId: TENANT, ownerUserId: OWNER, actorSub: ACTOR, dryRun: true },
      ).catch((e: unknown) => e);

      if (!(err instanceof PackApplyError)) throw err;
      // lock_not_available, raised by lock_timeout well before statement_timeout.
      expect(err.problems[0]).toContain("SQLSTATE 55P03");
      expect(Date.now() - started).toBeLessThan(30_000);
    });
    // The lock timeout is 5 s, the same as vitest's default test timeout.
  }, 30_000);

  it("reports a failing config file and rolls back the statements before it", async () => {
    const before = await snapshot();

    const err = await applyPack(
      solutionPack([
        { path: "config/001_types.sql", sql: CONFIG_SQL },
        {
          path: "config/002_bad.sql",
          sql: "INSERT INTO no_such_table (tenant_id) VALUES ('{TENANT_ID}');",
        },
      ]),
      { tenantId: TENANT, ownerUserId: OWNER, actorSub: ACTOR, dryRun: true },
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(PackApplyError);
    expect((err as PackApplyError).problems).toEqual([
      expect.stringContaining("dry-run: config/002_bad.sql failed"),
    ]);
    expect((err as PackApplyError).problems[0]).toContain("SQLSTATE 42P01");
    expect(await snapshot()).toEqual(before);
  });

  it("reports the tenant guard's own message when a config file changes the tenant setting", async () => {
    const err = await applyPack(
      solutionPack([
        {
          path: "config/001_switch.sql",
          sql: "SELECT set_config('app.tenant_id', '00000000-0000-4000-8000-000000000000', true);",
        },
      ]),
      { tenantId: TENANT, ownerUserId: OWNER, actorSub: ACTOR, dryRun: true },
    ).catch((e: unknown) => e);

    if (!(err instanceof PackApplyError)) throw err;
    expect(err.problems[0]).toContain(
      "pack config SQL changed the tenant setting or the role",
    );
  });

  it("refuses a dry-run against a sandbox tenant", async () => {
    await db
      .update(tenants)
      .set({ isSandbox: true, loginKey: "c00000000000c1c1" })
      .where(eq(tenants.id, TENANT));
    try {
      await expect(
        applyPack(
          solutionPack([{ path: "config/001_types.sql", sql: CONFIG_SQL }]),
          {
            tenantId: TENANT,
            ownerUserId: OWNER,
            actorSub: ACTOR,
            dryRun: true,
          },
        ),
      ).rejects.toThrow("solution packs only apply to real tenants");
    } finally {
      await db
        .update(tenants)
        .set({ isSandbox: false, loginKey: null })
        .where(eq(tenants.id, TENANT));
    }
  });
});
