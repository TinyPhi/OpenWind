import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { AuthContext } from "@platform/auth";
import type * as NotificationsModule from "@platform/notifications";

// ── Hoisted fixtures ──────────────────────────────────────────────────────────

const { mockAuth, state, nms, audit } = vi.hoisted(() => ({
  mockAuth: {
    tenantId: "11111111-1111-4111-8111-111111111111",
    userId: "386221886528290819",
    roles: ["agent"] as string[],
    email: "bob@example.com",
    displayName: "Bob Tester",
  },
  state: {
    available: true,
    // The organisation saved its NMS credentials (ADR-025 Decision 6).
    credentials: true,
    profilePhone: "+919876543210" as string | null,
    consent: {
      enabled: false,
      phone: null as string | null,
      updatedAt: null as string | null,
      policyVersion: undefined as string | null | undefined,
    },
    summary: null as Record<string, unknown> | null,
    orgEnabled: true,
  },
  nms: { optIn: vi.fn(), optOut: vi.fn() },
  audit: {
    written: [] as Array<Record<string, unknown>>,
    queries: [] as Array<Record<string, unknown>>,
    entries: [] as Array<Record<string, unknown>>,
  },
}));

// ── Mocks ─────────────────────────────────────────────────────────────────────

vi.mock("@platform/auth", () => ({
  requireAuth:
    () =>
    async (c: Context<{ Variables: { auth: AuthContext } }>, next: Next) => {
      c.set("auth", mockAuth as AuthContext);
      await next();
    },
  getUserById: () =>
    Promise.resolve(
      state.profilePhone === null
        ? { phone: undefined }
        : { phone: state.profilePhone },
    ),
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
  queryAuditLog: (_tx: unknown, query: Record<string, unknown>) => {
    audit.queries.push(query);
    return Promise.resolve({ entries: audit.entries, nextCursor: null });
  },
}));

vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@platform/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof NotificationsModule>();
  return {
    ...actual,
    isWhatsAppServerEnabled: () => state.available,
    loadWhatsAppSender: () =>
      Promise.resolve(
        state.available && state.credentials
          ? { client: nms, templates: {} }
          : null,
      ),
    getWhatsAppCredentialsMetadata: () =>
      Promise.resolve(
        state.credentials
          ? {
              provider: "nms",
              keySet: true,
              senderNumber: "+10000000001",
              templates: {},
              createdAt: "2026-12-01T00:00:00.000Z",
              updatedAt: "2026-12-01T00:00:00.000Z",
            }
          : null,
      ),
    getWhatsAppConsent: () => Promise.resolve({ ...state.consent }),
    setWhatsAppConsent: (
      _tx: unknown,
      _tenantId: string,
      _userId: string,
      value: typeof state.consent,
    ) => {
      state.consent = { ...value };
      return Promise.resolve();
    },
    getCommunicationPolicy: () =>
      Promise.resolve({ version: "2", text: "Policy text" }),
    getSummarySchedule: () => Promise.resolve(state.summary),
    isWhatsAppEnabledForTenant: () => Promise.resolve(state.orgEnabled),
    setSummarySchedule: (
      _tx: unknown,
      _tenantId: string,
      _userId: string,
      value: Record<string, unknown>,
    ) => {
      state.summary = { ...value };
      return Promise.resolve();
    },
  };
});

const { NmsError } = await import("@platform/notifications");
const {
  getWhatsAppPreferenceHandler,
  updateWhatsAppPreferenceHandler,
  agreeWhatsAppConsentHandler,
  updateWhatsAppSummaryHandler,
  getWhatsAppActivityHandler,
} = await import("./whatsapp.js");

// ── Test app ──────────────────────────────────────────────────────────────────

function makeApp() {
  const app = new Hono<{ Variables: { auth: AuthContext } }>();
  app.get("/preferences/whatsapp", ...getWhatsAppPreferenceHandler);
  app.put("/preferences/whatsapp", ...updateWhatsAppPreferenceHandler);
  app.post("/preferences/whatsapp/consent", ...agreeWhatsAppConsentHandler);
  app.put("/preferences/whatsapp/summary", ...updateWhatsAppSummaryHandler);
  app.get("/preferences/whatsapp/activity", ...getWhatsAppActivityHandler);
  return app;
}

