import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { AuthContext } from "@platform/auth";
import type * as NotificationsModule from "@platform/notifications";
import { EncryptionNotConfiguredError } from "@platform/secrets";
import { handleError } from "../../middleware/error-handler.js";

// ── Hoisted fixtures ──────────────────────────────────────────────────────────

const { mockAuth, state, audit, logs } = vi.hoisted(() => ({
  mockAuth: {
    tenantId: "11111111-1111-4111-8111-111111111111",
    userId: "386221876596178947",
    roles: ["admin"] as string[],
    email: "admin@example.com",
    displayName: "Admin",
  },
  state: {
    orgEnabled: true,
    serverAvailable: true,
    credentials: null as null | {
      apiKey: string;
      senderNumber: string;
      templates: Record<string, unknown>;
      updatedBy: string;
    },
    encrypted: [] as Array<[string, string]>,
    encryptError: null as Error | null,
    // Users with WhatsApp on in this organisation.
    consents: 0,
  },
  audit: { written: [] as Array<Record<string, unknown>> },
  logs: [] as unknown[],
}));

// Built at runtime: obviously fake, never a credential-looking literal.
const FAKE_KEY = ["fake", "nms", "key", String(7)].join("-");
const sealed = (plain: string) => `sealed(${plain.length})`;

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
  logger: {
    info: (...args: unknown[]) => logs.push(args),
    warn: (...args: unknown[]) => logs.push(args),
    error: (...args: unknown[]) => logs.push(args),
  },
}));

vi.mock("@platform/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof NotificationsModule>();
  const metadata = () =>
    state.credentials === null
      ? null
      : {
          provider: "nms",
          keySet: true as const,
          senderNumber: state.credentials.senderNumber,
          templates: state.credentials.templates,
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-02T00:00:00.000Z",
        };
  return {
    ...actual,
    isWhatsAppServerEnabled: () => state.serverAvailable,
    isWhatsAppEnabledForTenant: () => Promise.resolve(state.orgEnabled),
    setWhatsAppEnabledForTenant: (
      _tx: unknown,
      _tenantId: string,
      enabled: boolean,
    ) => {
      state.orgEnabled = enabled;
      return Promise.resolve();
    },
    getWhatsAppCredentialsMetadata: () => Promise.resolve(metadata()),
    countWhatsAppConsents: () => Promise.resolve(state.consents),
    encryptWhatsAppApiKey: (tenantId: string, plain: string) => {
      if (state.encryptError) return Promise.reject(state.encryptError);
      state.encrypted.push([tenantId, plain]);
      return Promise.resolve(sealed(plain));
    },
    saveWhatsAppCredentials: (
      _tx: unknown,
      _tenantId: string,
      input: {
        apiKey?: string;
        senderNumber: string;
        templates: Record<string, unknown>;
        updatedBy: string;
      },
    ) => {
      if (state.credentials === null) {
        if (input.apiKey === undefined) {
          return Promise.reject(
            new actual.WhatsAppCredentialsError(
              "API_KEY_REQUIRED",
              "An API key is required the first time WhatsApp is set up",
            ),
          );
        }
        state.credentials = { ...input, apiKey: input.apiKey };
        return Promise.resolve("created");
      }
      state.credentials = {
        ...state.credentials,
        ...input,
        apiKey: input.apiKey ?? state.credentials.apiKey,
      };
      return Promise.resolve("updated");
    },
    removeWhatsAppCredentials: () => {
      const had = state.credentials !== null;
      state.credentials = null;
      return Promise.resolve(had);
    },
  };
});

const {
  getWhatsAppSettingsHandler,
  updateWhatsAppSettingsHandler,
  saveWhatsAppCredentialsHandler,
  removeWhatsAppCredentialsHandler,
} = await import("./whatsapp-settings.js");

// ── Test app ──────────────────────────────────────────────────────────────────

function makeApp() {
  const app = new Hono<{ Variables: { auth: AuthContext } }>();
  app.onError(handleError);
  app.get("/admin/whatsapp-settings", ...getWhatsAppSettingsHandler);
  app.put("/admin/whatsapp-settings", ...updateWhatsAppSettingsHandler);
  app.put(
    "/admin/whatsapp-settings/credentials",
    ...saveWhatsAppCredentialsHandler,
  );
  app.delete(
    "/admin/whatsapp-settings/credentials",
    ...removeWhatsAppCredentialsHandler,
  );
  return app;
}

