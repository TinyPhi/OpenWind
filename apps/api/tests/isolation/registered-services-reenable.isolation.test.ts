/**
 * Re-enabling a disabled registered service (G-3, #1473): the PATCH counts the
 * service's live keys within the caller's tenant only, refuses without
 * confirmation when any would come back into use, and a cross-tenant id is 404.
 *
 * Exercises the real route handler against live Postgres with forced RLS.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import { eq, inArray } from "drizzle-orm";
import { hashApiKey, type AuthContext } from "@platform/auth";
import {
  db,
  tenants,
  apiKeys,
  registeredServices,
  adminAuditLog,
} from "@platform/db";

const mockAuth = vi.hoisted(() => ({
  tenantId: "",
  userId: "u-admin-g3",
  roles: ["admin"] as string[],
  email: "admin@example.com",
}));

vi.mock("@platform/auth", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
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
  };
});

import { updateRegisteredServiceHandler } from "../../src/routes/api-keys/registered-services.js";

const TENANT_A = "aaaaaaaa-1473-4a03-a000-0000000000a3";
const TENANT_B = "bbbbbbbb-1473-4b03-b000-0000000000b3";

let svcAId = "";
let svcBId = "";

function makeApp() {
  const app = new Hono<{ Variables: { auth: AuthContext } }>();
  app.patch("/services/:id", ...updateRegisteredServiceHandler);
  return app;
}

function patch(id: string, body: Record<string, unknown>) {
  return makeApp().request(`/services/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function statusOf(id: string): Promise<string | undefined> {
  const [row] = await db
    .select({ status: registeredServices.status })
    .from(registeredServices)
    .where(eq(registeredServices.id, id));
  return row?.status;
}

beforeAll(async () => {
  await db.insert(tenants).values([
    { id: TENANT_A, name: "G3 Reenable A", slug: `g3-reenable-a-${TENANT_A}` },
    { id: TENANT_B, name: "G3 Reenable B", slug: `g3-reenable-b-${TENANT_B}` },
  ]);
  const inserted = await db
    .insert(registeredServices)
    .values([
      {
        tenantId: TENANT_A,
        name: "G3 Service A",
        contactEmail: "ops-a@example.com",
        status: "disabled",
      },
      {
        tenantId: TENANT_B,
        name: "G3 Service B",
        contactEmail: "ops-b@example.com",
        status: "disabled",
      },
    ])
    .returning({
      id: registeredServices.id,
      tenantId: registeredServices.tenantId,
    });
  svcAId = inserted.find((r) => r.tenantId === TENANT_A)?.id ?? "";
  svcBId = inserted.find((r) => r.tenantId === TENANT_B)?.id ?? "";

  const keyBase = {
    tenantId: TENANT_A,
    scopes: ["entity:ticket:read"],
    scopesFormat: "action" as const,
    keyKind: "service" as const,
    serviceId: svcAId,
  };
  await db.insert(apiKeys).values([
    { ...keyBase, name: "g3-live", keyHash: hashApiKey("g3-live-key-raw") },
    {
      ...keyBase,
      name: "g3-revoked",
      keyHash: hashApiKey("g3-revoked-key-raw"),
      revokedAt: new Date(Date.now() - 60_000),
    },
    {
      ...keyBase,
      name: "g3-expired",
      keyHash: hashApiKey("g3-expired-key-raw"),
      expiresAt: new Date(Date.now() - 60_000),
    },
  ]);
});

afterAll(async () => {
  await db
    .delete(adminAuditLog)
    .where(inArray(adminAuditLog.tenantId, [TENANT_A, TENANT_B]));
  await db
    .delete(apiKeys)
    .where(inArray(apiKeys.tenantId, [TENANT_A, TENANT_B]));
  await db
    .delete(registeredServices)
    .where(inArray(registeredServices.tenantId, [TENANT_A, TENANT_B]));
  await db.delete(tenants).where(inArray(tenants.id, [TENANT_A, TENANT_B]));
});

describe("registered-services re-enable — confirmation and tenant isolation (G-3)", () => {
  it("returns 404 for another tenant's service even with confirmation, leaving it disabled", async () => {
    mockAuth.tenantId = TENANT_B;
    const res = await patch(svcAId, {
      status: "active",
      confirmReactivateKeys: true,
    });
    expect(res.status).toBe(404);
    expect(await statusOf(svcAId)).toBe("disabled");
  });

  it("does not count another tenant's keys: tenant B re-enables its keyless service without confirmation", async () => {
    mockAuth.tenantId = TENANT_B;
    const res = await patch(svcBId, { status: "active" });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      data: { reactivatedKeyCount: number };
    };
    expect(json.data.reactivatedKeyCount).toBe(0);
  });

  it("refuses without confirmation, counting only unrevoked unexpired keys", async () => {
    mockAuth.tenantId = TENANT_A;
    const res = await patch(svcAId, { status: "active" });
    expect(res.status).toBe(409);
    const json = (await res.json()) as {
      error: string;
      keyCount: number;
      keys: Array<{ id: string; name: string; lastUsedAt: string | null }>;
    };
    expect(json.error).toBe("REACTIVATION_CONFIRMATION_REQUIRED");
    expect(json.keyCount).toBe(1);
    expect(json.keys).toEqual([
      expect.objectContaining({ name: "g3-live", lastUsedAt: null }),
    ]);
    expect(await statusOf(svcAId)).toBe("disabled");
  });

  it("re-enables with confirmation and audits the count", async () => {
    mockAuth.tenantId = TENANT_A;
    const res = await patch(svcAId, {
      status: "active",
      confirmReactivateKeys: true,
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      data: { status: string; reactivatedKeyCount: number };
    };
    expect(json.data).toMatchObject({
      status: "active",
      reactivatedKeyCount: 1,
    });
    expect(await statusOf(svcAId)).toBe("active");
    const audit = await db
      .select({ metadata: adminAuditLog.metadata })
      .from(adminAuditLog)
      .where(eq(adminAuditLog.resourceId, svcAId));
    expect(audit.map((r) => r.metadata)).toContainEqual(
      expect.objectContaining({ reactivatedKeyCount: 1 }),
    );
  });
});
