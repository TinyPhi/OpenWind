/**
 * GET /admin/audit?actorType= on a real Postgres (#1576): each actor type returns its own rows only,
 * and only the caller's tenant's.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import type { AuthContext } from "@platform/auth";
import { db, adminAuditLog } from "@platform/db";
import {
  ALL_AUDIT_ACTOR_TYPES,
  queryAuditLog,
  type AuditActorType,
  type AuditLogEntry,
} from "@platform/audit";
import type * as AuditModule from "@platform/audit";
import { getAuditLogHandler } from "../../src/routes/admin/audit.js";

// The real query, except where a test replaces it for one call.
vi.mock("@platform/audit", async (importOriginal) => {
  const actual = await importOriginal<typeof AuditModule>();
  return { ...actual, queryAuditLog: vi.fn(actual.queryAuditLog) };
});

const TENANT_A = "ffffffff-1576-4000-f000-000000000001";
const TENANT_B = "ffffffff-1576-4000-f000-000000000002";

const row = (tenantId: string, actorType: AuditActorType) => ({
  tenantId,
  actorId: `${actorType}:${tenantId}`,
  actorType,
  resourceType: "ticket",
  resourceId: crypto.randomUUID(),
  action: "created" as const,
});

async function cleanUp(): Promise<void> {
  await db
    .delete(adminAuditLog)
    .where(inArray(adminAuditLog.tenantId, [TENANT_A, TENANT_B]));
}

beforeAll(async () => {
  await cleanUp();
  await db
    .insert(adminAuditLog)
    .values([
      ...ALL_AUDIT_ACTOR_TYPES.map((type) => row(TENANT_A, type)),
      row(TENANT_B, "service"),
    ]);
});

afterAll(cleanUp);

function appFor(tenantId: string) {
  const app = new Hono<{ Variables: { auth: AuthContext } }>();
  app.use("*", async (c, next) => {
    c.set("auth", {
      tenantId,
      userId: "isolation-test-user",
      roles: ["admin"],
      email: "test@example.com",
      displayName: "Isolation test user",
    });
    await next();
  });
  app.get("/audit", ...getAuditLogHandler);
  return app;
}

describe("GET /admin/audit actorType filter (#1576)", () => {
  it.each(ALL_AUDIT_ACTOR_TYPES)(
    "actorType=%s returns only that type's rows, in this tenant",
    async (actorType) => {
      const res = await appFor(TENANT_A).request(
        `/audit?actorType=${actorType}`,
      );

      expect(res.status).toBe(200);
      const { data } = (await res.json()) as {
        data: { actorId: string; actorType: string }[];
      };
      expect(data.map((e) => [e.actorType, e.actorId])).toEqual([
        [actorType, `${actorType}:${TENANT_A}`],
      ]);
    },
  );

  it("gives tenant B's admin only tenant B's service row, never tenant A's", async () => {
    const res = await appFor(TENANT_B).request("/audit?actorType=service");

    expect(res.status).toBe(200);
    const { data } = (await res.json()) as { data: { actorId: string }[] };
    expect(data.map((e) => e.actorId)).toEqual([`service:${TENANT_B}`]);
  });

  // The route has two guards, and each hides the loss of the other, so check them one at a time (#1622).
  it("keeps tenants apart by the query's tenant filter alone, without RLS", async () => {
    // `db` is the owner connection. It must bypass RLS, or RLS could hide a lost tenant filter (#1653).
    const serviceActors = [`service:${TENANT_A}`, `service:${TENANT_B}`];
    const unfiltered = await db
      .select({ actorId: adminAuditLog.actorId })
      .from(adminAuditLog)
      .where(inArray(adminAuditLog.actorId, serviceActors));
    expect(unfiltered.map((r) => r.actorId).sort()).toEqual(serviceActors);
    // The read alone would miss FORCE in CI, where the owner is a superuser and bypasses even that.
    const [table] = await db.execute<{ forced: boolean }>(sql`
      SELECT relforcerowsecurity AS forced
      FROM pg_class WHERE oid = 'admin_audit_log'::regclass`);
    expect(table).toEqual({ forced: false });

    const { entries } = await queryAuditLog(db, {
      tenantId: TENANT_B,
      actorType: "service",
    });

    expect(entries.map((e) => e.actorId)).toEqual([`service:${TENANT_B}`]);
  });

  it("keeps tenants apart by the route's RLS alone, when the query has no tenant filter", async () => {
    const unfiltered = vi.fn<typeof queryAuditLog>(async (tx) => ({
      entries: (await tx
        .select()
        .from(adminAuditLog)
        .where(eq(adminAuditLog.actorType, "service"))) as AuditLogEntry[],
      nextCursor: null,
    }));
    vi.mocked(queryAuditLog).mockImplementationOnce(unfiltered);

    const res = await appFor(TENANT_B).request("/audit?actorType=service");

    expect(unfiltered).toHaveBeenCalledOnce();
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as { data: { actorId: string }[] };
    expect(data.map((e) => e.actorId)).toEqual([`service:${TENANT_B}`]);
  });
});
