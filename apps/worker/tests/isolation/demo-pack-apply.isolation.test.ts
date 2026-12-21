/**
 * docs/specs/demo-packs.md R2, R3, R15: applying a demo pack against a real Postgres. The engine, the
 * tenant context and the RLS policies are the real ones. Only BullMQ and the queue module are mocked
 * (as in the sibling tenant-purge tests), so the rollback case can run the real tenant purge.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  automationRules,
  db,
  entityInstances,
  entityTypes,
  executeRawInTenantContext,
  onCallSchedules,
  outboxEvents,
  scheduleRules,
  services,
  teamMembers,
  teams,
  tenants,
  tenantUsers,
  withTenantContext,
  withTenantLifecycleContext,
} from "@platform/db";
import { applyPack, sandboxGuardSql } from "../../src/demo-pack/apply.js";
import { PackApplyError } from "../../src/demo-pack/apply-config.js";
import { loadPack, type LoadedPack } from "../../src/demo-pack/loader.js";
import { verifyPack } from "../../src/demo-pack/verify.js";

// Each BullMQ worker a module creates registers its processor here under its queue name.
const processors = new Map<string, (job: unknown) => Promise<void>>();
vi.mock("bullmq", () => ({
  Queue: vi.fn(),
  Worker: vi.fn().mockImplementation(function (
    queue: string,
    processor: (job: unknown) => Promise<void>,
  ) {
    processors.set(queue, processor);
    return { on: vi.fn(), close: vi.fn() };
  }),
}));
const mockPurgeAdd = vi.fn();
vi.mock("../../src/queues.js", () => ({
  connection: {},
  tenantPurgeQueue: { add: (...args: unknown[]) => mockPurgeAdd(...args) },
}));

const T = {
  a: "aaaaaaaa-2001-4000-a000-0000000000a1",
  d: "dddddddd-2001-4000-d000-0000000000d4",
  other: "bbbbbbbb-2001-4000-b000-0000000000b2",
  real: "cccccccc-2001-4000-c000-0000000000c3",
  few: "eeeeeeee-2001-4000-e000-0000000000e5",
  rollback: "ffffffff-2001-4000-f000-0000000000f6",
} as const;
const ALL = Object.values(T);
const DAY = 24 * 60 * 60 * 1000;

// Each case applies a whole pack (dozens of engine calls); the suite shares one database with
// every other isolation file, so the default 5 s is too tight when the machine is busy.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const CONFIG_SQL = `
INSERT INTO entity_types (id, tenant_id, name, plural, icon, allow_custom_fields)
SELECT gen_random_uuid(), '{TENANT_ID}', 'Area', 'Areas', 'map', true
WHERE NOT EXISTS (SELECT 1 FROM entity_types WHERE name = 'Area' AND tenant_id = '{TENANT_ID}');
INSERT INTO entity_types (id, tenant_id, name, plural, icon, allow_custom_fields)
SELECT gen_random_uuid(), '{TENANT_ID}', 'Request', 'Requests', 'ticket', true
WHERE NOT EXISTS (SELECT 1 FROM entity_types WHERE name = 'Request' AND tenant_id = '{TENANT_ID}');

INSERT INTO entity_fields (id, entity_type_id, tenant_id, name, label, field_type, is_required, is_indexed, sort_order, config, is_system)
VALUES
  (gen_random_uuid(), (SELECT id FROM entity_types WHERE name = 'Area' AND tenant_id = '{TENANT_ID}'), '{TENANT_ID}', 'title', 'Title', 'text', true, true, 0, '{}'::jsonb, true),
  (gen_random_uuid(), (SELECT id FROM entity_types WHERE name = 'Request' AND tenant_id = '{TENANT_ID}'), '{TENANT_ID}', 'title', 'Title', 'text', true, true, 0, '{}'::jsonb, true),
  (gen_random_uuid(), (SELECT id FROM entity_types WHERE name = 'Request' AND tenant_id = '{TENANT_ID}'), '{TENANT_ID}', 'area', 'Area', 'entity_ref', false, false, 1, '{}'::jsonb, false)
ON CONFLICT (entity_type_id, name) DO NOTHING;

INSERT INTO workflows (id, tenant_id, entity_type_id, name, initial_state)
SELECT gen_random_uuid(), '{TENANT_ID}', (SELECT id FROM entity_types WHERE name = 'Request' AND tenant_id = '{TENANT_ID}'), 'Requests', 'open'
WHERE NOT EXISTS (
  SELECT 1 FROM workflows
  WHERE entity_type_id = (SELECT id FROM entity_types WHERE name = 'Request' AND tenant_id = '{TENANT_ID}') AND tenant_id = '{TENANT_ID}'
);
DELETE FROM workflow_transitions WHERE workflow_id = (SELECT id FROM workflows WHERE entity_type_id = (SELECT id FROM entity_types WHERE name = 'Request' AND tenant_id = '{TENANT_ID}') AND tenant_id = '{TENANT_ID}');
DELETE FROM workflow_states WHERE workflow_id = (SELECT id FROM workflows WHERE entity_type_id = (SELECT id FROM entity_types WHERE name = 'Request' AND tenant_id = '{TENANT_ID}') AND tenant_id = '{TENANT_ID}');

INSERT INTO workflow_states (id, workflow_id, tenant_id, name, label, color, is_terminal, sort_order)
SELECT gen_random_uuid(), w.id, '{TENANT_ID}', s.name, s.label, '#888780', s.terminal, s.ord
FROM (SELECT id FROM workflows WHERE entity_type_id = (SELECT id FROM entity_types WHERE name = 'Request' AND tenant_id = '{TENANT_ID}') AND tenant_id = '{TENANT_ID}') w,
  (VALUES ('open','Open',false,1), ('in_progress','In progress',false,2), ('done','Done',false,3), ('verified','Verified',true,4)) AS s(name,label,terminal,ord);

INSERT INTO workflow_transitions (id, workflow_id, tenant_id, from_state, to_state, label, allowed_roles, requires_comment, requires_fields)
SELECT gen_random_uuid(), w.id, '{TENANT_ID}', t.f, t.t, t.l, t.roles, false, ARRAY[]::text[]
FROM (SELECT id FROM workflows WHERE entity_type_id = (SELECT id FROM entity_types WHERE name = 'Request' AND tenant_id = '{TENANT_ID}') AND tenant_id = '{TENANT_ID}') w,
  (VALUES ('open','in_progress','Start',ARRAY[]::text[]), ('in_progress','done','Finish',ARRAY[]::text[]), ('done','verified','Verify',ARRAY['agent','admin'])) AS t(f,t,l,roles);
`;

const MANIFEST = {
  id: "apply-test",
  version: 1,
  title: "Apply test",
  vertical: "test",
  rngSeed: 11,
  personas: [
    { id: "boss", label: "Boss", role: "admin" },
    { id: "lead", label: "Lead", role: "agent" },
    { id: "staff", label: "Staff", role: "user" },
    { id: "staff2", label: "Staff 2", role: "user" },
  ],
};

const PLAN = {
  teams: [{ name: "North", description: "North block", members: ["lead"] }],
  services: [{ name: "Cleaning", team: "North" }],
  onCallSchedules: [
    {
      team: "North",
      label: "This week",
      primary: "lead",
      backup: "boss",
      starts: "-1d",
      ends: "+6d",
    },
  ],
  entities: [
    { key: "area", type: "Area", count: 3, title: "Area {n}" },
    {
      key: "req",
      type: "Request",
      count: 12,
      title: {
        $pick: ["Lift stuck", "Lobby dirty", "Leak in basement", "Light out"],
      },
      refs: { area: "@area" },
      created: { $between: ["-30d", "-3d"] },
      due: "+2d",
      assignee: "auto",
      paths: [
        { weight: 3, states: ["in_progress", "done", "verified"] },
        { weight: 2, states: ["in_progress"] },
        { weight: 2, states: [] },
      ],
    },
    {
      key: "mine",
      type: "Request",
      title: "Assigned to staff",
      assignee: "persona:staff",
      createdBy: "persona:staff2",
      created: "-1d",
      due: "+1d",
    },
  ],
  scheduleRules: [
    {
      name: "Morning round",
      cron: "0 8 * * *",
      timezone: "Asia/Kolkata",
      type: "Request",
      firstFire: "+2m",
      template: {
        title: "Round {{date}}",
        due_days: 1,
        remark: "Daily round",
        team: "North",
      },
    },
  ],
  automationRules: [
    {
      name: "Route to on-call",
      trigger: "entity.created",
      triggerConfig: {},
      actions: [{ type: "resolve_oncall", config: {} }],
    },
    {
      name: "Demo escalation",
      trigger: "workflow.transitioned",
      triggerConfig: { entityType: "Request" },
      actions: [{ type: "set_field", config: { field: "remark", value: "x" } }],
    },
  ],
};

let root: string;
const packs = new Map<string, LoadedPack>();

async function writePack(
  name: string,
  plan: unknown,
  manifest: object = MANIFEST,
  verify?: object,
): Promise<LoadedPack> {
  const dir = join(root, name);
  mkdirSync(join(dir, "config"), { recursive: true });
  mkdirSync(join(dir, "data"), { recursive: true });
  writeFileSync(join(dir, "pack.json"), JSON.stringify(manifest));
  writeFileSync(join(dir, "config", "001_types.sql"), CONFIG_SQL);
  writeFileSync(join(dir, "data", "001_plan.json"), JSON.stringify(plan));
  if (verify) writeFileSync(join(dir, "verify.json"), JSON.stringify(verify));
  const pack = await loadPack(dir, root);
  packs.set(name, pack);
  return pack;
}

async function seedTenant(
  id: string,
  opts: { sandbox: boolean; accounts: number; slug: string },
): Promise<void> {
  await db.insert(tenants).values({
    id,
    name: `apply-test ${opts.slug}`,
    slug: `apply-test-${opts.slug}`,
    isSandbox: opts.sandbox,
    // The tenants_login_key_check wants 16 lowercase hex characters for a sandbox.
    loginKey: opts.sandbox ? id.replaceAll("-", "").slice(-16) : null,
    config: { installed_modules: [] },
  });
  for (let i = 1; i <= opts.accounts; i++) {
    await db.insert(tenantUsers).values({
      tenantId: id,
      userId: `u-dp-${opts.slug}-${i}`,
      email: `acct${i}@${opts.slug}.test`,
      displayName: `Account ${i}`,
    });
  }
}

async function wipeRecords(tenantId: string): Promise<void> {
  await db.execute(
    sql`DELETE FROM workflow_events WHERE tenant_id = ${tenantId}`,
  );
  await db.execute(
    sql`DELETE FROM outbox_events WHERE tenant_id = ${tenantId}`,
  );
  await db.execute(
    sql`DELETE FROM entity_relations WHERE tenant_id = ${tenantId}`,
  );
  await db.execute(
    sql`DELETE FROM entity_instances WHERE tenant_id = ${tenantId}`,
  );
}

async function purge(): Promise<void> {
  for (const id of ALL) {
    await wipeRecords(id);
    for (const table of [
      "schedule_executions",
      "schedule_rules",
      "automation_rules",
      "on_call_schedules",
      "team_members",
      "services",
      "teams",
      "workflow_transitions",
      "workflow_states",
      "workflows",
      "entity_fields",
      "entity_types",
      "tenant_users",
    ]) {
      await db.execute(
        sql.raw(`DELETE FROM ${table} WHERE tenant_id = '${id}'`),
      );
    }
    await db.delete(tenants).where(eq(tenants.id, id));
  }
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "demo-pack-apply-"));
  await purge().catch(() => undefined);
  await seedTenant(T.a, { sandbox: true, accounts: 5, slug: "ta" });
  await seedTenant(T.d, { sandbox: true, accounts: 4, slug: "td" });
  await seedTenant(T.other, { sandbox: true, accounts: 4, slug: "tb" });
  await seedTenant(T.real, { sandbox: false, accounts: 4, slug: "tc" });
  await seedTenant(T.few, { sandbox: true, accounts: 2, slug: "te" });
  await writePack("good", PLAN);
});

afterAll(async () => {
  await purge().catch(() => undefined);
  rmSync(root, { recursive: true, force: true });
});

const good = (): LoadedPack => packs.get("good") as LoadedPack;

async function instancesOf(tenantId: string, typeName: string) {
  return db
    .select({
      id: entityInstances.id,
      state: entityInstances.currentState,
      createdAt: entityInstances.createdAt,
      dueDate: entityInstances.dueDate,
      assignedTo: entityInstances.assignedTo,
      createdBy: entityInstances.createdBy,
      fields: entityInstances.fields,
    })
    .from(entityInstances)
    .innerJoin(entityTypes, eq(entityTypes.id, entityInstances.entityTypeId))
    .where(
      and(
        eq(entityInstances.tenantId, tenantId),
        eq(entityTypes.name, typeName),
      ),
    );
}

describe("applyPack", () => {
  let first: Awaited<ReturnType<typeof applyPack>>;

  it("creates the records, resolves entity refs by key and reports per-state counts", async () => {
    first = await applyPack(good(), { tenantId: T.a });
    expect(first.entities).toBe(16);
    // Each persona reports its account's display name so the operator can tell the logins apart.
    expect(first.personas.every((p) => p.name?.startsWith("Account "))).toBe(
      true,
    );
    const areas = await instancesOf(T.a, "Area");
    const requests = await instancesOf(T.a, "Request");
    expect(areas.length).toBe(3);
    expect(requests.length).toBe(13);

    const areaIds = new Set(areas.map((a) => a.id));
    const counts: Record<string, number> = {};
    for (const r of requests) counts[r.state] = (counts[r.state] ?? 0) + 1;
    expect(counts).toEqual(first.byState["Request"]);
    for (const r of requests.filter(
      (r) => (r.fields as Record<string, unknown>)["area"],
    )) {
      expect(
        areaIds.has((r.fields as Record<string, string>)["area"] as string),
      ).toBe(true);
    }
    expect(
      requests.filter((r) => (r.fields as Record<string, unknown>)["area"])
        .length,
    ).toBe(12);
  });

  it("shifts created and due dates into the past so records read as overdue, and keeps due after created", async () => {
    const now = Date.now();
    const requests = await instancesOf(T.a, "Request");
    const mine = requests.find(
      (r) =>
        (r.fields as Record<string, string>)["title"] === "Assigned to staff",
    );
    expect(mine).toBeDefined();
    expect(now - (mine?.createdAt.getTime() ?? now)).toBeGreaterThan(
      DAY - 60_000,
    );
    for (const r of requests) {
      expect(r.dueDate).not.toBeNull();
      expect((r.dueDate as Date).getTime()).toBeGreaterThan(
        r.createdAt.getTime(),
      );
      expect(r.createdAt.getTime()).toBeLessThan(now - 12 * 60 * 60 * 1000);
    }
    expect(requests.some((r) => (r.dueDate as Date).getTime() < now)).toBe(
      true,
    );
  });

  it("assigns persona:staff to that persona's account and spreads auto over non-admin accounts", async () => {
    const staff = first.personas.find((p) => p.personaId === "staff");
    const boss = first.personas.find((p) => p.personaId === "boss");
    const requests = await instancesOf(T.a, "Request");
    const mine = requests.find(
      (r) =>
        (r.fields as Record<string, string>)["title"] === "Assigned to staff",
    );
    expect(mine?.assignedTo).toBe(staff?.userId);
    const auto = requests.filter((r) => r !== mine);
    expect(auto.every((r) => r.assignedTo !== boss?.userId)).toBe(true);
    expect(new Set(auto.map((r) => r.assignedTo)).size).toBeGreaterThan(1);
  });

  it("records who raised a request: createdBy resolves to that persona's account, otherwise the system", async () => {
    const staff2 = first.personas.find((p) => p.personaId === "staff2");
    const requests = await instancesOf(T.a, "Request");
    const mine = requests.find(
      (r) =>
        (r.fields as Record<string, string>)["title"] === "Assigned to staff",
    );
    expect(mine?.createdBy).toBe(staff2?.userId);
    const others = requests.filter((r) => r !== mine);
    expect(others.every((r) => r.createdBy !== staff2?.userId)).toBe(true);
  });

  it("leaves no undelivered outbox event, so no automation or notification can fire from the data", async () => {
    const pending = await db
      .select({ id: outboxEvents.id })
      .from(outboxEvents)
      .where(
        and(eq(outboxEvents.tenantId, T.a), isNull(outboxEvents.deliveredAt)),
      );
    expect(pending).toEqual([]);
    // Not vacuous: creating and moving records does write outbox rows; they were all marked delivered.
    const written = await db
      .select({ id: outboxEvents.id })
      .from(outboxEvents)
      .where(eq(outboxEvents.tenantId, T.a));
    expect(written.length).toBeGreaterThan(0);
  });

  it("creates teams, members, services, an on-call window, a schedule rule anchored two minutes out, and an automation rule", async () => {
    const [team] = await db
      .select()
      .from(teams)
      .where(and(eq(teams.tenantId, T.a), eq(teams.name, "North")));
    expect(team).toBeDefined();
    const lead = first.personas.find((p) => p.personaId === "lead")?.userId;
    const members = await db
      .select()
      .from(teamMembers)
      .where(eq(teamMembers.tenantId, T.a));
    expect(members.map((m) => m.userId)).toEqual([lead]);
    expect(
      (await db.select().from(services).where(eq(services.tenantId, T.a)))
        .length,
    ).toBe(1);
    expect(
      (
        await db
          .select()
          .from(onCallSchedules)
          .where(eq(onCallSchedules.tenantId, T.a))
      ).length,
    ).toBe(1);
    const [rule] = await db
      .select()
      .from(scheduleRules)
      .where(eq(scheduleRules.tenantId, T.a));
    expect(
      rule?.nextFireAt &&
        Math.abs(rule.nextFireAt.getTime() - (Date.now() + 120_000)),
    ).toBeLessThan(90_000);
    expect(rule?.timezone).toBe("Asia/Kolkata");
    expect(
      (
        await db
          .select()
          .from(automationRules)
          .where(eq(automationRules.tenantId, T.a))
      ).length,
    ).toBe(2);
  });

  it("writes nothing to any other tenant", async () => {
    for (const id of [T.other, T.real, T.d]) {
      const rows = await db
        .select({ id: entityInstances.id })
        .from(entityInstances)
        .where(eq(entityInstances.tenantId, id));
      expect(rows).toEqual([]);
      for (const table of [
        teams,
        services,
        onCallSchedules,
        scheduleRules,
        automationRules,
      ]) {
        const found = await db
          .select({ id: table.id })
          .from(table)
          .where(eq(table.tenantId, id));
        expect(found).toEqual([]);
      }
    }
  });

  it("refuses a second apply while the pack's records exist, and changes nothing", async () => {
    await expect(applyPack(good(), { tenantId: T.a })).rejects.toThrow(
      /already has/,
    );
    expect((await instancesOf(T.a, "Request")).length).toBe(13);
  });

  it("re-applies after the records are removed without duplicating teams, services, on-call, rules or workflow states", async () => {
    await wipeRecords(T.a);
    const again = await applyPack(good(), { tenantId: T.a });
    expect(again.entities).toBe(16);
    expect(
      (
        await db
          .select()
          .from(teams)
          .where(and(eq(teams.tenantId, T.a), isNull(teams.deletedAt)))
      ).length,
    ).toBe(1);
    expect(
      (await db.select().from(services).where(eq(services.tenantId, T.a)))
        .length,
    ).toBe(1);
    expect(
      (
        await db
          .select()
          .from(onCallSchedules)
          .where(eq(onCallSchedules.tenantId, T.a))
      ).length,
    ).toBe(1);
    expect(
      (
        await db
          .select()
          .from(scheduleRules)
          .where(eq(scheduleRules.tenantId, T.a))
      ).length,
    ).toBe(1);
    expect(
      (
        await db
          .select()
          .from(automationRules)
          .where(eq(automationRules.tenantId, T.a))
      ).length,
    ).toBe(2);
    const states = await db.execute(
      sql`SELECT count(*)::int AS n FROM workflow_states WHERE tenant_id = ${T.a}`,
    );
    expect((states[0] as { n: number }).n).toBe(4);
  });

  it("gives two fresh tenants the same record counts per state and the same titles (spec R2)", async () => {
    const onD = await applyPack(good(), { tenantId: T.d });
    expect(onD.byState).toEqual(first.byState);
    const titles = async (t: string): Promise<string[]> =>
      (await instancesOf(t, "Request"))
        .map((r) => (r.fields as Record<string, string>)["title"] as string)
        .sort();
    expect(await titles(T.d)).toEqual(await titles(T.a));
  });
});

describe("rolling a sandbox back after a pack was applied (ADR-022 Amendment 1, #1261)", () => {
  // processSandboxProvisioningJob rolls a failed sandbox back by deleting its tenants row through the lifecycle role.
  // A pack writes teams, services, on-call and schedule rules, whose foreign keys to `tenants` do not cascade, so that
  // delete is refused (found by this test). The rollback then hands the sandbox to the tenant purge, the route a deleted
  // sandbox already takes, and this proves the whole path leaves nothing of the pack behind.
  it("refuses a direct delete, then hands the sandbox to the real purge, which removes every tenant-scoped row the pack wrote", async () => {
    await seedTenant(T.rollback, { sandbox: true, accounts: 5, slug: "tr" });
    const applied = await applyPack(good(), { tenantId: T.rollback });
    expect(applied.entities).toBeGreaterThan(0);

    const tenantTables = (
      await db.execute<{ table_name: string }>(sql`
        SELECT DISTINCT c.table_name
        FROM information_schema.columns c
        JOIN information_schema.tables t
          ON t.table_schema = c.table_schema AND t.table_name = c.table_name
        WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id'
          AND t.table_type = 'BASE TABLE'
        ORDER BY c.table_name`)
    ).map((r) => r.table_name);
    const rowsLeft = async (): Promise<Record<string, number>> => {
      const left: Record<string, number> = {};
      for (const table of tenantTables) {
        const [row] = await db.execute<{ n: string }>(
          sql.raw(
            `SELECT count(*)::text AS n FROM "${table}" WHERE tenant_id = '${T.rollback}'`,
          ),
        );
        if (Number(row?.n ?? 0) > 0) left[table] = Number(row?.n);
      }
      return left;
    };
    const before = await rowsLeft();
    // The pack really did write across the engines, or this proves nothing.
    expect(before["entity_instances"]).toBeGreaterThan(0);
    expect(before["workflow_events"]).toBeGreaterThan(0);
    expect(before["teams"]).toBeGreaterThan(0);

    // 1. The plain delete the rollback tries first is refused by a non-cascading foreign key.
    const refusal = await withTenantLifecycleContext((tx) =>
      tx.delete(tenants).where(eq(tenants.id, T.rollback)),
    ).then(
      () => null,
      (e: unknown) => String((e as Error).cause ?? e),
    );
    expect(refusal).toMatch(/violates foreign key constraint/);
    expect(await rowsLeft()).toEqual(before);

    // 2. The fallback: flip to 'deleted' and queue the purge, exactly as a deleted sandbox does.
    const { handOffToTenantPurge } =
      await import("../../src/sandbox-provisioning-worker.js");
    await handOffToTenantPurge(T.rollback);
    expect(mockPurgeAdd).toHaveBeenCalledWith(
      "purge",
      { tenantId: T.rollback },
      expect.objectContaining({ jobId: `tenant-purge-${T.rollback}` }),
    );
    const [flipped] = await db
      .select({
        status: tenants.status,
        identityCleanupAt: tenants.identityCleanupAt,
      })
      .from(tenants)
      .where(eq(tenants.id, T.rollback));
    expect(flipped?.status).toBe("deleted");
    expect(flipped?.identityCleanupAt).not.toBeNull();

    // 3. The real purge worker, run on the queued job, removes the pack's data.
    await import("../../src/tenant-purge.js");
    await processors.get("tenant-purge")!({
      id: `rollback-${T.rollback}`,
      attemptsMade: 1,
      opts: { attempts: 3 },
      data: { tenantId: T.rollback },
    });
    const [purged] = await db
      .select({ status: tenants.status })
      .from(tenants)
      .where(eq(tenants.id, T.rollback));
    expect(purged?.status).toBe("purged");
    // What the purge keeps by design, none of it the pack's data: the audit trail (anonymised in place) and,
    // when Superset's erasure is owed, the record of that debt.
    const {
      admin_audit_log: _audit,
      superset_erasure_requests: _owed,
      ...rest
    } = await rowsLeft();
    expect(rest).toEqual({});
  });
});

describe("the rollback's hand-off to the purge only ever takes a sandbox (#1261)", () => {
  it("refuses a tenant that is not a sandbox, changing nothing and queueing nothing", async () => {
    mockPurgeAdd.mockClear();
    const { handOffToTenantPurge } =
      await import("../../src/sandbox-provisioning-worker.js");

    await expect(handOffToTenantPurge(T.real)).rejects.toThrow(
      "SANDBOX_ROLLBACK_TENANT_NOT_ACTIVE",
    );

    const [row] = await db
      .select({
        status: tenants.status,
        deletionScheduledAt: tenants.deletionScheduledAt,
      })
      .from(tenants)
      .where(eq(tenants.id, T.real));
    expect(row).toEqual({ status: "active", deletionScheduledAt: null });
    expect(mockPurgeAdd).not.toHaveBeenCalled();
  });
});

describe("applyPack re-apply stability", () => {
  // These cases wipe and re-apply tenant A; leave it holding the pack again for later cases.
  afterAll(async () => {
    await wipeRecords(T.a);
    await applyPack(good(), { tenantId: T.a });
  });

  const bindings = (r: Awaited<ReturnType<typeof applyPack>>) =>
    r.personas.map((p) => `${p.personaId}=${p.userId}`);

  it("binds the same accounts when account e-mails change between applies (sign-ins rewrite them)", async () => {
    await wipeRecords(T.a);
    const first = await applyPack(good(), { tenantId: T.a });
    // Reverse the e-mail sort order, as happens when the auth middleware refreshes e-mails.
    await db.execute(
      sql`UPDATE tenant_users SET email = 'z' || (100 - substring(user_id from '[0-9]+$')::int)::text || '@x.test' WHERE tenant_id = ${T.a}`,
    );
    await wipeRecords(T.a);
    const second = await applyPack(good(), { tenantId: T.a });
    expect(bindings(second)).toEqual(bindings(first));
  });

  it("moves a persona to a different account on re-apply without colliding with the old team membership", async () => {
    await wipeRecords(T.a);
    const moved = await applyPack(good(), {
      tenantId: T.a,
      personaUsers: { lead: "u-dp-ta-5" },
    });
    expect(moved.personas.find((p) => p.personaId === "lead")?.userId).toBe(
      "u-dp-ta-5",
    );
    const members = await db
      .select({ userId: teamMembers.userId })
      .from(teamMembers)
      .where(eq(teamMembers.tenantId, T.a));
    expect(members.map((m) => m.userId)).toEqual(["u-dp-ta-5"]);
  });

  it("explains, rather than failing on a constraint, when a member is on a team the pack does not manage", async () => {
    await wipeRecords(T.a);
    const [other] = await db
      .insert(teams)
      .values({
        tenantId: T.a,
        name: "Not from the pack",
        createdBy: "u-dp-ta-1",
      })
      .returning({ id: teams.id });
    await db.insert(teamMembers).values({
      tenantId: T.a,
      teamId: other?.id as string,
      userId: "u-dp-ta-4",
      position: 0,
    });
    try {
      await expect(
        applyPack(good(), {
          tenantId: T.a,
          personaUsers: { lead: "u-dp-ta-4" },
        }),
      ).rejects.toThrow(/already on a team the pack does not manage/);
    } finally {
      await db
        .delete(teamMembers)
        .where(eq(teamMembers.teamId, other?.id as string));
      await db.delete(teams).where(eq(teams.id, other?.id as string));
    }
  });
});

describe("applyPack refusals", () => {
  it("refuses a tenant that is not a sandbox", async () => {
    await expect(applyPack(good(), { tenantId: T.real })).rejects.toThrow(
      /not a sandbox/,
    );
    expect(
      await db
        .select({ id: entityTypes.id })
        .from(entityTypes)
        .where(eq(entityTypes.tenantId, T.real)),
    ).toEqual([]);
  });

  it("refuses an unknown tenant and a malformed tenant id", async () => {
    await expect(
      applyPack(good(), { tenantId: "99999999-9999-4999-8999-999999999999" }),
    ).rejects.toThrow(/not found/);
    await expect(
      applyPack(good(), { tenantId: "x'; DROP TABLE tenants;--" }),
    ).rejects.toThrow(/not a tenant id/);
  });

  // Pack config SQL is trusted code and the lint refuses the usual tricks, but the lint is not the
  // control. These packs are handed to applyPack with SQL the lint never saw, to prove the check that
  // runs in the same transaction after the SQL does not depend on it (review of #1298).
  const withSql = (sqlText: string): LoadedPack => ({
    ...good(),
    configSql: [{ path: "config/001_evil.sql", sql: sqlText }],
  });
  const teamNamed = async (name: string) =>
    db
      .select({ id: teams.id })
      .from(teams)
      .where(and(eq(teams.tenantId, T.other), eq(teams.name, name)));

  it.each([
    [
      "the tenant setting",
      `INSERT INTO teams (tenant_id, name, created_by) VALUES ('{TENANT_ID}', 'guard-tenant', 'x');
       SELECT set_config('app.tenant_id', '${T.d}', true);`,
      "guard-tenant",
    ],
    [
      "the role",
      `INSERT INTO teams (tenant_id, name, created_by) VALUES ('{TENANT_ID}', 'guard-role', 'x');
       SELECT set_config('role', 'none', true);`,
      "guard-role",
    ],
  ])(
    "rolls back config SQL that changed %s, even when the lint did not see it",
    async (_what, sqlText, teamName) => {
      await expect(
        applyPack(withSql(sqlText), { tenantId: T.other }),
      ).rejects.toThrow(/changed the tenant setting or the role/);
      expect(await teamNamed(teamName)).toEqual([]);
    },
  );

  it("does not let an unterminated comment hide the check", async () => {
    await expect(
      applyPack(
        withSql(
          `INSERT INTO teams (tenant_id, name, created_by) VALUES ('{TENANT_ID}', 'guard-comment', 'x'); /* never closed`,
        ),
        { tenantId: T.other },
      ),
    ).rejects.toThrow();
    expect(await teamNamed("guard-comment")).toEqual([]);
  });

  it("stops writing records when the tenant stops being a sandbox after the first check", async () => {
    // Pack SQL runs as app_user, which cannot update tenants, so the flip comes from another
    // session while the config SQL is still running; the in-transaction re-check must notice it.
    try {
      const applying = applyPack(withSql("SELECT pg_sleep(1.5);"), {
        tenantId: T.other,
      });
      const outcome = expect(applying).rejects.toThrow(
        /tenant is not a sandbox/,
      );
      await new Promise((resolve) => setTimeout(resolve, 500));
      await db
        .update(tenants)
        .set({ isSandbox: false, loginKey: null })
        .where(eq(tenants.id, T.other));
      await outcome;
      expect(
        await db
          .select({ id: entityInstances.id })
          .from(entityInstances)
          .where(eq(entityInstances.tenantId, T.other)),
      ).toEqual([]);
    } finally {
      await db
        .update(tenants)
        .set({ isSandbox: true, loginKey: "b0000000000000b2" })
        .where(eq(tenants.id, T.other));
    }
  });

  it("refuses to run config SQL against a tenant that is not a sandbox", async () => {
    await expect(
      executeRawInTenantContext(T.real, sandboxGuardSql(T.real)),
    ).rejects.toThrow(/tenant is not a sandbox/);
    await executeRawInTenantContext(T.other, sandboxGuardSql(T.other));
  });

  it("refuses a tenant missing a module the pack requires", async () => {
    const pack = await writePack("needs-module", PLAN, {
      ...MANIFEST,
      id: "needs-module",
      requiresModules: ["helpdesk"],
    });
    await expect(applyPack(pack, { tenantId: T.other })).rejects.toThrow(
      /required modules not installed: helpdesk/,
    );
  });

  it("reports every plan problem together and writes no record or team when any is found", async () => {
    const bad = await writePack("bad-path", {
      ...PLAN,
      entities: [
        { key: "area", type: "Area", title: "A" },
        {
          key: "r1",
          type: "Request",
          title: "R1",
          paths: [{ states: ["done"] }],
        },
        { key: "r2", type: "Request", title: "R2", fields: { nope: "x" } },
        { key: "r3", type: "Ghost", title: "R3" },
      ],
    });
    const err = await applyPack(bad, { tenantId: T.other }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(PackApplyError);
    const problems = (err as PackApplyError).problems.join("\n");
    expect(problems).toContain("no transition open -> done");
    expect(problems).toContain('has no field "nope"');
    expect(problems).toContain('entity type "Ghost" does not exist');
    expect(
      await db
        .select({ id: entityInstances.id })
        .from(entityInstances)
        .where(eq(entityInstances.tenantId, T.other)),
    ).toEqual([]);
    expect(
      await db
        .select({ id: teams.id })
        .from(teams)
        .where(eq(teams.tenantId, T.other)),
    ).toEqual([]);
  });

  it("refuses when the tenant has fewer accounts than the pack has personas", async () => {
    await expect(applyPack(good(), { tenantId: T.few })).rejects.toThrow(
      /not enough accounts/,
    );
  });

  it("honours an explicit persona binding and rejects an account that is not in the tenant", async () => {
    await expect(
      applyPack(good(), {
        tenantId: T.other,
        personaUsers: { boss: "not-a-member" },
      }),
    ).rejects.toThrow(/not a member of this tenant/);
    const result = await applyPack(good(), {
      tenantId: T.other,
      personaUsers: { boss: "u-dp-tb-3" },
    });
    expect(result.personas.find((p) => p.personaId === "boss")?.userId).toBe(
      "u-dp-tb-3",
    );
    const rest = result.personas
      .filter((p) => p.personaId !== "boss")
      .map((p) => p.userId);
    expect(rest).not.toContain("u-dp-tb-3");
  });

  it("does not let tenant A's pack records be read through tenant B's row-level security context", async () => {
    const aIds = new Set((await instancesOf(T.a, "Request")).map((r) => r.id));
    expect(aIds.size).toBeGreaterThan(0);
    // No tenant filter on purpose: only the RLS policy keeps A's rows out of B's context.
    const seenFromOther = await withTenantContext(T.other, (tx) =>
      tx.select({ id: entityInstances.id }).from(entityInstances),
    );
    expect(seenFromOther.length).toBeGreaterThan(0);
    expect(seenFromOther.some((r) => aIds.has(r.id))).toBe(false);
  });
});

const VERIFY = {
  scenario: {
    name: "raise and resolve",
    type: "Request",
    raise: {
      title: "Verify me",
      fields: {},
      refs: { area: { type: "Area", title: "Area 1" } },
      severity: "high",
    },
    steps: [
      { as: "staff", transition: ["open", "in_progress"], expect: "ok" },
      { as: "staff", transition: ["in_progress", "done"], expect: "ok" },
      { as: "staff", transition: ["done", "verified"], expect: "forbidden" },
      { as: "lead", transition: ["done", "verified"], expect: "ok" },
    ],
  },
};

describe("verifyPack", () => {
  // T.d already holds the "good" pack's records (applied in the determinism case above).
  async function counts(tenantId: string) {
    const [i] = await db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM entity_instances WHERE tenant_id = ${tenantId}`,
    );
    const [e] = await db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM workflow_events WHERE tenant_id = ${tenantId}`,
    );
    const [o] = await db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM outbox_events WHERE tenant_id = ${tenantId}`,
    );
    return { instances: i?.n, events: e?.n, outbox: o?.n };
  }

  it("passes on a freshly applied pack, including each role's allowed and refused steps", async () => {
    const pack = await writePack("good-verify", PLAN, MANIFEST, VERIFY);
    const checks = await verifyPack(pack, { tenantId: T.d });
    expect(checks.filter((c) => !c.ok)).toEqual([]);
    expect(checks.some((c) => c.name.includes("refused"))).toBe(true);
    expect(checks.some((c) => c.name.includes("allowed"))).toBe(true);
  });

  it("leaves the tenant exactly as it found it: no record, event or outbox row survives the scenario", async () => {
    const pack = packs.get("good-verify") as LoadedPack;
    const before = await counts(T.d);
    await verifyPack(pack, { tenantId: T.d });
    expect(await counts(T.d)).toEqual(before);
  });

  it("fails, naming the check, when a schedule rule is paused", async () => {
    const pack = packs.get("good-verify") as LoadedPack;
    await db
      .update(scheduleRules)
      .set({ status: "paused" })
      .where(eq(scheduleRules.tenantId, T.d));
    try {
      const failed = (await verifyPack(pack, { tenantId: T.d })).filter(
        (c) => !c.ok,
      );
      expect(failed.map((c) => c.name)).toEqual([
        'schedule rule "Morning round" is active with a next fire',
      ]);
      expect(failed[0]?.got).toContain("paused");
    } finally {
      await db
        .update(scheduleRules)
        .set({ status: "active" })
        .where(eq(scheduleRules.tenantId, T.d));
    }
  });

  it("fails at the first step where a role may do what it should not, without knock-on failures", async () => {
    const pack = packs.get("good-verify") as LoadedPack;
    await db.execute(
      sql`UPDATE workflow_transitions SET allowed_roles = ARRAY[]::text[] WHERE tenant_id = ${T.d} AND from_state = 'done' AND to_state = 'verified'`,
    );
    try {
      const failed = (await verifyPack(pack, { tenantId: T.d })).filter(
        (c) => !c.ok,
      );
      expect(failed.map((c) => c.name)).toEqual([
        "raise and resolve: step 3: staff done → verified is refused",
      ]);
      expect(failed[0]?.got).toBe("ok");
    } finally {
      await db.execute(
        sql`UPDATE workflow_transitions SET allowed_roles = ARRAY['agent','admin'] WHERE tenant_id = ${T.d} AND from_state = 'done' AND to_state = 'verified'`,
      );
    }
  });

  it("fails when a team-routed schedule rule has no on-call routing automation to pick the person", async () => {
    const pack = packs.get("good-verify") as LoadedPack;
    await db.execute(
      sql`UPDATE automation_rules SET is_enabled = false WHERE tenant_id = ${T.d} AND name = 'Route to on-call'`,
    );
    try {
      const failed = (await verifyPack(pack, { tenantId: T.d })).filter(
        (c) => !c.ok,
      );
      expect(failed.map((c) => c.name)).toEqual([
        "team-routed schedule rules have an enabled on-call routing automation",
      ]);
    } finally {
      await db.execute(
        sql`UPDATE automation_rules SET is_enabled = true WHERE tenant_id = ${T.d} AND name = 'Route to on-call'`,
      );
    }
  });

  it("refuses to verify a tenant that is not a sandbox", async () => {
    const pack = packs.get("good-verify") as LoadedPack;
    await expect(verifyPack(pack, { tenantId: T.real })).rejects.toThrow(
      /not a sandbox/,
    );
  });
});
