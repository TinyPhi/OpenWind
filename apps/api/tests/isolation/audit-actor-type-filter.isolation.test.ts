/**
 * GET /admin/audit?actorType= on a real Postgres (#1576): each actor type returns its own rows only,
 * and only the caller's tenant's.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { inArray } from "drizzle-orm";
import { Hono } from "hono";
import type { AuthContext } from "@platform/auth";
import { db, adminAuditLog } from "@platform/db";
import { ALL_AUDIT_ACTOR_TYPES, type AuditActorType } from "@platform/audit";
import { getAuditLogHandler } from "../../src/routes/admin/audit.js";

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

const app = new Hono<{ Variables: { auth: AuthContext } }>();
app.use("*", async (c, next) => {
  c.set("auth", {
    tenantId: TENANT_A,
    userId: "isolation-test-user",
    roles: ["admin"],
    email: "test@example.com",
  });
  await next();
});
app.get("/audit", ...getAuditLogHandler);

describe("GET /admin/audit actorType filter (#1576)", () => {
  it.each(ALL_AUDIT_ACTOR_TYPES)(
    "actorType=%s returns only that type's rows, in this tenant",
    async (actorType) => {
      const res = await app.request(`/audit?actorType=${actorType}`);

      expect(res.status).toBe(200);
      const { data } = (await res.json()) as {
        data: { actorId: string; actorType: string }[];
      };
      expect(data.map((e) => [e.actorType, e.actorId])).toEqual([
        [actorType, `${actorType}:${TENANT_A}`],
      ]);
    },
  );
});
