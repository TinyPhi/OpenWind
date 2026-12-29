import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { AuthContext } from "@platform/auth";

const { mockAuth } = vi.hoisted(() => ({
  mockAuth: {
    tenantId: "t-aaa",
    userId: "u-admin",
    roles: ["admin"] as string[],
    email: "admin@example.com",
  },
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

const mockWriteAuditEntry = vi.fn();
vi.mock("@platform/audit", () => ({
  writeAuditEntry: (...args: unknown[]) => mockWriteAuditEntry(...args),
}));

const mockSelectQueue: Array<unknown[]> = [];
const mockUpdateRows: Array<unknown> = [];
let mockUpdateError: unknown = null;
let mockUpdateErrorOnCall = 1;
let mockUpdateCallCount = 0;

// The slug-claim lock and cutoff run against real Postgres in
// tests/isolation/inline-service-slug-cutoff.isolation.test.ts; here only the call matters.
const mockLockSlugItemsForClaim = vi.hoisted(() =>
  vi.fn(
    async (
      _tx: unknown,
      _tenantId: string,
      _slug: string,
      options: { alwaysStampCutoff?: boolean } = {},
    ) => ({
      hasClosedItems: false,
      cutoff: options.alwaysStampCutoff === true ? "CUTOFF" : null,
    }),
  ),
);
vi.mock("./slug-claim-cutoff.js", () => ({
  lockSlugItemsForClaim: mockLockSlugItemsForClaim,
}));

vi.mock("@platform/db", () => {
  const tx = {
    select: () => ({
      from: () => ({
        where: () => {
          const result = {
            orderBy: () => ({
              limit: async () => mockSelectQueue.shift() ?? [],
            }),
            for: () => ({
              limit: async () => mockSelectQueue.shift() ?? [],
            }),
            limit: async () => mockSelectQueue.shift() ?? [],
            // Lets a query be awaited straight after where() (the key count).
            then: (resolve: (rows: unknown[]) => unknown) =>
              resolve(mockSelectQueue.shift() ?? []),
          };
          return result;
        },
      }),
    }),
    update: () => ({
      set: (patch: Record<string, unknown>) => ({
        where: () => ({
          returning: async () => {
            mockUpdateCallCount += 1;
            if (
              mockUpdateError &&
              mockUpdateCallCount >= mockUpdateErrorOnCall
            ) {
              const err = mockUpdateError;
              mockUpdateError = null;
              throw err;
            }
            const next = mockUpdateRows.shift();
            if (next) return [{ ...(next as object), ...patch }];
            return [];
          },
        }),
      }),
    }),
  };
  return {
    registeredServices: {
      id: "id",
      tenantId: "tenant_id",
      name: "name",
      sourceSlug: "source_slug",
      contactEmail: "contact_email",
      status: "status",
      createdBy: "created_by",
      createdAt: "created_at",
      updatedAt: "updated_at",
    },
    apiKeys: {
      tenantId: "tenant_id",
      serviceId: "service_id",
      id: "id",
      name: "name",
      lastUsedAt: "last_used_at",
      revokedAt: "revoked_at",
      expiresAt: "expires_at",
    },
    withTenantContext: (_tenantId: string, fn: (txArg: unknown) => unknown) =>
      fn(tx),
    isUniqueViolation: (err: unknown, constraint: string) =>
      Boolean(
        err &&
        typeof err === "object" &&
        (err as { code?: string }).code === "23505" &&
        (err as { constraint_name?: string }).constraint_name === constraint,
      ),
  };
});

import {
  listRegisteredServicesHandler,
  updateRegisteredServiceHandler,
  transferRegisteredServiceSlugHandler,
} from "./registered-services.js";

const SVC_A = "11111111-1111-4111-8111-111111111111";
const SVC_B = "22222222-2222-4222-8222-222222222222";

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

describe("registered-services routes (#1473 PR 2 / #1508)", () => {
  beforeEach(() => {
    mockAuth.tenantId = "t-aaa";
    mockAuth.userId = "u-admin";
    mockAuth.roles = ["admin"];
    mockSelectQueue.length = 0;
    mockUpdateRows.length = 0;
    mockUpdateError = null;
    mockUpdateErrorOnCall = 1;
    mockUpdateCallCount = 0;
    mockWriteAuditEntry.mockClear();
  });

  it("lists registered services for the tenant", async () => {
    mockSelectQueue.push([
      {
        id: SVC_A,
        name: "AssetFlow",
        sourceSlug: "assetflow",
        contactEmail: "ops@example.com",
        status: "active",
      },
    ]);
    const res = await makeApp().request("/services");
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data).toHaveLength(1);
    expect(json.data[0].sourceSlug).toBe("assetflow");
  });

  it("refuses apikey:* callers from GET /services with 403 (G-3)", async () => {
    mockAuth.userId = "apikey:key-admin-1";
    const res = await makeApp().request("/services");
    expect(res.status).toBe(403);
  });

  it("refuses apikey:* callers from PATCH /services/:id with 403", async () => {
    mockAuth.userId = "apikey:key-admin-1";
    const res = await makeApp().request(`/services/${SVC_A}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "disabled" }),
    });
    expect(res.status).toBe(403);
    expect(mockWriteAuditEntry).not.toHaveBeenCalled();
  });

  it("disables a service and writes an audit entry", async () => {
    mockSelectQueue.push([
      {
        id: SVC_A,
        name: "AssetFlow",
        sourceSlug: "assetflow",
        contactEmail: "ops@example.com",
        status: "active",
      },
    ]);
    mockUpdateRows.push({
      id: SVC_A,
      name: "AssetFlow",
      sourceSlug: "assetflow",
      contactEmail: "ops@example.com",
      status: "disabled",
    });
    const res = await makeApp().request(`/services/${SVC_A}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "disabled" }),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.status).toBe("disabled");
    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        resourceType: "registered_service",
        resourceId: SVC_A,
        action: "updated",
        beforeSnapshot: expect.objectContaining({ status: "active" }),
        afterSnapshot: expect.objectContaining({ status: "disabled" }),
      }),
    );
  });

  describe("re-enabling a disabled service (G-3, #1473)", () => {
    const disabledRow = {
      id: SVC_A,
      name: "AssetFlow",
      sourceSlug: "assetflow",
      contactEmail: "ops@example.com",
      status: "disabled",
    };

    function patch(body: Record<string, unknown>) {
      return makeApp().request(`/services/${SVC_A}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    }

    it("returns 409 with the live key count and changes nothing without confirmation", async () => {
      const liveKeys = [
        {
          id: "33333333-3333-4333-8333-333333333333",
          name: "assetflow-prod",
          lastUsedAt: "2026-12-20T10:00:00.000Z",
        },
        {
          id: "44444444-4444-4444-8444-444444444444",
          name: "assetflow-spare",
          lastUsedAt: null,
        },
      ];
      mockSelectQueue.push([disabledRow], [{ count: 2 }], liveKeys);
      mockUpdateRows.push({ ...disabledRow, status: "active" });
      const res = await patch({ status: "active" });
      expect(res.status).toBe(409);
      const json = await res.json();
      expect(json.error).toBe("REACTIVATION_CONFIRMATION_REQUIRED");
      expect(json.keyCount).toBe(2);
      expect(json.keys).toEqual(liveKeys);
      expect(mockUpdateCallCount).toBe(0);
      expect(mockWriteAuditEntry).not.toHaveBeenCalled();
    });

    it("returns 409 when confirmReactivateKeys is false", async () => {
      mockSelectQueue.push([disabledRow], [{ count: 1 }], []);
      const res = await patch({
        status: "active",
        confirmReactivateKeys: false,
      });
      expect(res.status).toBe(409);
      expect(mockUpdateCallCount).toBe(0);
    });

    it("re-enables with confirmation and reports and audits the key count", async () => {
      mockSelectQueue.push([disabledRow], [{ count: 3 }]);
      mockUpdateRows.push({ ...disabledRow, status: "active" });
      const res = await patch({
        status: "active",
        confirmReactivateKeys: true,
      });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.status).toBe("active");
      expect(json.data.reactivatedKeyCount).toBe(3);
      expect(mockWriteAuditEntry).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          resourceId: SVC_A,
          beforeSnapshot: expect.objectContaining({ status: "disabled" }),
          afterSnapshot: expect.objectContaining({ status: "active" }),
          metadata: { reactivatedKeyCount: 3 },
        }),
      );
    });

    it("re-enables without confirmation when the service has no live keys", async () => {
      mockSelectQueue.push([disabledRow], [{ count: 0 }]);
      mockUpdateRows.push({ ...disabledRow, status: "active" });
      const res = await patch({ status: "active" });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.reactivatedKeyCount).toBe(0);
    });

    it("needs no confirmation for active -> active or a rename of a disabled service", async () => {
      mockSelectQueue.push([{ ...disabledRow, status: "active" }]);
      mockUpdateRows.push({ ...disabledRow, status: "active" });
      const res1 = await patch({ status: "active" });
      expect(res1.status).toBe(200);
      expect((await res1.json()).data.reactivatedKeyCount).toBeUndefined();

      mockSelectQueue.push([disabledRow]);
      mockUpdateRows.push({ ...disabledRow, name: "AssetFlow 2" });
      const res2 = await patch({ name: "AssetFlow 2" });
      expect(res2.status).toBe(200);
      const json2 = await res2.json();
      expect(json2.data.status).toBe("disabled");
      expect(json2.data.reactivatedKeyCount).toBeUndefined();
    });

    it("returns 404 for a cross-tenant id even with confirmation", async () => {
      mockSelectQueue.push([]);
      const res = await patch({
        status: "active",
        confirmReactivateKeys: true,
      });
      expect(res.status).toBe(404);
      expect(mockUpdateCallCount).toBe(0);
    });
  });

  it("returns 404 when updating a missing or cross-tenant service", async () => {
    mockSelectQueue.push(
      // the unlocked slug read before the item lock
      [{ sourceSlug: null }],
      [],
    );
    const res = await makeApp().request(`/services/${SVC_A}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "disabled" }),
    });
    expect(res.status).toBe(404);
    expect(mockWriteAuditEntry).not.toHaveBeenCalled();
  });

  // #1532: a malformed :id used to reach Postgres as a uuid cast and fail with 22P02 (a 500).
  it.each(["not-a-uuid", "1", "11111111-1111-4111-8111-11111111111z"])(
    "refuses PATCH /services/%s with 400 before any database query",
    async (badId) => {
      mockSelectQueue.push([{ id: SVC_A, status: "active" }]);
      const res = await makeApp().request(`/services/${badId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "disabled" }),
      });
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toBe("VALIDATION_ERROR");
      expect(json.fields[0].field).toBe("id");
      expect(mockSelectQueue).toHaveLength(1);
      expect(mockUpdateCallCount).toBe(0);
      expect(mockWriteAuditEntry).not.toHaveBeenCalled();
    },
  );

  it.each(["not-a-uuid", "1", "11111111-1111-4111-8111-11111111111z"])(
    "refuses POST /services/%s/transfer-slug with 400 before any database query",
    async (badId) => {
      mockSelectQueue.push([{ id: SVC_A, status: "active" }]);
      const res = await makeApp().request(`/services/${badId}/transfer-slug`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetServiceId: SVC_B }),
      });
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toBe("VALIDATION_ERROR");
      expect(json.fields[0].field).toBe("id");
      expect(mockSelectQueue).toHaveLength(1);
      expect(mockUpdateCallCount).toBe(0);
      expect(mockWriteAuditEntry).not.toHaveBeenCalled();
    },
  );

  it("atomically transfers source_slug, disables source, and audits both rows", async () => {
    mockSelectQueue.push(
      // the unlocked slug read before the item lock
      [{ sourceSlug: "assetflow" }],
      [
        {
          id: SVC_A,
          name: "Old AssetFlow",
          sourceSlug: "assetflow",
          status: "active",
        },
      ],
      [
        {
          id: SVC_B,
          name: "New AssetFlow",
          sourceSlug: null,
          status: "active",
        },
      ],
    );
    mockUpdateRows.push(
      {
        id: SVC_A,
        name: "Old AssetFlow",
        sourceSlug: null,
        status: "disabled",
      },
      {
        id: SVC_B,
        name: "New AssetFlow",
        sourceSlug: "assetflow",
        status: "active",
      },
    );
    const res = await makeApp().request(`/services/${SVC_A}/transfer-slug`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetServiceId: SVC_B }),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.sourceSlug).toBe("assetflow");
    expect(json.data.source.status).toBe("disabled");
    expect(json.data.source.sourceSlug).toBeNull();
    expect(json.data.target.sourceSlug).toBe("assetflow");
    expect(mockWriteAuditEntry).toHaveBeenCalledTimes(2);
    expect(mockLockSlugItemsForClaim).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      "assetflow",
      { alwaysStampCutoff: true },
    );
  });

  it("refuses transfer-slug from apikey:* callers with 403", async () => {
    mockAuth.userId = "apikey:key-admin-1";
    const res = await makeApp().request(`/services/${SVC_A}/transfer-slug`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetServiceId: SVC_B }),
    });
    expect(res.status).toBe(403);
    expect(mockWriteAuditEntry).not.toHaveBeenCalled();
  });

  it("refuses transfer-slug to the same service with 422", async () => {
    const res = await makeApp().request(`/services/${SVC_A}/transfer-slug`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetServiceId: SVC_A }),
    });
    expect(res.status).toBe(422);
  });

  it("returns 409 when target service already owns a sourceSlug", async () => {
    mockSelectQueue.push(
      // the unlocked slug read before the item lock
      [{ sourceSlug: "assetflow" }],
      [
        {
          id: SVC_A,
          name: "Old",
          sourceSlug: "assetflow",
          status: "active",
        },
      ],
      [
        {
          id: SVC_B,
          name: "New",
          sourceSlug: "other-slug",
          status: "active",
        },
      ],
    );
    const res = await makeApp().request(`/services/${SVC_A}/transfer-slug`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetServiceId: SVC_B }),
    });
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.error).toBe("SOURCE_SLUG_IN_USE");
  });

  it("returns 422 when target service is disabled", async () => {
    mockSelectQueue.push(
      // the unlocked slug read before the item lock
      [{ sourceSlug: "assetflow" }],
      [
        {
          id: SVC_A,
          name: "Old",
          sourceSlug: "assetflow",
          status: "active",
        },
      ],
      [
        {
          id: SVC_B,
          name: "New",
          sourceSlug: null,
          status: "disabled",
        },
      ],
    );
    const res = await makeApp().request(`/services/${SVC_A}/transfer-slug`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetServiceId: SVC_B }),
    });
    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.error).toBe("SERVICE_DISABLED");
  });

  it("returns 409 SERVICE_NAME_IN_USE when renaming collides with an active service", async () => {
    mockSelectQueue.push([
      {
        id: SVC_A,
        name: "Old Name",
        sourceSlug: null,
        contactEmail: "ops@example.com",
        status: "active",
      },
    ]);
    mockUpdateError = {
      code: "23505",
      constraint_name: "registered_services_tenant_name_active_unique",
    };
    const res = await makeApp().request(`/services/${SVC_A}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Taken Name" }),
    });
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.error).toBe("SERVICE_NAME_IN_USE");
  });

  it("returns 422 SOURCE_SLUG_MISSING when source service has no sourceSlug", async () => {
    mockSelectQueue.push(
      // the unlocked slug read before the item lock
      [{ sourceSlug: null }],
      [{ id: SVC_A, name: "No Slug", sourceSlug: null, status: "active" }],
      [{ id: SVC_B, name: "Target", sourceSlug: null, status: "active" }],
    );
    const res = await makeApp().request(`/services/${SVC_A}/transfer-slug`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetServiceId: SVC_B }),
    });
    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.error).toBe("SOURCE_SLUG_MISSING");
  });

  it("returns 404 when transfer-slug target is missing or cross-tenant", async () => {
    mockSelectQueue.push(
      // the unlocked slug read before the item lock
      [{ sourceSlug: "assetflow" }],
      [
        {
          id: SVC_A,
          name: "Old",
          sourceSlug: "assetflow",
          status: "active",
        },
      ],
      [],
    );
    const res = await makeApp().request(`/services/${SVC_A}/transfer-slug`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetServiceId: SVC_B }),
    });
    expect(res.status).toBe(404);
    expect(mockWriteAuditEntry).not.toHaveBeenCalled();
  });

  // #1536 review S-1: targetServiceId uses the same check as :id. This id is well-formed but its
  // variant digit is not RFC 4122, which z.string().uuid() refused and Postgres accepts.
  it("accepts a well-formed non-RFC targetServiceId and looks it up", async () => {
    mockSelectQueue.push(
      // the unlocked slug read before the item lock
      [{ sourceSlug: "assetflow" }],
      [
        {
          id: SVC_A,
          name: "Old",
          sourceSlug: "assetflow",
          status: "active",
        },
      ],
      [],
    );
    const res = await makeApp().request(`/services/${SVC_A}/transfer-slug`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targetServiceId: "33333333-3333-3333-3333-333333333333",
      }),
    });
    expect(res.status).toBe(404);
    expect(mockSelectQueue).toHaveLength(0);
  });

  it("refuses a malformed targetServiceId with 400 before any database query", async () => {
    mockSelectQueue.push([{ id: SVC_A, status: "active" }]);
    const res = await makeApp().request(`/services/${SVC_A}/transfer-slug`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetServiceId: "not-a-uuid" }),
    });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toBe("VALIDATION_ERROR");
    expect(json.fields[0].field).toBe("targetServiceId");
    expect(mockSelectQueue).toHaveLength(1);
    expect(mockWriteAuditEntry).not.toHaveBeenCalled();
  });

  it("maps concurrent unique violation on transfer-slug to 409 SOURCE_SLUG_IN_USE", async () => {
    mockSelectQueue.push(
      // the unlocked slug read before the item lock
      [{ sourceSlug: "assetflow" }],
      [
        {
          id: SVC_A,
          name: "Old",
          sourceSlug: "assetflow",
          status: "active",
        },
      ],
      [
        {
          id: SVC_B,
          name: "New",
          sourceSlug: null,
          status: "active",
        },
      ],
    );
    mockUpdateRows.push({
      id: SVC_A,
      name: "Old",
      sourceSlug: null,
      status: "disabled",
    });
    mockUpdateError = {
      code: "23505",
      constraint_name: "registered_services_tenant_source_slug_unique",
    };
    mockUpdateErrorOnCall = 2;
    const res = await makeApp().request(`/services/${SVC_A}/transfer-slug`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetServiceId: SVC_B }),
    });
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.error).toBe("SOURCE_SLUG_IN_USE");
  });

  it("returns 409 TRANSFER_CONFLICT on Postgres deadlock (40P01)", async () => {
    const deadlock = Object.assign(new Error("deadlock detected"), {
      code: "40P01",
    });
    mockSelectQueue.push(
      // the unlocked slug read before the item lock
      [{ sourceSlug: "assetflow" }],
      [{ id: SVC_A, name: "Old", sourceSlug: "assetflow", status: "active" }],
      [{ id: SVC_B, name: "New", sourceSlug: null, status: "active" }],
    );
    mockUpdateRows.push({
      id: SVC_A,
      name: "Old",
      sourceSlug: null,
      status: "disabled",
    });
    mockUpdateError = deadlock;
    mockUpdateErrorOnCall = 2;
    const res = await makeApp().request(`/services/${SVC_A}/transfer-slug`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetServiceId: SVC_B }),
    });
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.error).toBe("TRANSFER_CONFLICT");
  });
});
