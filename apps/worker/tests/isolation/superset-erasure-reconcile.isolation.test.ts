/**
 * #1217 (part 2 of #1212) -- the reconcile sweep reads `superset_erasure_requests`, run against real
 * Postgres under withTenantContext. The unit tests mock the helpers, so the table's semantics (no
 * look-back window, the breach record, the confirmed-off close, RLS) were never exercised together.
 *
 * It used to read admin_audit_log, which the 90-day access-log retention sweep trims; these tests
 * would have flaked against that sweep, and the table is not touched by it.
 */

import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  db,
  tenants,
  adminAuditLog,
  supersetErasureRequests,
} from "@platform/db";

vi.mock("bullmq", () => ({
  Worker: vi.fn().mockImplementation(function () {
    return { on: vi.fn(), close: vi.fn().mockResolvedValue(undefined) };
  }),
  Queue: vi.fn().mockImplementation(function () {
    return {
      add: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));

const { enqueue, getJob } = vi.hoisted(() => ({
  enqueue: vi.fn(),
  getJob: vi.fn(),
}));
vi.mock("../../src/queues.js", () => ({
  connection: {},
  supersetErasureQueue: { getJob },
}));
vi.mock("../../src/superset-erasure.js", () => ({
  enqueueSupersetErasure: enqueue,
  supersetErasureJobId: vi.fn().mockReturnValue("job"),
}));

const { reconcileTenantSupersetErasure } =
  await import("../../src/superset-erasure-reconcile.js");
const { listSweepTenants } = await import("../../src/tenant-sweep.js");

const TENANT_A = "ffffffff-c000-4000-a000-0000000011a1";
const TENANT_B = "ffffffff-c000-4000-a000-0000000011b1";
const TENANTS = [TENANT_A, TENANT_B];
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = new Date();
const ago = (ms: number): Date => new Date(NOW.getTime() - ms);

const LABELS = new Map<string, string>();

/** A readable label becomes a stable uuid (subject_hash is a uuid column), and maps back for assertions. */
function rid(label: string): string {
  const h = createHash("md5").update(label).digest("hex");
  const id = `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
  LABELS.set(id, label);
  return id;
}

type Request = typeof supersetErasureRequests.$inferInsert;

function userRequest(
  tenantId: string,
  who: string,
  requestedAt: Date,
  extra: Partial<Request> = {},
): Request {
  return {
    tenantId,
    kind: "user",
    subject: `zitadel-${who}`,
    subjectHash: rid(who),
    requestedAt,
    ...extra,
  };
}

function tenantRequest(
  tenantId: string,
  requestedAt: Date,
  extra: Partial<Request> = {},
): Request {
  return { tenantId, kind: "tenant", requestedAt, ...extra };
}

const failed = (failedAt: Date): Partial<Request> => ({
  state: "failed",
  failedAt,
});

async function reset(): Promise<void> {
  await db
    .delete(supersetErasureRequests)
    .where(inArray(supersetErasureRequests.tenantId, TENANTS));
  await db
    .delete(adminAuditLog)
    .where(inArray(adminAuditLog.tenantId, TENANTS));
}

async function seed(...rows: Request[]): Promise<void> {
  await db.insert(supersetErasureRequests).values(rows);
}

const states = async (tenantId: string) =>
  (
    await db
      .select({
        who: supersetErasureRequests.subjectHash,
        kind: supersetErasureRequests.kind,
        state: supersetErasureRequests.state,
        subject: supersetErasureRequests.subject,
        breachedAt: supersetErasureRequests.breachedAt,
      })
      .from(supersetErasureRequests)
      .where(eq(supersetErasureRequests.tenantId, tenantId))
      .orderBy(supersetErasureRequests.requestedAt)
  ).map((r) => ({
    ...r,
    who: r.who ? (LABELS.get(r.who) ?? r.who) : null,
  }));

const breachRows = (tenantId: string) =>
  db
    .select()
    .from(adminAuditLog)
    .where(
      and(
        eq(adminAuditLog.tenantId, tenantId),
        eq(adminAuditLog.action, "superset_erasure.breached"),
      ),
    );

const hashes = (entries: { subjectHash: string }[]): string[] =>
  entries.map((e) => LABELS.get(e.subjectHash) ?? e.subjectHash);

beforeAll(async () => {
  await db
    .insert(tenants)
    .values([
      { id: TENANT_A, name: "reconcile A", slug: `reconcile-a-${Date.now()}` },
      { id: TENANT_B, name: "reconcile B", slug: `reconcile-b-${Date.now()}` },
    ])
    .onConflictDoNothing();
});

afterAll(async () => {
  await reset();
  await db.delete(tenants).where(inArray(tenants.id, TENANTS));
});

beforeEach(async () => {
  await reset();
  enqueue.mockReset().mockResolvedValue(true);
  getJob.mockReset().mockResolvedValue(undefined);
});

describe("how long an open erasure stays visible (#1217)", () => {
  it("lists a request at any age, oldest first, with its original requested_at and keeps retrying it", async () => {
    await seed(
      userRequest(TENANT_A, "d29", ago(29 * DAY)),
      userRequest(TENANT_A, "d91", ago(91 * DAY)),
      userRequest(TENANT_A, "d200", ago(200 * DAY)),
    );

    const result = await reconcileTenantSupersetErasure(TENANT_A, NOW);

    expect(hashes(result.entries)).toEqual(["d200", "d91", "d29"]);
    expect(result.entries[0]?.createdAt).toBe(ago(200 * DAY).getTime());
    expect(result.olderThan1h).toBe(3);
    expect(result.reconciled).toBe(3);
    expect(enqueue).toHaveBeenCalledWith(
      { kind: "user", tenantId: TENANT_A, subject: "zitadel-d200" },
      {},
    );
  });

  it("does not list a request younger than an hour, which is still in flight", async () => {
    await seed(
      userRequest(TENANT_A, "fresh", ago(30 * 60 * 1000)),
      userRequest(TENANT_A, "old", ago(2 * HOUR)),
    );
    const result = await reconcileTenantSupersetErasure(TENANT_A, NOW);
    expect(hashes(result.entries)).toEqual(["old"]);
    expect(enqueue).toHaveBeenCalledTimes(2);
  });

  it("lists a tenant request under the tenant id and re-queues it", async () => {
    await seed(tenantRequest(TENANT_A, ago(3 * DAY)));
    const result = await reconcileTenantSupersetErasure(TENANT_A, NOW);
    expect(result.entries.map((e) => e.subjectHash)).toEqual([TENANT_A]);
    expect(enqueue).toHaveBeenCalledWith(
      { kind: "tenant", tenantId: TENANT_A },
      {},
    );
  });

  it("does not list a completed request, which holds no identifier", async () => {
    await seed(
      userRequest(TENANT_A, "paid", ago(10 * DAY), {
        state: "completed",
        completedAt: ago(DAY),
        subject: null,
        subjectHash: null,
      }),
    );
    const result = await reconcileTenantSupersetErasure(TENANT_A, NOW);
    expect(result.entries).toEqual([]);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("re-queues nothing when asked not to, and still lists what is owed", async () => {
    await seed(userRequest(TENANT_A, "held", ago(3 * DAY)));
    const result = await reconcileTenantSupersetErasure(TENANT_A, NOW, {
      requeue: false,
    });
    expect(enqueue).not.toHaveBeenCalled();
    expect(hashes(result.entries)).toEqual(["held"]);
    expect((await states(TENANT_A))[0]?.state).toBe("open");
  });
});

describe("failed requests (#1217)", () => {
  it("keeps a failed request in the entries but never re-enqueues it", async () => {
    await seed(userRequest(TENANT_A, "gone", ago(10 * DAY), failed(ago(DAY))));
    const result = await reconcileTenantSupersetErasure(TENANT_A, NOW);
    expect(hashes(result.entries)).toEqual(["gone"]);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("still re-enqueues a newer open request when older failed ones fill a batch", async () => {
    await seed(
      userRequest(TENANT_A, "f1", ago(20 * DAY), failed(ago(DAY))),
      userRequest(TENANT_A, "f2", ago(19 * DAY), failed(ago(DAY))),
      userRequest(TENANT_A, "newer", ago(2 * HOUR)),
    );
    const result = await reconcileTenantSupersetErasure(TENANT_A, NOW, {
      batchLimit: 2,
    });
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith(
      { kind: "user", tenantId: TENANT_A, subject: "zitadel-newer" },
      {},
    );
    expect(hashes(result.entries)).toEqual(["f1", "f2", "newer"]);
  });
});

describe("a missed 30-day target is recorded once and stays visible (#1217)", () => {
  it("writes no record at 29 days, one at 31 naming its request, and does not write it again", async () => {
    await seed(
      userRequest(TENANT_A, "young", ago(29 * DAY)),
      userRequest(TENANT_A, "late", ago(31 * DAY)),
    );

    await reconcileTenantSupersetErasure(TENANT_A, NOW);
    await reconcileTenantSupersetErasure(TENANT_A, NOW);

    const marks = await breachRows(TENANT_A);
    expect(marks).toHaveLength(1);
    expect(marks[0]).toMatchObject({
      resourceType: "user",
      resourceId: rid("late"),
      actorType: "system",
    });
    expect(marks[0]?.metadata).toMatchObject({
      kind: "user",
      targetDays: 30,
      ageDays: 31,
      terminalFailed: false,
    });
    const rows = await states(TENANT_A);
    expect(rows.find((r) => r.who === "late")?.breachedAt).not.toBeNull();
    expect(rows.find((r) => r.who === "young")?.breachedAt).toBeNull();
  });

  it("marks a failed request and a tenant request too", async () => {
    await seed(
      userRequest(TENANT_A, "f", ago(40 * DAY), failed(ago(5 * DAY))),
      tenantRequest(TENANT_A, ago(35 * DAY)),
    );
    await reconcileTenantSupersetErasure(TENANT_A, NOW);
    const marks = await breachRows(TENANT_A);
    expect(marks.map((m) => m.resourceType).sort()).toEqual(["tenant", "user"]);
    expect(marks.find((m) => m.resourceType === "tenant")?.resourceId).toBe(
      TENANT_A,
    );
    expect(
      marks.find((m) => m.resourceType === "user")?.metadata,
    ).toMatchObject({ terminalFailed: true });
  });

  it("keeps a request past day 90 listed and retried: the retention sweep cannot take it away", async () => {
    await seed(
      userRequest(TENANT_A, "d120", ago(120 * DAY)),
      userRequest(TENANT_A, "d400", ago(400 * DAY), failed(ago(300 * DAY))),
    );
    const result = await reconcileTenantSupersetErasure(TENANT_A, NOW);
    expect(hashes(result.entries)).toEqual(["d400", "d120"]);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(await breachRows(TENANT_A)).toHaveLength(2);
  });
});

describe("the confirmed-off close (#1217)", () => {
  // The check ran an hour ago; the close allows a 5-minute skew margin before it.
  const CHECK = { checkedAt: ago(HOUR), outcome: "ok" };
  const unverified: Partial<Request> = { openedUnverified: true };

  const notOwedRows = (tenantId: string) =>
    db
      .select()
      .from(adminAuditLog)
      .where(
        and(
          eq(adminAuditLog.tenantId, tenantId),
          eq(adminAuditLog.action, "superset_erasure.not_owed"),
        ),
      );

  it("closes an open request that was opened while unverified, clears its id, and leaves an audit row naming the hash", async () => {
    await seed(
      userRequest(TENANT_A, "unverified", ago(5 * DAY), unverified),
      tenantRequest(TENANT_A, ago(3 * DAY), unverified),
    );

    const result = await reconcileTenantSupersetErasure(TENANT_A, NOW, {
      requeue: false,
      confirmedOff: CHECK,
    });

    const rows = await states(TENANT_A);
    expect(rows.map((r) => r.state)).toEqual(["completed", "completed"]);
    expect(rows.every((r) => r.subject === null && r.who === null)).toBe(true);
    expect(result.entries).toEqual([]);

    const [closed] = await db
      .select({ summary: supersetErasureRequests.summary })
      .from(supersetErasureRequests)
      .where(eq(supersetErasureRequests.tenantId, TENANT_A))
      .limit(1);
    expect(closed?.summary).toEqual({
      closedBy: "sweep",
      reason: "stage2_confirmed_off",
      checkedAt: CHECK.checkedAt.toISOString(),
      outcome: "ok",
    });

    const audit = await notOwedRows(TENANT_A);
    expect(audit).toHaveLength(2);
    expect(audit.find((a) => a.resourceType === "user")).toMatchObject({
      resourceId: rid("unverified"),
      actorType: "system",
    });
    expect(audit.find((a) => a.resourceType === "tenant")?.resourceId).toBe(
      TENANT_A,
    );
    // The audit trail names the hash, never the user id the request held.
    expect(JSON.stringify(audit)).not.toContain("zitadel-unverified");
  });

  it("closes at most one batch per sweep, oldest first, and leaves the rest for the next sweep", async () => {
    await seed(
      userRequest(TENANT_A, "newest", ago(2 * DAY), unverified),
      userRequest(TENANT_A, "oldest", ago(4 * DAY), unverified),
      userRequest(TENANT_A, "middle", ago(3 * DAY), unverified),
    );

    await reconcileTenantSupersetErasure(TENANT_A, NOW, {
      requeue: false,
      confirmedOff: CHECK,
      batchLimit: 2,
    });
    const afterFirst = await states(TENANT_A);
    expect(afterFirst.filter((r) => r.state === "completed")).toHaveLength(2);
    expect(await notOwedRows(TENANT_A)).toHaveLength(2);
    // The one left is the newest, and it still holds its id.
    const [left] = afterFirst.filter((r) => r.state === "open");
    expect(left?.subject).toBe("zitadel-newest");

    await reconcileTenantSupersetErasure(TENANT_A, NOW, {
      requeue: false,
      confirmedOff: CHECK,
      batchLimit: 2,
    });
    expect((await states(TENANT_A)).map((r) => r.state)).toEqual([
      "completed",
      "completed",
      "completed",
    ]);
    expect(await notOwedRows(TENANT_A)).toHaveLength(3);
  });

  it("never closes a request opened in mode full, a failed one, or one made by the backfill", async () => {
    await seed(
      userRequest(TENANT_A, "full", ago(5 * DAY)),
      userRequest(TENANT_A, "failed", ago(9 * DAY), {
        ...unverified,
        ...failed(ago(2 * DAY)),
      }),
      userRequest(TENANT_A, "backfilled", ago(8 * DAY)),
    );

    const result = await reconcileTenantSupersetErasure(TENANT_A, NOW, {
      requeue: false,
      confirmedOff: CHECK,
    });

    const rows = await states(TENANT_A);
    expect(rows.map((r) => r.state).sort()).toEqual(["failed", "open", "open"]);
    expect(rows.every((r) => r.subject !== null)).toBe(true);
    expect(hashes(result.entries).sort()).toEqual([
      "backfilled",
      "failed",
      "full",
    ]);
    expect(await notOwedRows(TENANT_A)).toEqual([]);
  });

  it("leaves a request made after the check, or inside the skew margin before it", async () => {
    await seed(
      userRequest(TENANT_A, "after", ago(10 * 60 * 1000), unverified),
      userRequest(TENANT_A, "margin", ago(HOUR + 2 * 60 * 1000), unverified),
      userRequest(TENANT_A, "before", ago(HOUR + 10 * 60 * 1000), unverified),
    );
    await reconcileTenantSupersetErasure(TENANT_A, NOW, {
      requeue: false,
      confirmedOff: CHECK,
    });
    const rows = await states(TENANT_A);
    expect(rows.filter((r) => r.state === "completed")).toHaveLength(1);
    expect(
      rows
        .filter((r) => r.state === "open")
        .map((r) => r.who)
        .sort(),
    ).toEqual(["after", "margin"]);
  });

  it("a sweep in mode full clears the flag, so a later confirmed-off sweep cannot close what is being retried", async () => {
    await seed(userRequest(TENANT_A, "retried", ago(5 * DAY), unverified));

    await reconcileTenantSupersetErasure(TENANT_A, NOW);
    expect(enqueue).toHaveBeenCalledTimes(1);

    await reconcileTenantSupersetErasure(TENANT_A, NOW, {
      requeue: false,
      confirmedOff: CHECK,
    });
    expect((await states(TENANT_A))[0]).toMatchObject({
      state: "open",
      subject: "zitadel-retried",
    });
    expect(await notOwedRows(TENANT_A)).toEqual([]);
  });

  it("leaves a request that was asked for again in mode full after it was opened unverified", async () => {
    // The helper ANDs the flag: one full-mode ask makes it a real debt for good.
    await seed(userRequest(TENANT_A, "reasked", ago(5 * DAY), unverified));
    await db
      .update(supersetErasureRequests)
      .set({ openedUnverified: false, renewedAt: ago(2 * DAY) })
      .where(eq(supersetErasureRequests.tenantId, TENANT_A));
    await reconcileTenantSupersetErasure(TENANT_A, NOW, {
      requeue: false,
      confirmedOff: CHECK,
    });
    expect((await states(TENANT_A))[0]?.state).toBe("open");
  });

  it("does not close another tenant's requests", async () => {
    await seed(
      userRequest(TENANT_A, "a", ago(3 * DAY), unverified),
      userRequest(TENANT_B, "b", ago(3 * DAY), unverified),
    );
    await reconcileTenantSupersetErasure(TENANT_A, NOW, {
      requeue: false,
      confirmedOff: CHECK,
    });
    expect((await states(TENANT_A))[0]?.state).toBe("completed");
    expect((await states(TENANT_B))[0]).toMatchObject({
      state: "open",
      subject: "zitadel-b",
    });
    expect(await notOwedRows(TENANT_B)).toEqual([]);
  });

  it("closes nothing without a confirmation", async () => {
    await seed(userRequest(TENANT_A, "x", ago(3 * DAY), unverified));
    await reconcileTenantSupersetErasure(TENANT_A, NOW, { requeue: false });
    expect((await states(TENANT_A))[0]?.state).toBe("open");
  });
});

describe("the operator's abandon statement (#1217)", () => {
  const RUNBOOK = readFileSync(
    fileURLToPath(
      new URL("../../../../docs/runbooks/superset-erasure.md", import.meta.url),
    ),
    "utf8",
  );
  const statement = (): string => {
    const block = RUNBOOK.match(
      /```sql\n(UPDATE superset_erasure_requests[\s\S]*?)```/,
    );
    if (!block?.[1])
      throw new Error("abandon statement not found in the runbook");
    return block[1];
  };

  it("is in the runbook, and closes one request, clears the id and records who and why", async () => {
    await seed(
      userRequest(TENANT_A, "keep", ago(3 * DAY)),
      userRequest(TENANT_A, "abandon", ago(3 * DAY), failed(ago(DAY))),
    );
    const [target] = await db
      .select({ id: supersetErasureRequests.id })
      .from(supersetErasureRequests)
      .where(eq(supersetErasureRequests.subjectHash, rid("abandon")));
    const sqlText = statement()
      .replace("<request id>", target?.id ?? "")
      .replace("<why>", "Superset retired on purpose");

    await db.execute(sql.raw(sqlText));

    const rows = await states(TENANT_A);
    expect(rows.find((r) => r.who === "keep")?.state).toBe("open");
    const abandoned = await db
      .select()
      .from(supersetErasureRequests)
      .where(eq(supersetErasureRequests.id, target?.id ?? ""));
    expect(abandoned[0]).toMatchObject({
      state: "completed",
      subject: null,
      subjectHash: null,
    });
    expect(abandoned[0]?.summary).toMatchObject({
      closedBy: "operator",
      reason: "Superset retired on purpose",
    });
    // Running it again changes nothing (the id is gone and the state guard stops it).
    await db.execute(sql.raw(sqlText));
    expect(
      (await states(TENANT_A)).filter((r) => r.state === "open"),
    ).toHaveLength(1);
  });
});

describe("a tenant in its deletion grace period (#1195 G-N3)", () => {
  it("is listed for the reconcile sweep, and left out of the default sweep list", async () => {
    await db
      .update(tenants)
      .set({ status: "deleted" })
      .where(inArray(tenants.id, [TENANT_B]));
    try {
      const ids = (list: { id: string }[]): string[] => list.map((t) => t.id);
      expect(ids(await listSweepTenants())).not.toContain(TENANT_B);
      expect(ids(await listSweepTenants({ includeDeleted: true }))).toContain(
        TENANT_B,
      );
      expect(ids(await listSweepTenants({ includeDeleted: true }))).toContain(
        TENANT_A,
      );
    } finally {
      await db
        .update(tenants)
        .set({ status: "active" })
        .where(inArray(tenants.id, [TENANT_B]));
    }
  });

  it("still sees the open user erasures of a deleted tenant", async () => {
    await seed(userRequest(TENANT_B, "grace", ago(5 * DAY)));
    await db
      .update(tenants)
      .set({ status: "deleted" })
      .where(inArray(tenants.id, [TENANT_B]));
    try {
      const result = await reconcileTenantSupersetErasure(TENANT_B, NOW);
      expect(hashes(result.entries)).toEqual(["grace"]);
      expect(enqueue).toHaveBeenCalledTimes(1);
    } finally {
      await db
        .update(tenants)
        .set({ status: "active" })
        .where(inArray(tenants.id, [TENANT_B]));
    }
  });
});

describe("tenant isolation of the sweep (ADR-001)", () => {
  it("never reads another tenant's requests, nor lets one tenant's completed requests close another's", async () => {
    await seed(
      userRequest(TENANT_A, "a-open", ago(3 * DAY), { openedUnverified: true }),
      userRequest(TENANT_B, "b-open", ago(3 * DAY), { openedUnverified: true }),
      tenantRequest(TENANT_B, ago(3 * DAY), { openedUnverified: true }),
    );

    const a = await reconcileTenantSupersetErasure(TENANT_A, NOW);
    const b = await reconcileTenantSupersetErasure(TENANT_B, NOW, {
      requeue: false,
      confirmedOff: { checkedAt: ago(HOUR), outcome: "ok" },
    });

    expect(hashes(a.entries)).toEqual(["a-open"]);
    expect(a.entries.every((e) => e.tenantId === TENANT_A)).toBe(true);
    expect(b.entries).toEqual([]);
    expect((await states(TENANT_A))[0]?.state).toBe("open");
  });
});
