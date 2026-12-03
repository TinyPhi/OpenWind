import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { AuthContext } from "@platform/auth";
import type * as NotificationsModule from "@platform/notifications";

// ── Hoisted fixtures ──────────────────────────────────────────────────────────

const { mockAuth, state, audit } = vi.hoisted(() => ({
  mockAuth: {
    tenantId: "11111111-1111-4111-8111-111111111111",
    userId: "386221876596178947",
    roles: ["admin"] as string[],
    email: "admin@example.com",
    displayName: "Admin",
  },
  state: { orgEnabled: true, serverAvailable: true },
  audit: { written: [] as Array<Record<string, unknown>> },
}));

// ── Mocks ─────────────────────────────────────────────────────────────────────

vi.mock("@platform/auth", () => ({
  requireAuth:
    () =>
    async (c: Context<{ Variables: { auth: AuthContext } }>, next: Next) => {
      c.set("auth", mockAuth as AuthContext);
      await next();
    },
  requireRole:
    (...allowedRoles: string[]) =>
    async (c: Context<{ Variables: { auth: AuthContext } }>, next: Next) => {
      const auth = c.get("auth");
      if (!auth?.roles.some((r) => allowedRoles.includes(r))) {
        return c.json({ error: "FORBIDDEN" }, 403);
      }
      await next();
    },
}));

vi.mock("@platform/db", () => ({
  withTenantContext: (_tenantId: string, fn: (tx: unknown) => unknown) =>
    fn({}),
}));

vi.mock("@platform/audit", () => ({
  writeAuditEntry: (_tx: unknown, entry: Record<string, unknown>) => {
    audit.written.push(entry);
    return Promise.resolve();
  },
}));

vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@platform/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof NotificationsModule>();
  return {
    ...actual,
    getNmsWhatsAppClient: () => (state.serverAvailable ? {} : null),
    isWhatsAppEnabledForTenant: () => Promise.resolve(state.orgEnabled),
    setWhatsAppEnabledForTenant: (
      _tx: unknown,
      _tenantId: string,
      enabled: boolean,
    ) => {
      state.orgEnabled = enabled;
      return Promise.resolve();
    },
  };
});

const { getWhatsAppSettingsHandler, updateWhatsAppSettingsHandler } =
  await import("./whatsapp-settings.js");

// ── Test app ──────────────────────────────────────────────────────────────────

function makeApp() {
  const app = new Hono<{ Variables: { auth: AuthContext } }>();
  app.get("/admin/whatsapp-settings", ...getWhatsAppSettingsHandler);
  app.put("/admin/whatsapp-settings", ...updateWhatsAppSettingsHandler);
  return app;
}

function put(body: unknown) {
  return makeApp().request("/admin/whatsapp-settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  mockAuth.roles = ["admin"];
  state.orgEnabled = true;
  state.serverAvailable = true;
  audit.written = [];
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("GET /admin/whatsapp-settings", () => {
  it("shows the organisation's switch and whether the server has WhatsApp", async () => {
    const res = await makeApp().request("/admin/whatsapp-settings");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: { enabled: true, serverAvailable: true },
    });
  });

  it("is admin only", async () => {
    mockAuth.roles = ["agent"];
    const res = await makeApp().request("/admin/whatsapp-settings");
    expect(res.status).toBe(403);
  });
});

describe("PUT /admin/whatsapp-settings", () => {
  it("turns WhatsApp off for the organisation and audits it", async () => {
    const res = await put({ enabled: false });
    expect(res.status).toBe(200);
    expect(state.orgEnabled).toBe(false);
    expect(audit.written).toHaveLength(1);
    expect(audit.written[0]).toMatchObject({
      tenantId: mockAuth.tenantId,
      actorId: mockAuth.userId,
      resourceType: "whatsapp_settings",
      beforeSnapshot: { enabled: true },
      afterSnapshot: { enabled: false },
      metadata: { type: "whatsapp.disabled", actorName: "Admin" },
    });
  });

  it("turns it back on", async () => {
    state.orgEnabled = false;
    const res = await put({ enabled: true });
    expect(res.status).toBe(200);
    expect(state.orgEnabled).toBe(true);
    expect(audit.written[0]).toMatchObject({
      metadata: { type: "whatsapp.enabled" },
    });
  });

  it("writes no audit entry when nothing changes", async () => {
    const res = await put({ enabled: true });
    expect(res.status).toBe(200);
    expect(audit.written).toHaveLength(0);
  });

  it("is admin only", async () => {
    mockAuth.roles = ["agent"];
    const res = await put({ enabled: false });
    expect(res.status).toBe(403);
    expect(state.orgEnabled).toBe(true);
  });

  it("refuses anything but a true/false switch", async () => {
    const res = await put({ enabled: "no" });
    expect(res.status).toBe(400);
  });
});
