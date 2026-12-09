/**
 * Issue #1311 (debt batch 1, #1284 G1): GET /api-keys?expiringWithinDays=N against a real Postgres.
 *
 * The expiry banner used to read one page of keys (100, newest first) and filter in the browser, so
 * a tenant with more than a page of newer keys never saw the keys that expire first. The server now
 * filters, soonest first, with the same "replacement is live" rule as the expiry notices.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { inArray } from "drizzle-orm";
import { Hono } from "hono";
import { db, withTenantContext, apiKeys, tenants } from "@platform/db";
import type { AuthContext } from "@platform/auth";
import { listApiKeysHandler } from "../../src/routes/api-keys/list.js";

const TENANT_A = "aaaaaaaa-1311-4000-a000-000000000001";
const TENANT_B = "bbbbbbbb-1311-4000-b000-000000000002";
const DAY = 24 * 60 * 60 * 1000;
const inDays = (days: number): Date => new Date(Date.now() + days * DAY);

let counter = 0;
async function insertKey(
  tenantId: string,
  values: Partial<typeof apiKeys.$inferInsert> & { name: string },
): Promise<string> {
  const [row] = await withTenantContext(tenantId, (tx) =>
    tx
      .insert(apiKeys)
      .values({
        tenantId,
        keyHash: `sha256:expiring-filter-${++counter}-${Date.now()}`,
        scopes: ["entity:ticket:read"],
        scopesFormat: "action",
        ...values,
      })
      .returning({ id: apiKeys.id }),
  );
  if (!row) throw new Error("api key insert failed");
  return row.id;
}

function makeApp(tenantId: string): Hono<{ Variables: { auth: AuthContext } }> {
  const app = new Hono<{ Variables: { auth: AuthContext } }>();
  app.use("*", async (c, next) => {
    c.set("auth", {
      tenantId,
      userId: "isolation-test-admin",
      roles: ["admin"],
      email: "admin@example.com",
    });
    await next();
  });
  app.get("/", ...listApiKeysHandler);
  return app;
}

async function names(
  tenantId: string,
  query: string,
): Promise<{ status: number; names: string[] }> {
  const res = await makeApp(tenantId).request(`/${query}`, {
    headers: { Authorization: "Bearer sk_isolation_test_bypass" },
  });
  const body = (await res.json()) as { data?: Array<{ name: string }> };
  return { status: res.status, names: (body.data ?? []).map((k) => k.name) };
}

beforeAll(async () => {
  await db.insert(tenants).values([
    { id: TENANT_A, name: "Expiring A", slug: `expiring-a-${TENANT_A}` },
    { id: TENANT_B, name: "Expiring B", slug: `expiring-b-${TENANT_B}` },
  ]);

  // Created first, so a "newest first" page of 100 would leave them out.
  await insertKey(TENANT_A, { name: "soon-10d", expiresAt: inDays(10) });
  await insertKey(TENANT_A, { name: "soonest-2d", expiresAt: inDays(2) });
  await insertKey(TENANT_A, {
    name: "edge-14d-minus",
    expiresAt: inDays(13.9),
  });
  await insertKey(TENANT_A, { name: "too-far-20d", expiresAt: inDays(20) });
  await insertKey(TENANT_A, { name: "never", expiresAt: null });
  await insertKey(TENANT_A, { name: "expired", expiresAt: inDays(-1) });
  await insertKey(TENANT_A, {
    name: "revoked-soon",
    expiresAt: inDays(3),
    revokedAt: new Date(),
  });
  const rotating = await insertKey(TENANT_A, {
    name: "rotating",
    expiresAt: inDays(4),
  });
  await insertKey(TENANT_A, {
    name: "rotating-successor",
    expiresAt: inDays(365),
    rotatedFrom: rotating,
  });
  const reverted = await insertKey(TENANT_A, {
    name: "successor-revoked",
    expiresAt: inDays(5),
  });
  await insertKey(TENANT_A, {
    name: "revoked-successor-row",
    expiresAt: inDays(365),
    rotatedFrom: reverted,
    revokedAt: new Date(),
  });
  await insertKey(TENANT_B, {
    name: "other-tenant-soon",
    expiresAt: inDays(1),
  });

  // 110 newer keys that do not expire: more than one page.
  for (let i = 0; i < 110; i++) {
    await insertKey(TENANT_A, { name: `filler-${String(i).padStart(3, "0")}` });
  }
});

afterAll(async () => {
  for (const tenantId of [TENANT_A, TENANT_B]) {
    await withTenantContext(tenantId, async (tx) => {
      // successors reference their predecessor, so they go first
      await tx.delete(apiKeys).where(inArray(apiKeys.tenantId, [tenantId]));
    });
  }
  await db.delete(tenants).where(inArray(tenants.id, [TENANT_A, TENANT_B]));
});

describe("GET /api-keys?expiringWithinDays — real Postgres (#1311)", () => {
  it("returns the keys that expire within the window, soonest first, past a full page of newer keys", async () => {
    const { status, names: got } = await names(
      TENANT_A,
      "?expiringWithinDays=14",
    );
    expect(status).toBe(200);
    expect(got).toEqual([
      "soonest-2d",
      "successor-revoked",
      "soon-10d",
      "edge-14d-minus",
    ]);
  });

  it("is what the plain list cannot do: its first page misses them", async () => {
    const { names: plain } = await names(TENANT_A, "");
    expect(plain).toHaveLength(100);
    expect(plain).not.toContain("soonest-2d");
  });

  it("leaves out never-expiring, expired, revoked and out-of-window keys", async () => {
    const { names: got } = await names(TENANT_A, "?expiringWithinDays=14");
    for (const left of ["never", "expired", "revoked-soon", "too-far-20d"]) {
      expect(got).not.toContain(left);
    }
  });

  it("leaves out a key whose replacement is live, but not one whose replacement was revoked", async () => {
    const { names: got } = await names(TENANT_A, "?expiringWithinDays=14");
    expect(got).not.toContain("rotating");
    expect(got).toContain("successor-revoked");
  });

  it("widens with the window", async () => {
    const { names: got } = await names(TENANT_A, "?expiringWithinDays=30");
    expect(got).toContain("too-far-20d");
  });

  it("never returns another tenant's keys", async () => {
    const a = await names(TENANT_A, "?expiringWithinDays=365");
    expect(a.names).not.toContain("other-tenant-soon");
    const b = await names(TENANT_B, "?expiringWithinDays=14");
    expect(b.names).toEqual(["other-tenant-soon"]);
  });

  it("refuses a window outside 1 to 365 days", async () => {
    for (const q of ["?expiringWithinDays=0", "?expiringWithinDays=366"]) {
      expect((await names(TENANT_A, q)).status).toBe(400);
    }
  });
});
