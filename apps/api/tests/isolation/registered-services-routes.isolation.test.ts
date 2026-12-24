/**
 * Tenant isolation for registered_services admin routes (#1473 PR 2 / #1508):
 *   - GET  /services
 *   - PATCH /services/:id
 *   - POST /services/:id/transfer-slug
 *
 * Exercises the real route handlers against live Postgres with forced RLS.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import { eq, inArray } from "drizzle-orm";
import type { AuthContext } from "@platform/auth";
import { db, tenants, registeredServices, adminAuditLog } from "@platform/db";

const mockAuth = vi.hoisted(() => ({
  tenantId: "",
  userId: "u-admin-1524",
  roles: ["admin"] as string[],
  email: "admin@example.com",
}));

vi.mock("@platform/auth", () => ({
  requireAuth:
    () =>
    async (c: Context<{ Variables: { auth: AuthContext } }>, next: Next) => {
      c.set("auth", mockAuth as AuthContext);
      await next();
    },
  requireRole: () => async (_c: Context, next: Next) => {
    await next();
  },
  requireIntrospection: () => async (_c: Context, next: Next) => {
    await next();
  },
}));

import {
  listRegisteredServicesHandler,
  updateRegisteredServiceHandler,
  transferRegisteredServiceSlugHandler,
} from "../../src/routes/api-keys/registered-services.js";

const TENANT_A = "aaaaaaaa-1524-4000-a000-000000000001";
const TENANT_B = "bbbbbbbb-1524-4000-b000-000000000002";

let svcAOldId = "";
let svcANewId = "";
let svcBId = "";

function makeApp() {
  const app = new Hono<{ Variables: { auth: AuthContext } }>();
  app.get("/services", ...listRegisteredServicesHandler);
  app.patch("/services/:id", ...updateRegisteredServiceHandler);
  app.post(
    "/services/:id/transfer-slug",
    ...transferRegisteredServiceSlugHandler,
  );
  return app;
}

beforeAll(async () => {
  await db.insert(tenants).values([
    {
      id: TENANT_A,
      name: "RS Routes Isolation A",
      slug: `rs-routes-isolation-a-${TENANT_A}`,
    },
    {
      id: TENANT_B,
      name: "RS Routes Isolation B",
      slug: `rs-routes-isolation-b-${TENANT_B}`,
    },
  ]);
  const inserted = await db
    .insert(registeredServices)
    .values([
      {
        tenantId: TENANT_A,
        name: "AssetFlow Old",
        sourceSlug: "assetflow",
        contactEmail: "ops-a@example.com",
        status: "active",
      },
      {
        tenantId: TENANT_A,
        name: "AssetFlow New",
        sourceSlug: null,
        contactEmail: "ops-a@example.com",
        status: "active",
      },
      {
        tenantId: TENANT_B,
        name: "Tenant B Service",
        sourceSlug: "assetflow",
        contactEmail: "ops-b@example.com",
        status: "active",
      },
    ])
    .returning({
      id: registeredServices.id,
      tenantId: registeredServices.tenantId,
      name: registeredServices.name,
    });
  svcAOldId = inserted.find((r) => r.name === "AssetFlow Old")?.id ?? "";
  svcANewId = inserted.find((r) => r.name === "AssetFlow New")?.id ?? "";
  svcBId = inserted.find((r) => r.name === "Tenant B Service")?.id ?? "";
});

afterAll(async () => {
  await db
    .delete(adminAuditLog)
    .where(inArray(adminAuditLog.tenantId, [TENANT_A, TENANT_B]));
  await db
    .delete(registeredServices)
    .where(inArray(registeredServices.tenantId, [TENANT_A, TENANT_B]));
  await db.delete(tenants).where(inArray(tenants.id, [TENANT_A, TENANT_B]));
});

describe("registered-services routes — tenant isolation", () => {
  it("GET /services lists only the caller tenant's services", async () => {
    mockAuth.tenantId = TENANT_A;
    mockAuth.userId = "u-admin-1524";
    const res = await makeApp().request("/services");
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: Array<{ id: string }> };
    const ids = json.data.map((r) => r.id).sort();
    expect(ids).toEqual([svcAOldId, svcANewId].sort());
  });

  it("PATCH /services/:id returns 404 for another tenant's service and leaves it untouched", async () => {
    mockAuth.tenantId = TENANT_A;
    mockAuth.userId = "u-admin-1524";
    const res = await makeApp().request(`/services/${svcBId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "disabled" }),
    });
    expect(res.status).toBe(404);
    const [bRow] = await db
      .select({ status: registeredServices.status })
      .from(registeredServices)
      .where(eq(registeredServices.id, svcBId));
    expect(bRow?.status).toBe("active");
  });

  it("POST /services/:id/transfer-slug returns 404 when target belongs to another tenant", async () => {
    mockAuth.tenantId = TENANT_A;
    mockAuth.userId = "u-admin-1524";
    const res = await makeApp().request(
      `/services/${svcAOldId}/transfer-slug`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetServiceId: svcBId }),
      },
    );
    expect(res.status).toBe(404);
  });

  it("POST /services/:id/transfer-slug atomically disables source, moves slug, and audits both rows", async () => {
    mockAuth.tenantId = TENANT_A;
    mockAuth.userId = "u-admin-1524";
    const res = await makeApp().request(
      `/services/${svcAOldId}/transfer-slug`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetServiceId: svcANewId }),
      },
    );
    expect(res.status).toBe(200);
    const [oldRow] = await db
      .select({
        status: registeredServices.status,
        sourceSlug: registeredServices.sourceSlug,
      })
      .from(registeredServices)
      .where(eq(registeredServices.id, svcAOldId));
    const [newRow] = await db
      .select({
        status: registeredServices.status,
        sourceSlug: registeredServices.sourceSlug,
      })
      .from(registeredServices)
      .where(eq(registeredServices.id, svcANewId));
    expect(oldRow).toEqual({ status: "disabled", sourceSlug: null });
    expect(newRow).toEqual({ status: "active", sourceSlug: "assetflow" });
    const auditRows = await db
      .select({ resourceId: adminAuditLog.resourceId })
      .from(adminAuditLog)
      .where(eq(adminAuditLog.tenantId, TENANT_A));
    const auditedIds = auditRows.map((r) => r.resourceId).sort();
    expect(auditedIds).toEqual([svcAOldId, svcANewId].sort());
  });
});