function send(method: string, path: string, body: unknown) {
  return makeApp().request(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function put(body: unknown) {
  return send("PUT", "/preferences/whatsapp", body);
}

function agree(body: unknown = { agreed: true, policyVersion: "2" }) {
  return send("POST", "/preferences/whatsapp/consent", body);
}

const PHONE = "+919876543210";

beforeEach(() => {
  mockAuth.roles = ["agent"];
  mockAuth.displayName = "Bob Tester";
  state.available = true;
  state.credentials = true;
  state.profilePhone = PHONE;
  state.consent = {
    enabled: false,
    phone: null,
    updatedAt: null,
    policyVersion: undefined,
  };
  state.summary = null;
  state.orgEnabled = true;
  nms.optIn
    .mockReset()
    .mockResolvedValue({ phoneNumber: PHONE, optedIn: true });
  nms.optOut.mockReset().mockResolvedValue(undefined);
  audit.written = [];
  audit.queries = [];
  audit.entries = [];
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("GET /preferences/whatsapp", () => {
  it("asks a user who never agreed to accept the policy", async () => {
    const res = await makeApp().request("/preferences/whatsapp");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: {
        available: true,
        orgEnabled: true,
        enabled: false,
        profilePhone: PHONE,
        phone: null,
        updatedAt: null,
        senderNumber: "+10000000001",
        policy: { version: "2", text: "Policy text" },
        agreedPolicyVersion: null,
        consentRequired: true,
        summary: null,
        defaultSummaryCron: "0 10 * * 1",
        summaryTimezone: "UTC",
      },
    });
  });

  it("asks again when the policy has a new version", async () => {
    state.consent = {
      enabled: true,
      phone: PHONE,
      updatedAt: null,
      policyVersion: "1",
    };
    const body = (await (
      await makeApp().request("/preferences/whatsapp")
    ).json()) as { data: { consentRequired: boolean } };
    expect(body.data.consentRequired).toBe(true);
  });

  it("does not ask once the current policy is agreed", async () => {
    state.consent = {
      enabled: true,
      phone: PHONE,
      updatedAt: null,
      policyVersion: "2",
    };
    const body = (await (
      await makeApp().request("/preferences/whatsapp")
    ).json()) as { data: { consentRequired: boolean } };
    expect(body.data.consentRequired).toBe(false);
  });

  it("works for any signed-in user, not only admins", async () => {
    mockAuth.roles = [];
    const res = await makeApp().request("/preferences/whatsapp");
    expect(res.status).toBe(200);
  });

  it("reports not available (and off) when the server has WhatsApp off", async () => {
    state.available = false;
    state.consent = {
      enabled: true,
      phone: PHONE,
      updatedAt: null,
      policyVersion: "2",
    };
    const body = (await (
      await makeApp().request("/preferences/whatsapp")
    ).json()) as { data: { available: boolean; enabled: boolean } };
    expect(body.data).toMatchObject({
      available: false,
      enabled: false,
      consentRequired: false,
    });
  });
});

describe("when the organisation has no WhatsApp credentials saved", () => {
  beforeEach(() => {
    state.credentials = false;
  });

  it("is not available, shows no sender and asks for no consent", async () => {
    const body = (await (
      await makeApp().request("/preferences/whatsapp")
    ).json()) as { data: Record<string, unknown> };
    expect(body.data).toMatchObject({
      available: false,
      enabled: false,
      senderNumber: null,
      consentRequired: false,
    });
  });

  it("refuses to agree without calling NMS", async () => {
    const res = await agree();
    expect(res.status).toBe(409);
    expect(nms.optIn).not.toHaveBeenCalled();
  });
});

describe("when an admin turned WhatsApp off for the organisation", () => {
  beforeEach(() => {
    state.orgEnabled = false;
  });

  it("is not available and asks for no consent", async () => {
    const body = (await (
      await makeApp().request("/preferences/whatsapp")
    ).json()) as { data: Record<string, unknown> };
    expect(body.data).toMatchObject({
      available: false,
      orgEnabled: false,
      enabled: false,
      consentRequired: false,
    });
  });

  it.each([
    ["agreeing", () => agree()],
    ["turning on", () => put({ enabled: true })],
    [
      "saving a summary schedule",
      () =>
        send("PUT", "/preferences/whatsapp/summary", {
          frequency: "daily",
          time: "09:00",
        }),
    ],
  ])("refuses %s", async (_label, call) => {
    const res = await call();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: "WHATSAPP_DISABLED_BY_ORG",
    });
    expect(nms.optIn).not.toHaveBeenCalled();
    expect(state.summary).toBeNull();
  });
});

