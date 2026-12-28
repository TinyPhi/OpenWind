import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { AuthContext } from "@platform/auth";

let mockAuth: AuthContext;
let storedSetting: {
  defaultTimezone: string | null;
  lineItemsEnabled?: boolean;
} | null = null;
let lastInsertedValues: Record<string, unknown> | null = null;
const mockAudit = vi.fn();

vi.mock("@platform/auth", () => ({
  requireAuth: () => async (c: Context, next: Next) => {
    c.set("auth", mockAuth);
    await next();
  },
  requireRole:
    (...allowedRoles: string[]) =>
    async (c: Context, next: Next) => {
      const auth = c.get("auth") as AuthContext;
      const hasRole = auth.roles.some((r) => allowedRoles.includes(r));
      if (!hasRole) {
        return c.json({ error: "FORBIDDEN", message: "Forbidden" }, 403);
      }
      await next();
    },
}));

vi.mock("@platform/db", () => ({
  tenantSettings: {
    tenantId: "tenant_id",
    defaultTimezone: "default_timezone",
    lineItemsEnabled: "line_items_enabled",
  },
  withTenantContext: (_tenantId: string, fn: (tx: unknown) => unknown) => {
    const tx = {
      select: () => tx,
      from: () => tx,
      where: () => tx,
      for: () => tx,
      limit: () => Promise.resolve(storedSetting ? [storedSetting] : []),
      insert: () => tx,
      values: (val: { defaultTimezone: string | null }) => {
        lastInsertedValues = val as Record<string, unknown>;
        // As the upsert does: the named columns change, the rest keep their value or default.
        storedSetting = {
          defaultTimezone: null,
          memberDetailsVisible: true,
          ...storedSetting,
          ...val,
        };
        return tx;
      },
      onConflictDoUpdate: () => tx,
      returning: () => Promise.resolve([storedSetting]),
    };
    return fn(tx);
  },
}));

vi.mock("@platform/audit", () => ({
  writeAuditEntry: (...args: unknown[]) => mockAudit(...args),
}));

const {
  canonicalizeTimezone,
  getTenantSettingsHandler,
  updateTenantSettingsHandler,
} = await import("./tenant-settings.js");

function makeApp() {
  const app = new Hono<{ Variables: { auth: AuthContext } }>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  app.get("/admin/tenant-settings", ...(getTenantSettingsHandler as any));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  app.patch("/admin/tenant-settings", ...(updateTenantSettingsHandler as any));
  return app;
}

beforeEach(() => {
  vi.clearAllMocks();
  storedSetting = null;
  lastInsertedValues = null;
  mockAuth = {
    tenantId: "t-1",
    userId: "u-admin",
    roles: ["admin"],
    email: "admin@example.com",
  };
});

describe("GET /admin/tenant-settings", () => {
  it("returns null defaultTimezone when no row exists", async () => {
    const res = await makeApp().request("/admin/tenant-settings");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: {
        defaultTimezone: null,
        memberDetailsVisible: true,
        capabilities: { lineItems: false },
      },
    });
  });

  it("reports a capability as on for a tenant platform staff switched it on for", async () => {
    storedSetting = { defaultTimezone: null, lineItemsEnabled: true };
    const res = await makeApp().request("/admin/tenant-settings");
    expect(await res.json()).toEqual({
      data: {
        defaultTimezone: null,
        memberDetailsVisible: true,
        capabilities: { lineItems: true },
      },
    });
  });

  it("returns stored timezone when present", async () => {
    storedSetting = { defaultTimezone: "Europe/Berlin" };
    const res = await makeApp().request("/admin/tenant-settings");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: {
        defaultTimezone: "Europe/Berlin",
        memberDetailsVisible: true,
        capabilities: { lineItems: false },
      },
    });
  });

  it("is accessible by agents and users (read-only org baseline)", async () => {
    mockAuth.roles = ["agent"];
    storedSetting = { defaultTimezone: "Asia/Kolkata" };
    const res = await makeApp().request("/admin/tenant-settings");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: {
        defaultTimezone: "Asia/Kolkata",
        memberDetailsVisible: true,
        capabilities: { lineItems: false },
      },
    });
  });
});

