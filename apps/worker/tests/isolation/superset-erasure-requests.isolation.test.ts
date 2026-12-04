/**
 * #1212 -- superset_erasure_requests against real Postgres: the table's constraints and RLS, the
 * helpers that open, fail and close a request, and the backfill migration (0171).
 *
 * Rows are written under withTenantContext (role app_user), as the API and the worker write them.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";
import { inArray, sql } from "drizzle-orm";
import {
  db,
  tenants,
  adminAuditLog,
  supersetErasureRequests,
  withTenantContext,
  openSupersetErasureRequest,
  failSupersetErasureRequest,
  closeSupersetErasureRequests,
  closeUnverifiedSupersetErasureRequests,
  clearSupersetErasureUnverifiedFlag,
  isCheckViolation,
  isUniqueViolation,
} from "@platform/db";

const TENANT_A = "ffffffff-c000-4000-a000-0000000012a1";
const TENANT_B = "ffffffff-c000-4000-a000-0000000012b1";
const TENANTS = [TENANT_A, TENANT_B];
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.now();
const ago = (ms: number): Date => new Date(NOW - ms);

// A subject and its hash, the way auditResourceId derives a uuid from a Zitadel id.
function person(label: string): { subject: string; subjectHash: string } {
  const h = createHash("md5").update(label).digest("hex");
  return {
    subject: `zitadel-${label}`,
    subjectHash: `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`,
  };
}
const ANA = person("ana");
const BEN = person("ben");
const user = (p: { subject: string; subjectHash: string }) =>
  ({ kind: "user", ...p }) as const;

// Drizzle wraps the driver's error; the SQLSTATE and constraint name are on its cause.
const violates = (constraint: string) => (err: unknown) =>
  isCheckViolation(err, `superset_erasure_requests_${constraint}_check`);
const permissionDenied = (err: unknown): boolean =>
  err instanceof Error &&
  err.cause instanceof Error &&
  "code" in err.cause &&
  err.cause.code === "42501";

const rowsOf = (tenantId: string) =>
  db
    .select()
    .from(supersetErasureRequests)
    .where(sql`${supersetErasureRequests.tenantId} = ${tenantId}`)
    .orderBy(supersetErasureRequests.requestedAt);

async function reset(): Promise<void> {
  await db
    .delete(supersetErasureRequests)
    .where(inArray(supersetErasureRequests.tenantId, TENANTS));
  await db
    .delete(adminAuditLog)
    .where(inArray(adminAuditLog.tenantId, TENANTS));
}

beforeAll(async () => {
  await db
    .insert(tenants)
    .values([
      { id: TENANT_A, name: "erq A", slug: `erq-a-${Date.now()}` },
      { id: TENANT_B, name: "erq B", slug: `erq-b-${Date.now()}` },
    ])
    .onConflictDoNothing();
});

afterAll(async () => {
  await reset();
  await db.delete(tenants).where(inArray(tenants.id, TENANTS));
});

beforeEach(reset);

describe("opening a request", () => {
  it("records a user request with the subject and its hash", async () => {
    await withTenantContext(TENANT_A, (tx) =>
      openSupersetErasureRequest(tx, {
        tenantId: TENANT_A,
        target: user(ANA),
        requestedAt: ago(2 * DAY),
      }),
    );
    const [row] = await rowsOf(TENANT_A);
    expect(row).toMatchObject({
      kind: "user",
      subject: ANA.subject,
      subjectHash: ANA.subjectHash,
      state: "open",
      completedAt: null,
    });
    expect(row?.requestedAt.getTime()).toBe(ago(2 * DAY).getTime());
  });

  it("records a tenant request with no subject", async () => {
    await withTenantContext(TENANT_A, (tx) =>
      openSupersetErasureRequest(tx, {
        tenantId: TENANT_A,
        target: { kind: "tenant" },
        requestedAt: ago(DAY),
      }),
    );
    const [row] = await rowsOf(TENANT_A);
    expect(row).toMatchObject({
      kind: "tenant",
      subject: null,
      subjectHash: null,
    });
  });

  it("keeps the earlier request, and its clock, when the same person is erased again (V2, V6)", async () => {
    const open = (at: Date) =>
      withTenantContext(TENANT_A, (tx) =>
        openSupersetErasureRequest(tx, {
          tenantId: TENANT_A,
          target: user(ANA),
          requestedAt: at,
        }),
      );
    await open(ago(10 * DAY));
    await open(ago(DAY));
    const rows = await rowsOf(TENANT_A);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.requestedAt.getTime()).toBe(ago(10 * DAY).getTime());
  });

  it("stamps renewed_at when asked again, and leaves a request that was asked for again after Superset finished", async () => {
    const open = (at: Date) =>
      withTenantContext(TENANT_A, (tx) =>
        openSupersetErasureRequest(tx, {
          tenantId: TENANT_A,
          target: user(ANA),
          requestedAt: at,
        }),
      );
    await open(ago(10 * DAY));
    expect((await rowsOf(TENANT_A))[0]?.renewedAt).toBeNull();
    await open(ago(HOUR));
    const [row] = await rowsOf(TENANT_A);
    expect(row?.renewedAt).toBeInstanceOf(Date);
    // A job whose Superset call finished two hours ago did not cover the second erasure.
    const closed = await withTenantContext(TENANT_A, (tx) =>
      closeSupersetErasureRequests(tx, {
        tenantId: TENANT_A,
        target: user(ANA),
        erasedAt: ago(2 * HOUR),
        completedAt: new Date(),
        summary: {},
      }),
    );
    expect(closed).toBe(0);
    expect((await rowsOf(TENANT_A))[0]?.state).toBe("open");
    // The next job, which finishes after it, does.
    const later = await withTenantContext(TENANT_A, (tx) =>
      closeSupersetErasureRequests(tx, {
        tenantId: TENANT_A,
        target: user(ANA),
        erasedAt: new Date(Date.now() + HOUR),
        completedAt: new Date(),
        summary: {},
      }),
    );
    expect(later).toBe(1);
  });

  it("keeps one tenant request across a purge retry (V6)", async () => {
    for (const at of [ago(DAY), ago(HOUR)]) {
      await withTenantContext(TENANT_A, (tx) =>
        openSupersetErasureRequest(tx, {
          tenantId: TENANT_A,
          target: { kind: "tenant" },
          requestedAt: at,
        }),
      );
    }
    expect(await rowsOf(TENANT_A)).toHaveLength(1);
  });

  it("reopens a failed request and keeps its original time", async () => {
    await withTenantContext(TENANT_A, async (tx) => {
      await openSupersetErasureRequest(tx, {
        tenantId: TENANT_A,
        target: user(ANA),
        requestedAt: ago(5 * DAY),
      });
      await failSupersetErasureRequest(tx, {
        tenantId: TENANT_A,
        target: user(ANA),
        failedAt: ago(DAY),
      });
      await openSupersetErasureRequest(tx, {
        tenantId: TENANT_A,
        target: user(ANA),
        requestedAt: ago(HOUR),
      });
    });
    const [row] = await rowsOf(TENANT_A);
    expect(row).toMatchObject({ state: "open", failedAt: null });
    expect(row?.requestedAt.getTime()).toBe(ago(5 * DAY).getTime());
  });

  it("is not written when the surrounding transaction rolls back", async () => {
    await expect(
      withTenantContext(TENANT_A, async (tx) => {
        await openSupersetErasureRequest(tx, {
          tenantId: TENANT_A,
          target: user(ANA),
          requestedAt: new Date(),
        });
        throw new Error("erasure failed after the request was written");
      }),
    ).rejects.toThrow("erasure failed");
    expect(await rowsOf(TENANT_A)).toHaveLength(0);
  });

  it("opens a new request for a person whose earlier one completed", async () => {
    await withTenantContext(TENANT_A, async (tx) => {
      await openSupersetErasureRequest(tx, {
        tenantId: TENANT_A,
        target: user(ANA),
        requestedAt: ago(20 * DAY),
      });
      await closeSupersetErasureRequests(tx, {
        tenantId: TENANT_A,
        target: user(ANA),
        erasedAt: ago(19 * DAY),
        completedAt: ago(19 * DAY),
        summary: { deletedRows: 3 },
      });
      await openSupersetErasureRequest(tx, {
        tenantId: TENANT_A,
        target: user(ANA),
        requestedAt: ago(DAY),
      });
    });
    const rows = await rowsOf(TENANT_A);
    expect(rows.map((r) => r.state)).toEqual(["completed", "open"]);
  });
});

describe("opened_unverified (#1217)", () => {
  const open = (flag: boolean, at: Date) =>
    withTenantContext(TENANT_A, (tx) =>
      openSupersetErasureRequest(tx, {
        tenantId: TENANT_A,
        target: user(ANA),
        requestedAt: at,
        openedUnverified: flag,
      }),
    );
  const closeUnverified = (erasedAt: Date) =>
    withTenantContext(TENANT_A, (tx) =>
      closeUnverifiedSupersetErasureRequests(tx, {
        tenantId: TENANT_A,
        erasedAt,
        completedAt: new Date(),
        summary: { closedBy: "sweep" },
      }),
    );

  it("defaults to false and is stored when asked", async () => {
    await withTenantContext(TENANT_A, (tx) =>
      openSupersetErasureRequest(tx, {
        tenantId: TENANT_A,
        target: user(BEN),
        requestedAt: ago(DAY),
      }),
    );
    await open(true, ago(DAY));
    const rows = await rowsOf(TENANT_A);
    expect(rows.find((r) => r.subject === BEN.subject)?.openedUnverified).toBe(
      false,
    );
    expect(rows.find((r) => r.subject === ANA.subject)?.openedUnverified).toBe(
      true,
    );
  });

  it("stays true when asked again unverified, and is cleared for good by one ask in mode full", async () => {
    await open(true, ago(5 * DAY));
    await open(true, ago(4 * DAY));
    expect((await rowsOf(TENANT_A))[0]?.openedUnverified).toBe(true);
    await open(false, ago(3 * DAY));
    expect((await rowsOf(TENANT_A))[0]?.openedUnverified).toBe(false);
    await open(true, ago(2 * DAY));
    expect((await rowsOf(TENANT_A))[0]?.openedUnverified).toBe(false);
  });

  it("a failed request that is asked for again unverified is not closable: a job already ran against Superset", async () => {
    await open(true, ago(5 * DAY));
    await withTenantContext(TENANT_A, (tx) =>
      failSupersetErasureRequest(tx, {
        tenantId: TENANT_A,
        target: user(ANA),
        failedAt: ago(2 * DAY),
      }),
    );
    await open(true, ago(HOUR));
    const [row] = await rowsOf(TENANT_A);
    expect(row).toMatchObject({ state: "open", openedUnverified: false });
    expect(await closeUnverified(ago(10 * 60 * 1000))).toEqual([]);
  });

  it("clears the flag on the tenant's owed requests, and only that tenant's", async () => {
    await open(true, ago(5 * DAY));
    await withTenantContext(TENANT_B, (tx) =>
      openSupersetErasureRequest(tx, {
        tenantId: TENANT_B,
        target: user(BEN),
        requestedAt: ago(DAY),
        openedUnverified: true,
      }),
    );
    expect(
      await withTenantContext(TENANT_A, (tx) =>
        clearSupersetErasureUnverifiedFlag(tx, { tenantId: TENANT_A }),
      ),
    ).toBe(1);
    expect((await rowsOf(TENANT_A))[0]?.openedUnverified).toBe(false);
    expect((await rowsOf(TENANT_B))[0]?.openedUnverified).toBe(true);
    expect(await closeUnverified(ago(HOUR))).toEqual([]);
  });

  it("closes only open, unverified requests made up to the cut-off, and returns the hash read before it was cleared", async () => {
    await open(true, ago(5 * DAY));
    await withTenantContext(TENANT_A, (tx) =>
      openSupersetErasureRequest(tx, {
        tenantId: TENANT_A,
        target: user(BEN),
        requestedAt: ago(5 * DAY),
        openedUnverified: false,
      }),
    );
    const closed = await closeUnverified(ago(HOUR));
    expect(closed).toEqual([
      { id: expect.any(String), kind: "user", subjectHash: ANA.subjectHash },
    ]);
    const rows = await rowsOf(TENANT_A);
    expect(rows.find((r) => r.subject === BEN.subject)?.state).toBe("open");
    const done = rows.find((r) => r.state === "completed");
    expect(done).toMatchObject({ subject: null, subjectHash: null });
    expect(await closeUnverified(ago(HOUR))).toEqual([]);
  });

  it("leaves a failed request, and one asked for again after the cut-off", async () => {
    await open(true, ago(5 * DAY));
    await withTenantContext(TENANT_A, (tx) =>
      failSupersetErasureRequest(tx, {
        tenantId: TENANT_A,
        target: user(ANA),
        failedAt: ago(DAY),
      }),
    );
    expect(await closeUnverified(ago(HOUR))).toEqual([]);
    await withTenantContext(TENANT_A, (tx) =>
      openSupersetErasureRequest(tx, {
        tenantId: TENANT_A,
        target: user(ANA),
        requestedAt: ago(5 * DAY),
        openedUnverified: true,
      }),
    );
    expect(await closeUnverified(ago(2 * DAY))).toEqual([]);
    expect((await rowsOf(TENANT_A))[0]?.state).toBe("open");
  });

  it("is writable by the application role through the upsert, and is not a way to change anything else", async () => {
    await open(true, ago(DAY));
    await open(false, ago(HOUR));
    await expect(
      withTenantContext(TENANT_A, (tx) =>
        tx.execute(
          sql`UPDATE superset_erasure_requests SET tenant_id = tenant_id WHERE tenant_id = ${TENANT_A}`,
        ),
      ),
    ).rejects.toSatisfy(permissionDenied);
  });
});

describe("failing a request", () => {
  const fail = (
    target: Parameters<typeof failSupersetErasureRequest>[1]["target"],
    at: Date,
  ) =>
    withTenantContext(TENANT_A, (tx) =>
      failSupersetErasureRequest(tx, {
        tenantId: TENANT_A,
        target,
        failedAt: at,
      }),
    );

  it("marks an open request failed and keeps the first failed_at", async () => {
    await withTenantContext(TENANT_A, (tx) =>
      openSupersetErasureRequest(tx, {
        tenantId: TENANT_A,
        target: user(ANA),
        requestedAt: ago(3 * DAY),
      }),
    );
    expect(await fail(user(ANA), ago(2 * DAY))).toBe(1);
    expect(await fail(user(ANA), ago(HOUR))).toBe(1);
    const rows = await rowsOf(TENANT_A);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.state).toBe("failed");
    expect(rows[0]?.failedAt?.getTime()).toBe(ago(2 * DAY).getTime());
  });

  it("creates nothing when there is no open request, so a closed person's id does not come back", async () => {
    await withTenantContext(TENANT_A, async (tx) => {
      await openSupersetErasureRequest(tx, {
        tenantId: TENANT_A,
        target: user(ANA),
        requestedAt: ago(5 * DAY),
      });
      await closeSupersetErasureRequests(tx, {
        tenantId: TENANT_A,
        target: user(ANA),
        erasedAt: ago(DAY),
        completedAt: ago(DAY),
        summary: {},
      });
    });
    expect(await fail(user(ANA), new Date())).toBe(0);
    expect(await fail(user(BEN), new Date())).toBe(0);
    const rows = await rowsOf(TENANT_A);
    expect(rows.map((r) => r.state)).toEqual(["completed"]);
    expect(JSON.stringify(rows)).not.toContain(ANA.subject);
  });

  it("marks only the named person, and a tenant request by kind", async () => {
    await withTenantContext(TENANT_A, async (tx) => {
      for (const target of [
        user(ANA),
        user(BEN),
        { kind: "tenant" } as const,
      ]) {
        await openSupersetErasureRequest(tx, {
          tenantId: TENANT_A,
          target,
          requestedAt: ago(DAY),
        });
      }
    });
    await fail(user(ANA), new Date());
    await fail({ kind: "tenant" }, new Date());
    const byKey = Object.fromEntries(
      (await rowsOf(TENANT_A)).map((r) => [r.subject ?? r.kind, r.state]),
    );
    expect(byKey).toEqual({
      [ANA.subject]: "failed",
      [BEN.subject]: "open",
      tenant: "failed",
    });
  });
});

describe("closing requests", () => {
  const openFor = (
    tenantId: string,
    target: Parameters<typeof openSupersetErasureRequest>[1]["target"],
    at: Date,
  ) =>
    withTenantContext(tenantId, (tx) =>
      openSupersetErasureRequest(tx, { tenantId, target, requestedAt: at }),
    );
  const close = (
    tenantId: string,
    target: Parameters<typeof closeSupersetErasureRequests>[1]["target"],
    erasedAt: Date,
  ) =>
    withTenantContext(tenantId, (tx) =>
      closeSupersetErasureRequests(tx, {
        tenantId,
        target,
        erasedAt,
        completedAt: new Date(),
        summary: { kind: "user", deletedRows: 18, calls: 1 },
      }),
    );

  it("closes the person's request, keeps counts, and drops the identifier (V1)", async () => {
    await openFor(TENANT_A, user(ANA), ago(2 * DAY));
    expect(await close(TENANT_A, user(ANA), ago(HOUR))).toBe(1);
    const [row] = await rowsOf(TENANT_A);
    expect(row).toMatchObject({
      state: "completed",
      subject: null,
      subjectHash: null,
      summary: { kind: "user", deletedRows: 18, calls: 1 },
    });
    expect(row?.completedAt).toBeInstanceOf(Date);
    expect(JSON.stringify(row)).not.toContain(ANA.subject);
  });

  it("leaves another person's request open", async () => {
    await openFor(TENANT_A, user(ANA), ago(2 * DAY));
    await openFor(TENANT_A, user(BEN), ago(2 * DAY));
    await close(TENANT_A, user(ANA), ago(HOUR));
    const rows = await rowsOf(TENANT_A);
    expect(rows.map((r) => r.state).sort()).toEqual(["completed", "open"]);
    expect(rows.find((r) => r.state === "open")?.subject).toBe(BEN.subject);
  });

  it("leaves a request made after Superset finished (a re-erasure after re-invite)", async () => {
    await openFor(TENANT_A, user(ANA), ago(HOUR));
    expect(await close(TENANT_A, user(ANA), ago(2 * HOUR))).toBe(0);
    expect((await rowsOf(TENANT_A))[0]?.state).toBe("open");
  });

  it("closes a failed request too", async () => {
    await openFor(TENANT_A, user(ANA), ago(3 * DAY));
    await withTenantContext(TENANT_A, (tx) =>
      failSupersetErasureRequest(tx, {
        tenantId: TENANT_A,
        target: user(ANA),
        failedAt: ago(DAY),
      }),
    );
    expect((await rowsOf(TENANT_A))[0]?.state).toBe("failed");
    expect(await close(TENANT_A, user(ANA), ago(HOUR))).toBe(1);
  });

  it("is idempotent: closing again changes nothing", async () => {
    await openFor(TENANT_A, user(ANA), ago(2 * DAY));
    await close(TENANT_A, user(ANA), ago(HOUR));
    expect(await close(TENANT_A, user(ANA), ago(HOUR))).toBe(0);
  });

  it("closes the tenant request and every user request of that tenant, and nothing of another tenant", async () => {
    await openFor(TENANT_A, { kind: "tenant" }, ago(3 * DAY));
    await openFor(TENANT_A, user(ANA), ago(10 * DAY));
    await openFor(TENANT_A, user(BEN), ago(HOUR));
    await openFor(TENANT_B, user(ANA), ago(10 * DAY));
    expect(await close(TENANT_A, { kind: "tenant" }, ago(2 * HOUR))).toBe(2);
    const a = await rowsOf(TENANT_A);
    expect(a.map((r) => r.state).sort()).toEqual([
      "completed",
      "completed",
      "open",
    ]);
    expect(a.find((r) => r.state === "open")?.subject).toBe(BEN.subject);
    expect((await rowsOf(TENANT_B)).map((r) => r.state)).toEqual(["open"]);
  });
});

describe("the table's own rules", () => {
  const insert = (values: Record<string, unknown>) =>
    db.insert(supersetErasureRequests).values({
      tenantId: TENANT_A,
      kind: "user",
      subject: ANA.subject,
      subjectHash: ANA.subjectHash,
      requestedAt: new Date(),
      ...values,
    } as typeof supersetErasureRequests.$inferInsert);

  it("refuses a completed row that still holds an identifier (V1)", async () => {
    await expect(
      insert({ state: "completed", completedAt: new Date() }),
    ).rejects.toSatisfy(violates("completed_no_identifier"));
  });

  it("refuses to complete a row without clearing the identifier", async () => {
    await insert({});
    await expect(
      db.execute(
        sql`UPDATE superset_erasure_requests SET state = 'completed', completed_at = now() WHERE tenant_id = ${TENANT_A}`,
      ),
    ).rejects.toSatisfy(violates("completed_no_identifier"));
  });

  it("refuses an open user request with no subject", async () => {
    await expect(
      insert({ subject: null, subjectHash: null }),
    ).rejects.toSatisfy(violates("user_has_subject"));
  });

  it("refuses a tenant request that carries a subject", async () => {
    await expect(insert({ kind: "tenant" })).rejects.toSatisfy(
      violates("tenant_no_subject"),
    );
  });

  it("refuses a failed row without failed_at, and a completed_at on an open row", async () => {
    await expect(insert({ state: "failed" })).rejects.toSatisfy(
      violates("failed_at"),
    );
    await expect(insert({ completedAt: new Date() })).rejects.toSatisfy(
      violates("completed_at"),
    );
  });

  it("refuses a second request still owed for the same person (V2)", async () => {
    await insert({});
    await expect(insert({})).rejects.toSatisfy(isUniqueViolation);
  });

  it("refuses a second tenant request, though its subject_hash is NULL", async () => {
    const tenantRow = { kind: "tenant", subject: null, subjectHash: null };
    await insert(tenantRow);
    await expect(insert(tenantRow)).rejects.toSatisfy(isUniqueViolation);
  });

  it("refuses a summary that is not an object", async () => {
    await expect(insert({ summary: [1] })).rejects.toSatisfy(
      violates("summary_object"),
    );
  });
});

describe("who can see and change it (V4, V5)", () => {
  it("shows a tenant only its own requests", async () => {
    await withTenantContext(TENANT_A, (tx) =>
      openSupersetErasureRequest(tx, {
        tenantId: TENANT_A,
        target: user(ANA),
        requestedAt: new Date(),
      }),
    );
    const seenByB = await withTenantContext(TENANT_B, (tx) =>
      tx.select().from(supersetErasureRequests),
    );
    expect(seenByB).toEqual([]);
  });

  it("refuses a write for another tenant", async () => {
    await expect(
      withTenantContext(TENANT_B, (tx) =>
        openSupersetErasureRequest(tx, {
          tenantId: TENANT_A,
          target: user(ANA),
          requestedAt: new Date(),
        }),
      ),
    ).rejects.toThrow();
  });

  it("does not let another tenant close or fail the request", async () => {
    await withTenantContext(TENANT_A, (tx) =>
      openSupersetErasureRequest(tx, {
        tenantId: TENANT_A,
        target: user(ANA),
        requestedAt: ago(DAY),
      }),
    );
    const closed = await withTenantContext(TENANT_B, (tx) =>
      closeSupersetErasureRequests(tx, {
        tenantId: TENANT_A,
        target: user(ANA),
        erasedAt: new Date(),
        completedAt: new Date(),
        summary: {},
      }),
    );
    expect(closed).toBe(0);
    expect((await rowsOf(TENANT_A))[0]?.state).toBe("open");
  });

  it("cannot be deleted by the application role", async () => {
    await withTenantContext(TENANT_A, (tx) =>
      openSupersetErasureRequest(tx, {
        tenantId: TENANT_A,
        target: user(ANA),
        requestedAt: new Date(),
      }),
    );
    await expect(
      withTenantContext(TENANT_A, (tx) => tx.delete(supersetErasureRequests)),
    ).rejects.toSatisfy(permissionDenied);
    expect(await rowsOf(TENANT_A)).toHaveLength(1);
  });

  it("lets the application role update only the columns a request's life changes", async () => {
    await withTenantContext(TENANT_A, (tx) =>
      openSupersetErasureRequest(tx, {
        tenantId: TENANT_A,
        target: user(ANA),
        requestedAt: ago(40 * DAY),
      }),
    );
    for (const column of ["requested_at", "tenant_id", "kind", "created_at"]) {
      const value =
        column === "kind"
          ? sql`'tenant'`
          : column === "tenant_id"
            ? sql`${TENANT_A}::uuid`
            : sql`now()`;
      await expect(
        withTenantContext(TENANT_A, (tx) =>
          tx.execute(
            sql`UPDATE superset_erasure_requests SET ${sql.identifier(column)} = ${value} WHERE tenant_id = ${TENANT_A}`,
          ),
        ),
      ).rejects.toSatisfy(permissionDenied);
    }
    expect((await rowsOf(TENANT_A))[0]?.requestedAt.getTime()).toBe(
      ago(40 * DAY).getTime(),
    );
  });

  it("is out of reach of the audit retention role, so the 90-day sweep never touches it", async () => {
    await withTenantContext(TENANT_A, (tx) =>
      openSupersetErasureRequest(tx, {
        tenantId: TENANT_A,
        target: user(ANA),
        requestedAt: ago(200 * DAY),
      }),
    );
    for (const statement of [
      sql`SELECT count(*) FROM superset_erasure_requests`,
      sql`DELETE FROM superset_erasure_requests`,
    ]) {
      await expect(
        db.transaction(async (tx) => {
          await tx.execute(sql`SET LOCAL ROLE access_log_retention_role`);
          await tx.execute(statement);
        }),
      ).rejects.toSatisfy(permissionDenied);
    }
    expect(await rowsOf(TENANT_A)).toHaveLength(1);
  });
});

describe("the backfill (0171, R5)", () => {
  const BACKFILL_SQL = readFileSync(
    fileURLToPath(
      new URL(
        "../../../../packages/db/migrations/0171_superset_erasure_requests_backfill.sql",
        import.meta.url,
      ),
    ),
    "utf8",
  );
  const backfill = () => db.execute(sql.raw(BACKFILL_SQL));

  type Audit = typeof adminAuditLog.$inferInsert;
  const deleted = (
    who: { subject: string; subjectHash: string },
    at: Date,
    wasMember = true,
  ): Audit => ({
    id: randomUUID(),
    tenantId: TENANT_A,
    actorId: "admin",
    actorType: "user",
    resourceType: "user",
    resourceId: who.subjectHash,
    action: "deleted",
    metadata: { userId: who.subject, wasMember },
    createdAt: at,
  });
  const trail = (
    resourceType: "user" | "tenant",
    resourceId: string,
    action:
      | "superset_erasure.completed"
      | "superset_erasure.failed"
      | "superset_erasure.breached",
    at: Date,
    metadata: Record<string, unknown> = { attempts: 1 },
    tenantId = TENANT_A,
  ): Audit => ({
    tenantId,
    actorId: "system",
    actorType: "system",
    resourceType,
    resourceId,
    action,
    metadata,
    createdAt: at,
  });
  const purged = (at: Date, tenantId = TENANT_A): Audit => ({
    tenantId,
    actorId: "system",
    actorType: "system",
    resourceType: "tenant",
    resourceId: tenantId,
    action: "purge.completed",
    metadata: {},
    createdAt: at,
  });
  // Evidence that this deployment has used Superset.
  const evidence = (): Audit =>
    trail("user", randomUUID(), "superset_erasure.completed", ago(80 * DAY));

  const states = async () =>
    (await rowsOf(TENANT_A)).map((r) => ({
      kind: r.kind,
      who: r.subject,
      state: r.state,
      breached: r.breachedAt !== null,
    }));

  it("opens a request for an erasure nobody finished, with the time the platform erased them", async () => {
    const at = ago(40 * DAY);
    await db
      .insert(adminAuditLog)
      .values([
        evidence(),
        deleted(ANA, at),
        deleted(BEN, ago(2 * DAY), false),
      ]);
    await backfill();
    const rows = await rowsOf(TENANT_A);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "user",
      subject: ANA.subject,
      subjectHash: ANA.subjectHash,
      state: "open",
    });
    expect(rows[0]?.requestedAt.getTime()).toBe(at.getTime());
  });

  it("skips an erasure Superset completed, and a user a later tenant erasure covered", async () => {
    await db
      .insert(adminAuditLog)
      .values([
        deleted(ANA, ago(10 * DAY)),
        trail(
          "user",
          ANA.subjectHash,
          "superset_erasure.completed",
          ago(9 * DAY),
        ),
        deleted(BEN, ago(10 * DAY)),
        trail("tenant", TENANT_A, "superset_erasure.completed", ago(5 * DAY)),
      ]);
    await backfill();
    expect(await rowsOf(TENANT_A)).toHaveLength(0);
  });

  it("opens a tenant request for a purge nobody finished", async () => {
    await db.insert(adminAuditLog).values([evidence(), purged(ago(12 * DAY))]);
    await backfill();
    expect(await states()).toEqual([
      { kind: "tenant", who: null, state: "open", breached: false },
    ]);
  });

  it("uses the earliest unfinished episode for a person erased twice", async () => {
    await db
      .insert(adminAuditLog)
      .values([
        evidence(),
        deleted(ANA, ago(50 * DAY)),
        deleted(ANA, ago(5 * DAY)),
      ]);
    await backfill();
    const rows = await rowsOf(TENANT_A);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.requestedAt.getTime()).toBe(ago(50 * DAY).getTime());
  });

  it("marks a terminally failed erasure failed, but not one that was only unverified", async () => {
    await db
      .insert(adminAuditLog)
      .values([
        deleted(ANA, ago(20 * DAY)),
        trail("user", ANA.subjectHash, "superset_erasure.failed", ago(2 * DAY)),
        deleted(BEN, ago(20 * DAY)),
        trail(
          "user",
          BEN.subjectHash,
          "superset_erasure.failed",
          ago(2 * DAY),
          { status: "unverified", userId: BEN.subject },
        ),
      ]);
    await backfill();
    const byWho = Object.fromEntries(
      (await rowsOf(TENANT_A)).map((r) => [r.subject, r.state]),
    );
    expect(byWho).toEqual({ [ANA.subject]: "failed", [BEN.subject]: "open" });
  });

  it("carries a breach marker over as breached_at", async () => {
    const source = deleted(ANA, ago(40 * DAY));
    await db
      .insert(adminAuditLog)
      .values([
        source,
        trail(
          "user",
          ANA.subjectHash,
          "superset_erasure.breached",
          ago(10 * DAY),
          { sourceAuditId: source.id },
        ),
      ]);
    await backfill();
    const [row] = await rowsOf(TENANT_A);
    expect(row?.breachedAt?.getTime()).toBe(ago(10 * DAY).getTime());
  });

  it("is idempotent, and leaves a request that already exists alone", async () => {
    await db
      .insert(adminAuditLog)
      .values([evidence(), deleted(ANA, ago(8 * DAY))]);
    await backfill();
    await withTenantContext(TENANT_A, (tx) =>
      failSupersetErasureRequest(tx, {
        tenantId: TENANT_A,
        target: user(ANA),
        failedAt: ago(HOUR),
      }),
    );
    await backfill();
    const rows = await rowsOf(TENANT_A);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.state).toBe("failed");
  });

  it("does nothing on a deployment that never used Superset", async () => {
    // Run as app_user in this tenant's context, where row-level security shows only this tenant's
    // audit rows: no Superset evidence is visible, so nothing is written. Shared rows of other
    // test files are never touched.
    await db.insert(adminAuditLog).values([deleted(ANA, ago(8 * DAY))]);
    await withTenantContext(TENANT_A, (tx) =>
      tx.execute(sql.raw(BACKFILL_SQL)),
    );
    expect(await rowsOf(TENANT_A)).toHaveLength(0);

    await db.insert(adminAuditLog).values([evidence()]);
    await withTenantContext(TENANT_A, (tx) =>
      tx.execute(sql.raw(BACKFILL_SQL)),
    );
    expect(await rowsOf(TENANT_A)).toHaveLength(1);
  });
});
