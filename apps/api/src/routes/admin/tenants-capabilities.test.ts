import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { AuthContext } from "@platform/auth";
import type * as ConfigModule from "@platform/config";

const { mockAuth, mockEnv, state } = vi.hoisted(() => ({
  mockAuth: {
    tenantId: "t-platform",
    userId: "u-staff",
    roles: ["superadmin"] as string[],
    email: "staff@example.com",
  },
  mockEnv: {
    PLATFORM_ORG_ID: "t-platform" as string | undefined,
    NODE_ENV: "production" as string,
  },
  state: {
    tenantExists: true,
    stored: null as { lineItems: boolean } | null,
    upserted: null as Record<string, unknown> | null,
  },
}));
const mockAudit = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

vi.mock("@platform/auth", () => ({
  requireAuth:
    () =>
    async (c: Context<{ Variables: { auth: AuthContext } }>, next: Next) => {
      c.set("auth", mockAuth as AuthContext);
      await next();
    },
  requireRole:
    (...allowed: string[]) =>
    async (c: Context<{ Variables: { auth: AuthContext } }>, next: Next) => {
      if (!c.get("auth").roles.some((r) => allowed.includes(r))) {
        return c.json({ error: "FORBIDDEN", message: "Forbidden" }, 403);
      }
      await next();
    },
  requireIntrospection: () => async (_c: Context, next: Next) => {
    await next();
  },
  setTenantRateLimitOverride: vi.fn(),
}));

vi.mock("@platform/config", async (importOriginal) => {
  const actual = await importOriginal<typeof ConfigModule>();
  return {
    ...actual,
    get env() {
      return mockEnv;
    },
  };
});

vi.mock("@platform/audit", () => ({ writeAuditEntry: mockAudit }));

vi.mock("@platform/db", () => {
  const tenants = { id: "tenants.id" };
  const tenantSettings = {
    tenantId: "ts.tenant_id",
    lineItemsEnabled: "ts.line_items_enabled",
  };
  return {
    db: {},
    tenants,
    tenantSettings,
    withTenantContext: (_id: string, fn: (tx: unknown) => unknown) => {
      let table: unknown;
      const tx = {
        select: () => tx,
        from: (t: unknown) => {
          table = t;
          return tx;
        },
        where: () => tx,
        for: () => tx,
        limit: () => {
          if (table === tenants) {
            return Promise.resolve(state.tenantExists ? [{ id: "x" }] : []);
          }
          return Promise.resolve(state.stored ? [state.stored] : []);
        },
        insert: () => tx,
        values: (v: Record<string, unknown>) => {
          state.upserted = v;
          return tx;
        },
        onConflictDoUpdate: () => Promise.resolve(),
      };
      return fn(tx);
    },
  };
});

vi.mock("drizzle-orm", () => ({ asc: vi.fn(), eq: vi.fn() }));

vi.mock("../../lib/tenant-lifecycle.js", () => ({
  ProvisionTenantSchema: {},
  TenantLifecycleError: class extends Error {},
  provisionTenant: vi.fn(),
  suspendTenant: vi.fn(),
  reactivateTenant: vi.fn(),
  scheduleTenantDeletion: vi.fn(),
}));

const { updateTenantCapabilitiesHandlers } = await import("./tenants.js");

const TENANT_ID = "00000000-0000-0000-0000-000000000042";

function patch(body: unknown): Promise<Response> {
  const app = new Hono<{ Variables: { auth: AuthContext } }>();
  app.patch("/:id/capabilities", ...updateTenantCapabilitiesHandlers);
  return Promise.resolve(
    app.request(`/${TENANT_ID}/capabilities`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAuth.tenantId = "t-platform";
  mockAuth.roles = ["superadmin"];
  mockEnv.PLATFORM_ORG_ID = "t-platform";
  state.tenantExists = true;
  state.stored = null;
  state.upserted = null;
});

describe("PATCH /admin/tenants/:id/capabilities", () => {
  it("lets platform staff switch a capability on for a tenant, and records who did it", async () => {
    const res = await patch({ lineItems: true });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: { tenantId: TENANT_ID, capabilities: { lineItems: true } },
    });
    expect(state.upserted).toMatchObject({
      tenantId: TENANT_ID,
      lineItemsEnabled: true,
    });
    expect(mockAudit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        tenantId: TENANT_ID,
        actorId: "u-staff",
        resourceType: "tenant_settings",
        beforeSnapshot: { lineItemsEnabled: false },
        afterSnapshot: { lineItemsEnabled: true },
      }),
    );
  });

  it("writes no audit entry when the capability already has that value", async () => {
    state.stored = { lineItems: true };

    const res = await patch({ lineItems: true });

    expect(res.status).toBe(200);
    expect(mockAudit).not.toHaveBeenCalled();
    expect(state.upserted).toBeNull();
  });

  it("creates no settings row for a request that switches off what was never on", async () => {
    const res = await patch({ lineItems: false });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: { tenantId: TENANT_ID, capabilities: { lineItems: false } },
    });
    expect(state.upserted).toBeNull();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it("answers 404 to a caller whose tenant is not the platform operator, before reading the body", async () => {
    mockAuth.tenantId = "t-customer";

    const res = await patch({ invalid: "body" });

    expect(res.status).toBe(404);
    expect(state.upserted).toBeNull();
  });

  it("answers 404 to everyone in production when no platform organisation is configured", async () => {
    mockEnv.PLATFORM_ORG_ID = undefined;

    const res = await patch({ lineItems: true });

    expect(res.status).toBe(404);
    expect(state.upserted).toBeNull();
  });

  it("answers 403 to a tenant admin who is not platform staff", async () => {
    mockAuth.roles = ["admin"];

    const res = await patch({ lineItems: true });

    expect(res.status).toBe(403);
    expect(state.upserted).toBeNull();
  });

  it("answers 404 for a tenant that does not exist", async () => {
    state.tenantExists = false;

    const res = await patch({ lineItems: true });

    expect(res.status).toBe(404);
    expect(state.upserted).toBeNull();
  });

  it("refuses a body that names no capability or an unknown one", async () => {
    expect((await patch({})).status).toBe(400);
    expect((await patch({ lineItems: true, other: 1 })).status).toBe(400);
    expect((await patch({ lineItems: "yes" })).status).toBe(400);
  });
});