describe("PATCH /admin/tenant-settings", () => {
  it("never writes a capability, even when a tenant admin sends one", async () => {
    storedSetting = { defaultTimezone: null, lineItemsEnabled: false };
    const res = await makeApp().request("/admin/tenant-settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        defaultTimezone: "Europe/Paris",
        lineItems: true,
        capabilities: { lineItems: true },
        lineItemsEnabled: true,
      }),
    });

    expect(res.status).toBe(200);
    expect(lastInsertedValues).not.toBeNull();
    expect(lastInsertedValues).not.toHaveProperty("lineItemsEnabled");
    expect(lastInsertedValues).not.toHaveProperty("capabilities");
  });

  it("updates timezone and records audit log", async () => {
    storedSetting = { defaultTimezone: null };
    const res = await makeApp().request("/admin/tenant-settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ defaultTimezone: "America/New_York" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: { defaultTimezone: "America/New_York", memberDetailsVisible: true },
    });
    expect(mockAudit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        tenantId: "t-1",
        actorId: "u-admin",
        action: "updated",
        resourceType: "tenant_settings",
        beforeSnapshot: {
          defaultTimezone: null,
          memberDetailsVisible: true,
        },
        afterSnapshot: {
          defaultTimezone: "America/New_York",
          memberDetailsVisible: true,
        },
      }),
    );
  });

  it("allows setting timezone back to null", async () => {
    storedSetting = { defaultTimezone: "Europe/Paris" };
    const res = await makeApp().request("/admin/tenant-settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ defaultTimezone: null }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: { defaultTimezone: null, memberDetailsVisible: true },
    });
  });

  it("refuses non-admin callers with 403", async () => {
    mockAuth.roles = ["agent"];
    const res = await makeApp().request("/admin/tenant-settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ defaultTimezone: "UTC" }),
    });

    expect(res.status).toBe(403);
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it("refuses invalid IANA timezone with 400", async () => {
    const res = await makeApp().request("/admin/tenant-settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ defaultTimezone: "Invalid/Fake_Zone" }),
    });

    expect(res.status).toBe(400);
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it("canonicalizes valid non-canonical timezone identifiers", async () => {
    storedSetting = { defaultTimezone: null };
    const res = await makeApp().request("/admin/tenant-settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ defaultTimezone: "utc" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: { defaultTimezone: "UTC", memberDetailsVisible: true },
    });
  });

  it("preserves standard IANA names for Asia/Kolkata and Europe/Kyiv without legacy aliases (#1158 G1)", async () => {
    for (const tz of [
      "Asia/Kolkata",
      "Europe/Kyiv",
      "Asia/Ho_Chi_Minh",
      "Asia/Kathmandu",
    ]) {
      storedSetting = { defaultTimezone: null };
      const res = await makeApp().request("/admin/tenant-settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ defaultTimezone: tz }),
      });

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        data: { defaultTimezone: tz, memberDetailsVisible: true },
      });
    }
  });

  it.each([
    "America/Port-au-Prince",
    "Africa/Dar_es_Salaam",
    "Antarctica/McMurdo",
    "Antarctica/DumontDUrville",
    "Europe/Isle_of_Man",
  ])("keeps the spelling of %s, whatever case it is sent in", async (zone) => {
    for (const sent of [zone, zone.toLowerCase(), zone.toUpperCase()]) {
      storedSetting = { defaultTimezone: null };
      const res = await makeApp().request("/admin/tenant-settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ defaultTimezone: sent }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        data: { defaultTimezone: zone },
      });
    }
  });

  it("never swaps a zone's name for another one", () => {
    const names = [
      ...Intl.supportedValuesOf("timeZone"),
      "Asia/Kolkata",
      "Asia/Calcutta",
      "Europe/Kyiv",
      "America/Argentina/Buenos_Aires",
    ];
    expect(names.map((n) => canonicalizeTimezone(n.toLowerCase()))).toEqual(
      names,
    );
  });

  it("rejects inverted Etc/GMT timezone identifiers", async () => {
    const res = await makeApp().request("/admin/tenant-settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ defaultTimezone: "Etc/GMT+5" }),
    });

    expect(res.status).toBe(400);
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it("skips writing audit entry on no-op save", async () => {
    storedSetting = { defaultTimezone: "Europe/Berlin" };
    const res = await makeApp().request("/admin/tenant-settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ defaultTimezone: "Europe/Berlin" }),
    });

    expect(res.status).toBe(200);
    expect(mockAudit).not.toHaveBeenCalled();
  });
});