function put(body: unknown, path = "/admin/whatsapp-settings") {
  return makeApp().request(path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function putCredentials(body: unknown) {
  return put(body, "/admin/whatsapp-settings/credentials");
}

function removeCredentials() {
  return makeApp().request("/admin/whatsapp-settings/credentials", {
    method: "DELETE",
  });
}

const TEMPLATES = {
  "ticket.assigned": {
    templateId: "ticket_assigned_v2",
    language: "en",
    variables: ["ticket.short_id", "ticket.severity"],
    button: "ticket.link",
  },
};

function saved(): void {
  state.credentials = {
    apiKey: sealed(FAKE_KEY),
    senderNumber: "+10000000001",
    templates: TEMPLATES,
    updatedBy: "someone",
  };
}

beforeEach(() => {
  mockAuth.roles = ["admin"];
  state.orgEnabled = true;
  state.serverAvailable = true;
  state.credentials = null;
  state.encrypted = [];
  state.encryptError = null;
  state.consents = 0;
  audit.written = [];
  logs.length = 0;
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("GET /admin/whatsapp-settings", () => {
  it("shows the switch, the server state and the saved settings without the key", async () => {
    saved();
    const res = await makeApp().request("/admin/whatsapp-settings");
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(JSON.parse(body)).toEqual({
      data: {
        enabled: true,
        serverAvailable: true,
        credentialsCanBeSaved: true,
        credentials: {
          provider: "nms",
          keySet: true,
          senderNumber: "+10000000001",
          templates: TEMPLATES,
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-02T00:00:00.000Z",
        },
      },
    });
    expect(body).not.toContain(FAKE_KEY);
    expect(body).not.toContain(sealed(FAKE_KEY));
  });

  it("is off, with no credentials, until credentials are saved", async () => {
    const res = await makeApp().request("/admin/whatsapp-settings");
    expect(await res.json()).toEqual({
      data: {
        enabled: false,
        serverAvailable: true,
        credentialsCanBeSaved: true,
        credentials: null,
      },
    });
  });

  it("is admin only", async () => {
    mockAuth.roles = ["agent"];
    const res = await makeApp().request("/admin/whatsapp-settings");
    expect(res.status).toBe(403);
  });
});

describe("PUT /admin/whatsapp-settings", () => {
  beforeEach(saved);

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

  it("cannot turn it on before credentials are saved", async () => {
    state.credentials = null;
    state.orgEnabled = false;
    const res = await put({ enabled: true });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: "WHATSAPP_CREDENTIALS_REQUIRED",
    });
    expect(state.orgEnabled).toBe(false);
    expect(audit.written).toHaveLength(0);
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

describe("PUT /admin/whatsapp-settings/credentials", () => {
  const body = {
    apiKey: FAKE_KEY,
    senderNumber: "+10000000001",
    templates: TEMPLATES,
  };

  it("saves the first credentials encrypted for this tenant, leaves WhatsApp off, and audits without the key", async () => {
    const res = await putCredentials(body);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(FAKE_KEY);
    expect(JSON.parse(text).data).toMatchObject({
      enabled: false,
      credentials: { keySet: true, senderNumber: "+10000000001" },
    });

    expect(state.encrypted).toEqual([[mockAuth.tenantId, FAKE_KEY]]);
    expect(state.credentials?.apiKey).toBe(sealed(FAKE_KEY));
    expect(state.credentials?.updatedBy).toBe(mockAuth.userId);
    expect(state.orgEnabled).toBe(false);

    expect(audit.written).toHaveLength(2);
    expect(audit.written[0]).toMatchObject({
      resourceType: "whatsapp_credentials",
      action: "created",
      beforeSnapshot: null,
      afterSnapshot: {
        provider: "nms",
        keySet: true,
        senderNumber: "+10000000001",
        templateAlerts: ["ticket.assigned"],
      },
      metadata: { type: "whatsapp.credentials.created", keyChanged: true },
    });
    expect(audit.written[1]).toMatchObject({
      resourceType: "whatsapp_settings",
      afterSnapshot: { enabled: false },
      metadata: { reason: "credentials.created" },
    });
    const logged = JSON.stringify([audit.written, logs]);
    expect(logged).not.toContain(FAKE_KEY);
    expect(logged).not.toContain(sealed(FAKE_KEY));
  });

  it("replaces sender and templates and keeps the key when none is sent", async () => {
    saved();
    const res = await putCredentials({
      senderNumber: "+10000000002",
      templates: {},
    });
    expect(res.status).toBe(200);
    expect(state.encrypted).toEqual([]);
    expect(state.credentials).toMatchObject({
      apiKey: sealed(FAKE_KEY),
      senderNumber: "+10000000002",
    });
    expect(state.orgEnabled).toBe(true);
    expect(audit.written).toHaveLength(1);
    expect(audit.written[0]).toMatchObject({
      action: "updated",
      beforeSnapshot: { senderNumber: "+10000000001" },
      afterSnapshot: { senderNumber: "+10000000002", templateAlerts: [] },
      metadata: { keyChanged: false },
    });
  });

  it("saves nothing, and keeps an earlier key, when the server cannot encrypt (#1764)", async () => {
    saved();
    const before = state.credentials;
    state.encryptError = new EncryptionNotConfiguredError();

    const res = await putCredentials(body);

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: "ENCRYPTION_NOT_CONFIGURED",
    });
    expect(state.credentials).toBe(before);
    expect(audit.written).toHaveLength(0);
    expect(JSON.stringify(logs)).not.toContain(FAKE_KEY);
  });

  it("refuses a first save without a key", async () => {
    const res = await putCredentials({
      senderNumber: "+10000000001",
      templates: {},
    });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: "API_KEY_REQUIRED" });
    expect(audit.written).toHaveLength(0);
  });

  it.each([
    ["a sender number that is not E.164", { ...body, senderNumber: "12345" }],
    [
      "an unknown alert",
      {
        ...body,
        templates: { "ticket.closed": { templateId: "x", language: "en" } },
      },
    ],
    [
      "a value the alert does not have",
      {
        ...body,
        templates: {
          "ticket.sla": {
            templateId: "x",
            language: "en",
            variables: ["summary.open"],
          },
        },
      },
    ],
    ["a base URL (server config only)", { ...body, baseUrl: "https://x.test" }],
  ])("refuses %s", async (_label, invalid) => {
    const res = await putCredentials(invalid);
    expect(res.status).toBe(400);
    expect(state.encrypted).toEqual([]);
    expect(state.credentials).toBeNull();
  });

  it("is admin only", async () => {
    mockAuth.roles = ["agent"];
    const res = await putCredentials(body);
    expect(res.status).toBe(403);
    expect(state.encrypted).toEqual([]);
  });
});

describe("PUT /admin/whatsapp-settings/credentials while users have WhatsApp on (#1407)", () => {
  const settings = { senderNumber: "+10000000001", templates: TEMPLATES };
  const withKey = { ...settings, apiKey: FAKE_KEY };

  async function consentsBeforeKey(body: unknown): Promise<unknown> {
    const res = await putCredentials(body);
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as { data: Record<string, unknown> };
    // The settings are still answered as before, beside the count.
    expect(data).toMatchObject({
      serverAvailable: true,
      credentialsCanBeSaved: true,
      credentials: { keySet: true, senderNumber: "+10000000001" },
    });
    return data["consentsBeforeKey"];
  }

  it("says how many when the key is replaced", async () => {
    saved();
    state.consents = 3;
    expect(await consentsBeforeKey(withKey)).toBe(3);
  });

  it("says how many when the credentials are removed and added again", async () => {
    saved();
    state.consents = 2;
    expect((await removeCredentials()).status).toBe(200);
    expect(await consentsBeforeKey(withKey)).toBe(2);
  });

  it("is 0 when only the sender or templates change", async () => {
    saved();
    state.consents = 3;
    expect(await consentsBeforeKey(settings)).toBe(0);
  });

  it("is 0 when nobody has WhatsApp on", async () => {
    saved();
    expect(await consentsBeforeKey(withKey)).toBe(0);
  });
});

describe("DELETE /admin/whatsapp-settings/credentials", () => {
  it("removes them, turns WhatsApp off and audits both", async () => {
    saved();
    const res = await removeCredentials();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: {
        enabled: false,
        serverAvailable: true,
        credentialsCanBeSaved: true,
        credentials: null,
      },
    });
    expect(state.credentials).toBeNull();
    expect(state.orgEnabled).toBe(false);
    expect(audit.written.map((e) => e["resourceType"])).toEqual([
      "whatsapp_credentials",
      "whatsapp_settings",
    ]);
    expect(audit.written[0]).toMatchObject({
      action: "deleted",
      afterSnapshot: null,
    });
  });

  it("is 404 when nothing is saved", async () => {
    const res = await removeCredentials();
    expect(res.status).toBe(404);
    expect(audit.written).toHaveLength(0);
  });

  it("is admin only", async () => {
    saved();
    mockAuth.roles = ["agent"];
    const res = await removeCredentials();
    expect(res.status).toBe(403);
    expect(state.credentials).not.toBeNull();
  });
});
