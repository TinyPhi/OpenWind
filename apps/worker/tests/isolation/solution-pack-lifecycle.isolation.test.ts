/**
 * #1500 (ADR-022 Amendment 2, Decisions 4-5): the solution-pack lifecycle against a real Postgres —
 * first apply, a refused upgrade that rolls back, the upgrade after the edit is resolved, an idempotent
 * re-apply, two concurrent applies serialised by the advisory lock, and the real-tenant guard.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db, tenants, tenantUsers } from "@platform/db";
import { applyPack, recordPackAppliedOnce } from "../../src/demo-pack/apply.js";
import {
  PackApplyError,
  automationRuleContentHash,
} from "../../src/demo-pack/apply-config.js";
import type { LoadedPack } from "../../src/demo-pack/loader.js";

const TENANT = "cccccccc-1500-4000-c000-0000000000c1";
const OWNER = "u-sol-lifecycle-owner";
const ACTOR = "pa-lifecycle";
// The audit logs are append-only, so a fresh pack id per run keeps the counts below exact.
const PACK_ID = `lifecycle-sol-${Date.now()}`;

// A later change reads the owner's Zitadel roles (#1498); answer as an admin so this test does not
// depend on a live Zitadel. Nothing on this branch imports it yet, so the mock is inert here.
const zitadel = vi.hoisted(() => ({ down: false }));
vi.mock("@platform/auth", () => ({
  readUserRoles: async () => {
    if (zitadel.down) throw new Error("zitadel unreachable");
    return {
      rolesByUserId: new Map([[OWNER, ["admin"]]]),
      complete: true,
    };
  },
  readUserState: async () => {
    if (zitadel.down) throw new Error("zitadel unreachable");
    return { complete: true, state: "USER_STATE_ACTIVE" };
  },
}));
// A tenant member who is not an admin and never applied anything.
const MEMBER = "u-sol-lifecycle-member";

interface RuleSpec {
  name: string;
  priority: number;
}

function solutionPack(
  version: number,
  rules: RuleSpec[],
  icon: string,
): LoadedPack {
  return {
    dir: "/tmp/sol-lifecycle",
    manifest: {
      id: PACK_ID,
      version,
      title: "Lifecycle solution",
      vertical: "ops",
      mode: "solution",
      rngSeed: 1,
      requiresModules: [],
      personas: [],
      outboundActions: [],
    },
    configSql: [
      {
        path: "config/001_types.sql",
        sql: `
INSERT INTO entity_types (id, tenant_id, name, plural, icon, allow_custom_fields)
SELECT gen_random_uuid(), '{TENANT_ID}', 'Lifecycle Item', 'Lifecycle Items', '${icon}', true
WHERE NOT EXISTS (SELECT 1 FROM entity_types WHERE name = 'Lifecycle Item' AND tenant_id = '{TENANT_ID}');
UPDATE entity_types SET icon = '${icon}' WHERE name = 'Lifecycle Item' AND tenant_id = '{TENANT_ID}';
`,
      },
    ],
    plan: {
      entities: [],
      teams: [],
      services: [],
      onCallSchedules: [],
      scheduleRules: [],
      automationRules: rules.map((r) => ({
        name: r.name,
        enabled: false,
        trigger: "workflow.transitioned",
        triggerConfig: { to: "closed" },
        actions: [],
        priority: r.priority,
      })),
    },
    verify: null,
    demoGuide: null,
  };
}

const opts = { tenantId: TENANT, ownerUserId: OWNER, actorSub: ACTOR };

interface RuleRow {
  name: string;
  is_enabled: boolean;
  trigger_type: string;
  trigger_config: unknown;
  conditions: unknown;
  actions: unknown;
  priority: number;
}

async function rules(): Promise<Map<string, RuleRow>> {
  const rows = await db.execute<RuleRow>(
    sql`SELECT name, is_enabled, trigger_type, trigger_config, conditions, actions, priority
        FROM automation_rules WHERE tenant_id = ${TENANT} ORDER BY name`,
  );
  return new Map(rows.map((r) => [r.name, r]));
}

function hashOf(row: RuleRow): string {
  return automationRuleContentHash({
    isEnabled: row.is_enabled,
    triggerType: row.trigger_type,
    triggerConfig: row.trigger_config,
    conditions: row.conditions,
    actions: row.actions,
    priority: row.priority,
  });
}

async function packVersion(): Promise<{
  applied_version: number;
  row_hashes: Record<string, string>;
  last_error: string | null;
} | null> {
  const rows = await db.execute<{
    applied_version: number;
    row_hashes: Record<string, string>;
    last_error: string | null;
  }>(
    sql`SELECT applied_version, row_hashes, last_error FROM tenant_pack_versions
        WHERE tenant_id = ${TENANT} AND pack_id = ${PACK_ID}`,
  );
  return rows[0] ?? null;
}

async function icon(): Promise<string | null> {
  const rows = await db.execute<{ icon: string }>(
    sql`SELECT icon FROM entity_types WHERE tenant_id = ${TENANT} AND name = 'Lifecycle Item'`,
  );
  return rows[0]?.icon ?? null;
}

async function auditCounts(
  version: number,
): Promise<{ tenant: number; platform: number }> {
  const tenant = await db.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM admin_audit_log
        WHERE tenant_id = ${TENANT} AND action = 'pack.applied'
          AND metadata ->> 'packId' = ${PACK_ID} AND metadata ->> 'version' = ${String(version)}`,
  );
  const platform = await db.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM platform_admin_audit_log
        WHERE target_tenant_id = ${TENANT} AND action = 'pack.applied'
          AND metadata ->> 'packId' = ${PACK_ID} AND metadata ->> 'version' = ${String(version)}`,
  );
  return {
    tenant: Number(tenant[0]?.n ?? 0),
    platform: Number(platform[0]?.n ?? 0),
  };
}

async function purge(): Promise<void> {
  for (const table of [
    "entity_types",
    "automation_rules",
    "tenant_pack_versions",
    "tenant_users",
  ]) {
    await db.execute(
      sql.raw(`DELETE FROM ${table} WHERE tenant_id = '${TENANT}'`),
    );
  }
  await db.delete(tenants).where(eq(tenants.id, TENANT));
}

// No catch: deleting rows that are not there never fails, so an error here is real (a foreign key,
// say) and should fail with its own cause, not as a duplicate-slug error in the next run.
beforeAll(async () => {
  await purge();
  await db.insert(tenants).values({
    id: TENANT,
    name: "Solution lifecycle tenant",
    slug: "sol-lifecycle-1500",
    isSandbox: false,
    zitadelOrgId: "org-sol-lifecycle-1500",
    config: { installed_modules: [] },
  });
  await db.insert(tenantUsers).values([
    {
      tenantId: TENANT,
      userId: OWNER,
      email: "owner@sol-lifecycle.test",
      displayName: "Owner",
    },
    {
      tenantId: TENANT,
      userId: MEMBER,
      email: "member@sol-lifecycle.test",
      displayName: "Member",
    },
  ]);
});

afterAll(async () => {
  await purge();
});

// The steps build on each other, so they run in order in one describe.
describe("solution pack lifecycle against real Postgres (#1500)", () => {
  const V1 = [
    { name: "Rule A", priority: 1 },
    { name: "Rule B", priority: 2 },
  ];
  // Rule B comes first so its update has run when Rule A is refused: the rollback must undo it.
  const V2 = [
    { name: "Rule B", priority: 3 },
    { name: "Rule A", priority: 10 },
  ];

  it("applies v1: config rows, version, round-tripping hashes and both audit logs", async () => {
    const result = await applyPack(solutionPack(1, V1, "v1"), opts);

    expect(result.skipped).toBe(false);
    expect(await icon()).toBe("v1");
    const live = await rules();
    expect([...live.keys()]).toEqual(["Rule A", "Rule B"]);

    const version = await packVersion();
    expect(version?.applied_version).toBe(1);
    expect(version?.last_error).toBeNull();
    expect(Object.keys(version?.row_hashes ?? {}).sort()).toEqual([
      "automation_rule:Rule A",
      "automation_rule:Rule B",
    ]);
    for (const [name, row] of live) {
      const stored = version?.row_hashes[`automation_rule:${name}`];
      expect(stored).toMatch(/^[0-9a-f]{64}$/);
      expect(stored).toBe(hashOf(row));
    }

    expect(await auditCounts(1)).toEqual({ tenant: 1, platform: 1 });
  });

  it("refuses v2 when the tenant edited a managed row, and rolls back every write", async () => {
    await db.execute(
      sql`UPDATE automation_rules SET priority = 50 WHERE tenant_id = ${TENANT} AND name = 'Rule A'`,
    );
    const versionBefore = await packVersion();

    const err = await applyPack(solutionPack(2, V2, "v2"), opts).catch(
      (e: unknown) => e,
    );

    if (!(err instanceof PackApplyError)) throw err;
    expect(err.problems).toEqual([
      expect.stringContaining("rolled back — 1 managed row(s) refused"),
      'automation_rule "Rule A": row was modified by the tenant since the previous pack apply',
    ]);

    const live = await rules();
    expect(live.get("Rule A")?.priority).toBe(50);
    expect(live.get("Rule B")?.priority).toBe(2);
    expect(await icon()).toBe("v1");

    const version = await packVersion();
    expect(version?.applied_version).toBe(1);
    expect(version?.row_hashes).toEqual(versionBefore?.row_hashes);
    // last_error records the error's name or SQLSTATE, never its message.
    expect(version?.last_error).toBe("PackApplyError");

    expect(await auditCounts(2)).toEqual({ tenant: 0, platform: 0 });
  });

  it("applies v2 once the edit is resolved, and a re-apply of v2 is a no-op", async () => {
    await db.execute(
      sql`UPDATE automation_rules SET priority = 1 WHERE tenant_id = ${TENANT} AND name = 'Rule A'`,
    );

    const result = await applyPack(solutionPack(2, V2, "v2"), opts);
    expect(result.skipped).toBe(false);
    expect(result.plannedChanges).toEqual([
      { kind: "automation_rule", name: "Rule B", action: "update" },
      { kind: "automation_rule", name: "Rule A", action: "update" },
    ]);

    const live = await rules();
    expect(live.get("Rule A")?.priority).toBe(10);
    expect(live.get("Rule B")?.priority).toBe(3);
    expect(await icon()).toBe("v2");

    const version = await packVersion();
    expect(version?.applied_version).toBe(2);
    expect(version?.last_error).toBeNull();
    for (const [name, row] of live) {
      expect(version?.row_hashes[`automation_rule:${name}`]).toBe(hashOf(row));
    }
    expect(await auditCounts(2)).toEqual({ tenant: 1, platform: 1 });

    const again = await applyPack(solutionPack(2, V2, "v2"), opts);
    expect(again.skipped).toBe(true);
    expect(await packVersion()).toEqual(version);
    expect(await rules()).toEqual(live);
    expect(await auditCounts(2)).toEqual({ tenant: 1, platform: 1 });
  });

  it("serialises two concurrent applies of v3: one applies, the other finds it applied", async () => {
    const V3 = [
      { name: "Rule A", priority: 11 },
      { name: "Rule B", priority: 4 },
    ];

    const results = await Promise.all([
      applyPack(solutionPack(3, V3, "v3"), opts),
      applyPack(solutionPack(3, V3, "v3"), opts),
    ]);

    expect(results.map((r) => r.skipped).sort()).toEqual([false, true]);
    expect((await packVersion())?.applied_version).toBe(3);
    const live = await rules();
    expect(live.get("Rule A")?.priority).toBe(11);
    expect(live.get("Rule B")?.priority).toBe(4);

    const counts = await auditCounts(3);
    expect(counts.tenant).toBe(1);
    // #1526: the winner's post-commit write and the waiter's backfill share one locked check.
    expect(counts.platform).toBe(1);
  });

  it("names the stored owner, not this run's --owner, when it backfills a missing platform entry", async () => {
    // A version that committed and then crashed before its platform audit entry: the version row
    // exists and the platform log has no entry for it. A fresh pack id keeps the append-only log clean.
    const crashedPack = `${PACK_ID}-crashed`;
    await db.execute(sql`
      INSERT INTO tenant_pack_versions (tenant_id, pack_id, applied_version, applied_at, applied_by, row_hashes)
      VALUES (${TENANT}, ${crashedPack}, 1, now(), ${OWNER}, '{}'::jsonb)`);
    const pack = solutionPack(1, [{ name: "Rule A", priority: 1 }], "v1");
    pack.manifest.id = crashedPack;

    zitadel.down = true;
    try {
      const result = await applyPack(pack, { ...opts, ownerUserId: MEMBER });
      expect(result.skipped).toBe(true);
    } finally {
      zitadel.down = false;
    }

    const entries = await db.execute<{ owner: string | null; by: string }>(
      sql`SELECT metadata ->> 'ownerUserId' AS owner, metadata ->> 'backfilledBy' AS by
          FROM platform_admin_audit_log
          WHERE target_tenant_id = ${TENANT} AND action = 'pack.applied'
            AND metadata ->> 'packId' = ${crashedPack}`,
    );
    expect([...entries]).toEqual([{ owner: OWNER, by: ACTOR }]);
  });

  it("leaves exactly one platform pack.applied entry when the winner's write and a backfill race (#1526)", async () => {
    // The race window itself is too narrow to hit on demand, so this runs the two writers it is
    // between, the applying run's write and the waiter's backfill, at the same moment, several times.
    const racedPack = `${PACK_ID}-raced`;
    const writes = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        recordPackAppliedOnce({
          tenantId: TENANT,
          packId: racedPack,
          version: 1,
          actorSub: ACTOR,
          metadata:
            i % 2 === 0
              ? { packId: racedPack, version: 1, mode: "solution" }
              : {
                  packId: racedPack,
                  version: 1,
                  mode: "solution",
                  ownerUserId: OWNER,
                  backfilled: true,
                  backfilledBy: ACTOR,
                },
        }),
      ),
    );

    expect(writes.filter(Boolean)).toHaveLength(1);
    const entries = await db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM platform_admin_audit_log
          WHERE target_tenant_id = ${TENANT} AND action = 'pack.applied'
            AND metadata ->> 'packId' = ${racedPack} AND metadata ->> 'version' = '1'`,
    );
    expect(Number(entries[0]?.n ?? 0)).toBe(1);
  });

  it("refuses to apply to a tenant that has become a sandbox, and changes nothing", async () => {
    await db
      .update(tenants)
      .set({ isSandbox: true, loginKey: "c00000000000c150" })
      .where(eq(tenants.id, TENANT));
    try {
      const before = await packVersion();
      await expect(
        applyPack(
          solutionPack(
            4,
            [
              { name: "Rule A", priority: 12 },
              { name: "Rule B", priority: 5 },
            ],
            "v4",
          ),
          opts,
        ),
      ).rejects.toThrow("solution packs only apply to real tenants");
      expect((await packVersion())?.applied_version).toBe(
        before?.applied_version,
      );
      expect(await icon()).toBe("v3");
      expect(await auditCounts(4)).toEqual({ tenant: 0, platform: 0 });
    } finally {
      await db
        .update(tenants)
        .set({ isSandbox: false, loginKey: null })
        .where(eq(tenants.id, TENANT));
    }
  });
});