describe("POST /preferences/whatsapp/consent", () => {
  it("records the agreement, opts the profile number in, and turns alerts on", async () => {
    const res = await agree();
    expect(res.status).toBe(200);
    expect(nms.optIn).toHaveBeenCalledWith(PHONE);
    expect(state.consent).toMatchObject({
      enabled: true,
      phone: PHONE,
      policyVersion: "2",
    });
    expect(audit.written[0]).toMatchObject({
      afterSnapshot: { enabled: true, phone: PHONE, policyVersion: "2" },
      metadata: { type: "whatsapp_consent.agreed" },
    });
  });

  it("refuses without the agreed box ticked", async () => {
    const res = await agree({ agreed: false, policyVersion: "2" });
    expect(res.status).toBe(400);
    expect(audit.written).toHaveLength(0);
  });

  it("refuses an old policy version", async () => {
    const res = await agree({ agreed: true, policyVersion: "1" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: "WHATSAPP_POLICY_CHANGED",
    });
  });

  it("saves the agreement but leaves alerts off when NMS refuses the number", async () => {
    nms.optIn.mockRejectedValue(new NmsError("INVALID_PHONE_NUMBER", 422));
    const res = await agree();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      warning: "WHATSAPP_OPTIN_FAILED",
    });
    expect(state.consent).toMatchObject({ enabled: false, policyVersion: "2" });
  });

  it("saves the agreement when the profile has no number yet", async () => {
    state.profilePhone = null;
    const res = await agree();
    expect(res.status).toBe(200);
    expect(nms.optIn).not.toHaveBeenCalled();
    expect(state.consent).toMatchObject({ enabled: false, policyVersion: "2" });
  });

  it("does nothing when this version is already agreed", async () => {
    state.consent = {
      enabled: true,
      phone: PHONE,
      updatedAt: null,
      policyVersion: "2",
    };
    const res = await agree();
    expect(res.status).toBe(200);
    expect(audit.written).toHaveLength(0);
  });
});

describe("PUT /preferences/whatsapp/summary", () => {
  it("saves the user's own schedule", async () => {
    const res = await send("PUT", "/preferences/whatsapp/summary", {
      frequency: "weekly",
      time: "09:30",
      dayOfWeek: 1,
    });
    expect(res.status).toBe(200);
    expect(state.summary).toEqual({
      frequency: "weekly",
      time: "09:30",
      dayOfWeek: 1,
    });
  });

  it.each([
    { frequency: "daily", time: "09:15" },
    { frequency: "monthly", time: "09:00", dayOfMonth: 31 },
    { frequency: "hourly" },
  ])("refuses an invalid schedule %o", async (body) => {
    const res = await send("PUT", "/preferences/whatsapp/summary", body);
    expect(res.status).toBe(400);
    expect(state.summary).toBeNull();
  });
});

