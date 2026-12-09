import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { AuthContext } from "@platform/auth";
import type * as NotificationsModule from "@platform/notifications";

const { mockAuth, state, audit } = vi.hoisted(() => ({
  mockAuth: {
    tenantId: "11111111-1111-4111-8111-111111111111",
    userId: "386221876596178947",
    roles: ["admin"] as string[],
    email: "admin@example.com",
    displayName: "Admin",
  },
  state: { config: {} as Record<string, unknown> },
  audit: { written: [] as Array<Record<string, unknown>> },
}));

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

// The stored value goes through the real parser, so the default is the
// package's own (off), not one this test assumes.
vi.mock("@platform/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof NotificationsModule>();
  return {
    ...actual,
    isWhatsAppTicketNameEnabled: () =>
      Promise.resolve(actual.parseWhatsAppTicketNameEnabled(state.config)),
    setWhatsAppTicketNameEnabled: (
      _tx: unknown,
      _tenantId: string,
      enabled: boolean,
    ) => {
      state.config = {
        ...state.config,
        [actual.WHATSAPP_TICKET_NAME_CONFIG_KEY]: enabled,
      };
      return Promise.resolve();
    },
  };
});

const { getWhatsAppTicketNameHandler, updateWhatsAppTicketNameHandler } =
  await import("./whatsapp-ticket-name.js");

const PATH = "/admin/whatsapp-settings/ticket-name";

function makeApp() {
  const app = new Hono<{ Variables: { auth: AuthContext } }>();
  app.get(PATH, ...getWhatsAppTicketNameHandler);
  app.put(PATH, ...updateWhatsAppTicketNameHandler);
  return app;
}

function put(body: unknown) {
  return makeApp().request(PATH, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  mockAuth.roles = ["admin"];
  state.config = {};
  audit.written = [];
});

describe("GET /admin/whatsapp-settings/ticket-name (ADR-025 OQ-5)", () => {
  it("is off by default", async () => {
    const res = await makeApp().request(PATH);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { enabled: false } });
  });

  it("is admin only", async () => {
    mockAuth.roles = ["agent"];
    expect((await makeApp().request(PATH)).status).toBe(403);
  });
});

describe("PUT /admin/whatsapp-settings/ticket-name", () => {
  it("turns the ticket name on and audits it", async () => {
    const res = await put({ enabled: true });
    expect(res.status).toBe(200);
    expect(state.config).toEqual({ whatsapp_ticket_name: true });
    expect(audit.written).toHaveLength(1);
    expect(audit.written[0]).toMatchObject({
      resourceType: "whatsapp_settings",
      beforeSnapshot: { ticketName: false },
      afterSnapshot: { ticketName: true },
      metadata: { type: "whatsapp.ticket_name_on", actorName: "Admin" },
    });
  });

  it("writes no audit entry when nothing changes", async () => {
    const res = await put({ enabled: false });
    expect(res.status).toBe(200);
    expect(audit.written).toHaveLength(0);
  });

  it("is admin only", async () => {
    mockAuth.roles = ["agent"];
    const res = await put({ enabled: true });
    expect(res.status).toBe(403);
    expect(state.config).toEqual({});
  });

  it("refuses anything but true/false", async () => {
    expect((await put({ enabled: "yes" })).status).toBe(400);
  });
});