describe("PUT /preferences/whatsapp", () => {
  it("opts the profile number in at NMS, saves the user's consent, and audits it", async () => {
    const res = await put({ enabled: true });
    expect(res.status).toBe(200);
    expect(nms.optIn).toHaveBeenCalledWith(PHONE);
    expect(state.consent).toMatchObject({ enabled: true, phone: PHONE });
    expect(audit.written).toHaveLength(1);
    expect(audit.written[0]).toMatchObject({
      tenantId: mockAuth.tenantId,
      actorId: mockAuth.userId,
      resourceType: "whatsapp_consent",
      resourceId: mockAuth.tenantId,
      action: "updated",
      beforeSnapshot: { enabled: false, phone: null, policyVersion: null },
      afterSnapshot: { enabled: true, phone: PHONE, policyVersion: null },
      metadata: { type: "whatsapp_consent.enabled", actorName: "Bob Tester" },
    });
  });

  it("refuses to turn on when the profile has no number", async () => {
    state.profilePhone = null;
    const res = await put({ enabled: true });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: "WHATSAPP_PHONE_MISSING",
      message:
        "Your profile has no WhatsApp number yet. Ask your admin to add it.",
    });
    expect(nms.optIn).not.toHaveBeenCalled();
  });

  it("does not accept a number from the request — only the profile's", async () => {
    const res = await put({ enabled: true, phone: "+911111111111" });
    expect(res.status).toBe(400);
    expect(nms.optIn).not.toHaveBeenCalled();
  });

  it("saves nothing when NMS refuses the opt-in", async () => {
    nms.optIn.mockRejectedValue(new NmsError("INVALID_PHONE_NUMBER", 422));
    const res = await put({ enabled: true });
    expect(res.status).toBe(502);
    expect(state.consent.enabled).toBe(false);
    expect(audit.written).toHaveLength(0);
  });

  it("refuses when WhatsApp is not set up on the server", async () => {
    state.available = false;
    const res = await put({ enabled: true });
    expect(res.status).toBe(409);
  });

  it("refuses to turn off: the organisation manages consent", async () => {
    state.consent = {
      enabled: true,
      phone: PHONE,
      updatedAt: null,
      policyVersion: "2",
    };
    const res = await put({ enabled: false });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({
      error: "WHATSAPP_CONSENT_MANAGED",
    });
    expect(state.consent.enabled).toBe(true);
    expect(nms.optOut).not.toHaveBeenCalled();
  });

  it("moves consent to a new profile number when turned on again", async () => {
    state.consent = {
      enabled: true,
      phone: "+919000000001",
      updatedAt: null,
      policyVersion: "2",
    };
    const res = await put({ enabled: true });
    expect(res.status).toBe(200);
    expect(nms.optIn).toHaveBeenCalledWith(PHONE);
    expect(nms.optOut).toHaveBeenCalledWith("+919000000001");
    expect(audit.written[0]).toMatchObject({
      metadata: { type: "whatsapp_consent.number_changed" },
    });
  });

  it("does nothing when nothing changes", async () => {
    state.consent = {
      enabled: true,
      phone: PHONE,
      updatedAt: null,
      policyVersion: "2",
    };
    const res = await put({ enabled: true });
    expect(res.status).toBe(200);
    expect(nms.optIn).not.toHaveBeenCalled();
    expect(audit.written).toHaveLength(0);
  });
});

describe("GET /preferences/whatsapp/activity", () => {
  it("shows only the caller's own consent history", async () => {
    audit.entries = [
      {
        id: "a1",
        actorId: mockAuth.userId,
        createdAt: new Date("2026-10-28T10:42:00.000Z"),
        afterSnapshot: { enabled: true, phone: PHONE },
        metadata: { type: "whatsapp_consent.enabled" },
      },
    ];
    const res = await makeApp().request("/preferences/whatsapp/activity");
    expect(res.status).toBe(200);
    expect(audit.queries[0]).toMatchObject({
      resourceType: "whatsapp_consent",
      actorId: mockAuth.userId,
    });
    expect(await res.json()).toEqual({
      data: [
        {
          id: "a1",
          at: "2026-10-28T10:42:00.000Z",
          event: "enabled",
          phone: PHONE,
          policyVersion: null,
          actorId: mockAuth.userId,
          actorName: "Bob Tester",
        },
      ],
    });
  });

  it("uses the email when the login carries no name", async () => {
    mockAuth.displayName = mockAuth.userId;
    audit.entries = [
      {
        id: "a1",
        actorId: mockAuth.userId,
        createdAt: new Date("2026-10-28T10:42:00.000Z"),
        afterSnapshot: { enabled: true, phone: PHONE },
        metadata: { type: "whatsapp_consent.enabled" },
      },
    ];
    const body = (await (
      await makeApp().request("/preferences/whatsapp/activity")
    ).json()) as { data: Array<{ actorName: string }> };
    expect(body.data[0]?.actorName).toBe("bob@example.com");
  });
});
