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
      declinedPolicyVersion: undefined as string | null | undefined,
    },
    summary: null as Record<string, unknown> | null,
    orgEnabled: true,
    // One entry per profile read: true = asked Zitadel fresh, false = cache allowed.
    profileReads: [] as boolean[],
    // Set by a test: the consent another request saves before this one locks.
    changedBeforeLock: null as null | {
      enabled: boolean;
      phone: string | null;
      updatedAt: string | null;
      policyVersion: string | null | undefined;
      declinedPolicyVersion: string | null | undefined;
    },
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
  getUserById: (_userId: string, options: { fresh?: boolean } = {}) => {
    state.profileReads.push(options.fresh === true);
    return Promise.resolve(
      state.profilePhone === null
        ? { phone: undefined }
        : { phone: state.profilePhone },
    );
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
    getWhatsAppConsent: (
      _tx: unknown,
      _tenantId: string,
      _userId: string,
      options: { forUpdate?: boolean } = {},
    ) => {
      // A change by the same user that lands between the first read and the
      // lock (two tabs, a double click): the locked read sees it.
      if (options.forUpdate && state.changedBeforeLock !== null) {
        state.consent = { ...state.changedBeforeLock };
        state.changedBeforeLock = null;
      }
      return Promise.resolve({ ...state.consent });
    },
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
    declinedPolicyVersion: undefined,
  };
  state.summary = null;
  state.orgEnabled = true;
  state.profileReads = [];
  state.changedBeforeLock = null;
  nms.optIn
    .mockReset()
    .mockResolvedValue({ phoneNumber: PHONE, optedIn: true });
  nms.optOut.mockReset().mockResolvedValue(undefined);
  audit.written = [];
  audit.queries = [];
  audit.entries = [];
});

// ── Tests ─────────────────────────────────────────────────────────────────────

const MASKED = "+91******3210";
const OLD_PHONE = "+919000000001";

function consent(patch: Partial<typeof state.consent>): typeof state.consent {
  return {
    enabled: false,
    phone: null,
    updatedAt: null,
    policyVersion: undefined,
    declinedPolicyVersion: undefined,
    ...patch,
  };
}

async function getPref(): Promise<Record<string, unknown>> {
  const body = (await (
    await makeApp().request("/preferences/whatsapp")
  ).json()) as { data: Record<string, unknown> };
  return body.data;
}

/** ADR-025 Decision 4: audit entries never hold a full number. */
function expectNoFullNumberInAudit(): void {
  const written = JSON.stringify(audit.written);
  expect(written).not.toContain(PHONE);
  expect(written).not.toContain(OLD_PHONE);
}

describe("profile number read (ADR-025 step 5: short cache)", () => {
  it("lets opening the page use the cached profile, never a fresh Zitadel read", async () => {
    await getPref();
    expect(state.profileReads).toEqual([false]);
  });

  it("reads the number fresh when the user agrees", async () => {
    expect((await agree()).status).toBe(200);
    expect(state.profileReads).toEqual([true]);
  });

  it("reads the number fresh when the user turns alerts on", async () => {
    state.consent = consent({ policyVersion: "2" });
    expect((await put({ enabled: true, policyVersion: "2" })).status).toBe(200);
    expect(state.profileReads).toEqual([true]);
  });

  it("lets No thanks use the cached profile", async () => {
    await agree({ agreed: false, policyVersion: "2" });
    expect(state.profileReads).toEqual([false]);
  });
});

describe("GET /preferences/whatsapp", () => {
  it("asks a user who never answered to accept the policy", async () => {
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
        declinedPolicyVersion: null,
        consentRequired: true,
        consentStored: false,
        optOutAvailable: true,
        summary: null,
        defaultSummaryCron: "0 10 * * 1",
        summaryTimezone: "UTC",
      },
    });
  });

  it("asks again, and shows alerts off, when the policy has a new version", async () => {
    state.consent = consent({
      enabled: true,
      phone: PHONE,
      policyVersion: "1",
    });
    expect(await getPref()).toMatchObject({
      consentRequired: true,
      enabled: false,
      phone: null,
    });
  });

  it("does not ask once the current policy is agreed", async () => {
    state.consent = consent({
      enabled: true,
      phone: PHONE,
      policyVersion: "2",
    });
    expect(await getPref()).toMatchObject({
      consentRequired: false,
      enabled: true,
    });
  });

  it("does not ask again after No thanks to the current version", async () => {
    state.consent = consent({ declinedPolicyVersion: "2" });
    expect(await getPref()).toMatchObject({
      consentRequired: false,
      declinedPolicyVersion: "2",
    });
  });

  it("asks again after No thanks to an older version", async () => {
    state.consent = consent({ declinedPolicyVersion: "1" });
    expect(await getPref()).toMatchObject({ consentRequired: true });
  });

  it("does not ask while the profile has no number to agree for", async () => {
    state.profilePhone = null;
    expect(await getPref()).toMatchObject({ consentRequired: false });
  });

  it("does not ask again after the user withdrew under the current version", async () => {
    state.consent = consent({ policyVersion: "2" });
    expect(await getPref()).toMatchObject({
      consentRequired: false,
      enabled: false,
    });
  });

  it("works for any signed-in user, not only admins", async () => {
    mockAuth.roles = [];
    const res = await makeApp().request("/preferences/whatsapp");
    expect(res.status).toBe(200);
  });

  it("reports not available (and off) when the server has WhatsApp off", async () => {
    state.available = false;
    state.consent = consent({
      enabled: true,
      phone: PHONE,
      policyVersion: "2",
    });
    expect(await getPref()).toMatchObject({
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

  it("still reports a stored consent, so Settings can offer to withdraw it", async () => {
    state.consent = consent({
      enabled: true,
      phone: PHONE,
      policyVersion: "2",
    });
    expect(await getPref()).toMatchObject({
      available: false,
      enabled: false,
      consentStored: true,
    });
  });

  it("says a withdrawal cannot reach NMS, so Settings does not promise an opt-out", async () => {
    expect(await getPref()).toMatchObject({ optOutAvailable: false });
  });
});

describe("when WhatsApp is off on the server", () => {
  it("says a withdrawal cannot reach NMS", async () => {
    state.available = false;
    expect(await getPref()).toMatchObject({ optOutAvailable: false });
  });
});

describe("when an admin turned WhatsApp off for the organisation", () => {
  beforeEach(() => {
    state.orgEnabled = false;
  });

  it("is not available and asks for no consent", async () => {
    expect(await getPref()).toMatchObject({
      available: false,
      orgEnabled: false,
      enabled: false,
      consentRequired: false,
    });
  });

  it.each([
    ["agreeing", () => agree()],
    ["turning on", () => put({ enabled: true, policyVersion: "2" })],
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

  it("still lets a user withdraw (OQ-1 (a))", async () => {
    state.consent = consent({
      enabled: true,
      phone: PHONE,
      policyVersion: "2",
    });
    const res = await put({ enabled: false });
    expect(res.status).toBe(200);
    expect(state.consent).toMatchObject({ enabled: false, phone: null });
    expect(nms.optOut).toHaveBeenCalledWith(PHONE);
  });

  it("reports the stored consent apart from available, until the user withdraws", async () => {
    state.consent = consent({
      enabled: true,
      phone: PHONE,
      policyVersion: "2",
    });
    expect(await getPref()).toMatchObject({
      available: false,
      enabled: false,
      consentStored: true,
    });
    const res = await put({ enabled: false });
    const body = (await res.json()) as { data: Record<string, unknown> };
    expect(body.data).toMatchObject({ consentStored: false });
    expect(await getPref()).toMatchObject({ consentStored: false });
  });

  it("reports no stored consent for a user who never agreed", async () => {
    expect(await getPref()).toMatchObject({ consentStored: false });
  });

  it("says a withdrawal still reaches NMS: the organisation's key is kept", async () => {
    expect(await getPref()).toMatchObject({ optOutAvailable: true });
  });
});

describe("POST /preferences/whatsapp/consent — I agree", () => {
  it("opts the profile number in, then records the agreement with alerts on", async () => {
    const res = await agree();
    expect(res.status).toBe(200);
    expect(nms.optIn).toHaveBeenCalledWith(PHONE);
    expect(state.consent).toMatchObject({
      enabled: true,
      phone: PHONE,
      policyVersion: "2",
      declinedPolicyVersion: null,
    });
    expect(audit.written[0]).toMatchObject({
      afterSnapshot: { enabled: true, phone: MASKED, policyVersion: "2" },
      metadata: { type: "whatsapp_consent.agreed" },
    });
    expectNoFullNumberInAudit();
  });

  it("refuses an old policy version", async () => {
    const res = await agree({ agreed: true, policyVersion: "1" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: "WHATSAPP_POLICY_CHANGED",
    });
    expect(audit.written).toHaveLength(0);
  });

  it("saves nothing when NMS refuses the number", async () => {
    nms.optIn.mockRejectedValue(new NmsError("INVALID_PHONE_NUMBER", 422));
    const res = await agree();
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({
      error: "WHATSAPP_OPTIN_FAILED",
      code: "INVALID_PHONE_NUMBER",
    });
    expect(state.consent.policyVersion).toBeUndefined();
    expect(state.consent.enabled).toBe(false);
    expect(audit.written).toHaveLength(0);
    // Still asked, so the user can try again or say No thanks.
    expect(await getPref()).toMatchObject({ consentRequired: true });
  });

  it("saves nothing when NMS answers that the number is not opted in", async () => {
    nms.optIn.mockResolvedValue({ phoneNumber: PHONE, optedIn: false });
    const res = await agree();
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({
      error: "WHATSAPP_OPTIN_FAILED",
      code: "NOT_OPTED_IN",
    });
    expect(state.consent.enabled).toBe(false);
    expect(audit.written).toHaveLength(0);
  });

  it("saves nothing when the profile has no number yet", async () => {
    state.profilePhone = null;
    const res = await agree();
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "WHATSAPP_PHONE_MISSING" });
    expect(nms.optIn).not.toHaveBeenCalled();
    expect(audit.written).toHaveLength(0);
  });

  it("refuses when WhatsApp is not set up on the server", async () => {
    state.available = false;
    const res = await agree();
    expect(res.status).toBe(409);
    expect(audit.written).toHaveLength(0);
  });

  it("does nothing when this version is already agreed for this number", async () => {
    state.consent = consent({
      enabled: true,
      phone: PHONE,
      policyVersion: "2",
    });
    const res = await agree();
    expect(res.status).toBe(200);
    expect(nms.optIn).not.toHaveBeenCalled();
    expect(audit.written).toHaveLength(0);
  });

  it("opts the old number out when agreeing a new version on a new number", async () => {
    state.consent = consent({
      enabled: true,
      phone: OLD_PHONE,
      policyVersion: "1",
    });
    const res = await agree();
    expect(res.status).toBe(200);
    expect(nms.optIn).toHaveBeenCalledWith(PHONE);
    expect(nms.optOut).toHaveBeenCalledWith(OLD_PHONE);
    expectNoFullNumberInAudit();
  });
});

describe("POST /preferences/whatsapp/consent — No thanks", () => {
  const noThanks = () => agree({ agreed: false, policyVersion: "2" });

  it("records the refusal for this version without calling NMS", async () => {
    const res = await noThanks();
    expect(res.status).toBe(200);
    expect(nms.optIn).not.toHaveBeenCalled();
    expect(nms.optOut).not.toHaveBeenCalled();
    expect(state.consent).toMatchObject({
      enabled: false,
      phone: null,
      declinedPolicyVersion: "2",
    });
    expect(audit.written[0]).toMatchObject({
      afterSnapshot: { enabled: false, declinedPolicyVersion: "2" },
      metadata: { type: "whatsapp_consent.declined" },
    });
    expect(
      ((await res.json()) as { data: Record<string, unknown> }).data,
    ).toMatchObject({ consentRequired: false, enabled: false });
  });

  it("is not asked again for the same version", async () => {
    await noThanks();
    expect(await getPref()).toMatchObject({ consentRequired: false });
    // A second No thanks writes nothing new.
    await noThanks();
    expect(audit.written).toHaveLength(1);
  });

  it("is allowed even when WhatsApp is not set up on the server", async () => {
    state.available = false;
    const res = await noThanks();
    expect(res.status).toBe(200);
    expect(state.consent.declinedPolicyVersion).toBe("2");
  });

  it("turns alerts off and opts the number out when they were on under an older version", async () => {
    state.consent = consent({
      enabled: true,
      phone: PHONE,
      policyVersion: "1",
    });
    const res = await noThanks();
    expect(res.status).toBe(200);
    expect(state.consent).toMatchObject({
      enabled: false,
      phone: null,
      policyVersion: "1",
      declinedPolicyVersion: "2",
    });
    expect(nms.optOut).toHaveBeenCalledWith(PHONE);
    expectNoFullNumberInAudit();
  });

  it("refuses an old policy version", async () => {
    const res = await agree({ agreed: false, policyVersion: "1" });
    expect(res.status).toBe(409);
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

describe("PUT /preferences/whatsapp — turn on", () => {
  it("turns alerts on again for a user who agreed to this version, and audits it masked", async () => {
    state.consent = consent({ policyVersion: "2" });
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
      beforeSnapshot: { enabled: false, phone: null, policyVersion: "2" },
      afterSnapshot: { enabled: true, phone: MASKED, policyVersion: "2" },
      metadata: { type: "whatsapp_consent.enabled", actorName: "Bob Tester" },
    });
    expectNoFullNumberInAudit();
  });

  it("asks for the policy when the user has not agreed to this version", async () => {
    state.consent = consent({ declinedPolicyVersion: "2" });
    const res = await put({ enabled: true });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: "WHATSAPP_CONSENT_REQUIRED",
    });
    expect(nms.optIn).not.toHaveBeenCalled();
  });

  it("turns on after No thanks when the user agrees to the version shown", async () => {
    state.consent = consent({ declinedPolicyVersion: "2" });
    const res = await put({ enabled: true, policyVersion: "2" });
    expect(res.status).toBe(200);
    expect(state.consent).toMatchObject({
      enabled: true,
      phone: PHONE,
      policyVersion: "2",
      declinedPolicyVersion: null,
    });
    expect(audit.written[0]).toMatchObject({
      metadata: { type: "whatsapp_consent.agreed" },
    });
  });

  it("refuses an old policy version", async () => {
    const res = await put({ enabled: true, policyVersion: "1" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: "WHATSAPP_POLICY_CHANGED",
    });
  });

  it("refuses to turn on when the profile has no number", async () => {
    state.profilePhone = null;
    state.consent = consent({ policyVersion: "2" });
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
    state.consent = consent({ policyVersion: "2" });
    nms.optIn.mockRejectedValue(new NmsError("INVALID_PHONE_NUMBER", 422));
    const res = await put({ enabled: true });
    expect(res.status).toBe(502);
    expect(state.consent.enabled).toBe(false);
    expect(audit.written).toHaveLength(0);
  });

  it("saves nothing when NMS answers that the number is not opted in", async () => {
    state.consent = consent({ policyVersion: "2" });
    nms.optIn.mockResolvedValue({ phoneNumber: PHONE, optedIn: false });
    const res = await put({ enabled: true });
    expect(res.status).toBe(502);
    expect(state.consent.enabled).toBe(false);
    expect(audit.written).toHaveLength(0);
  });

  it("refuses when WhatsApp is not set up on the server", async () => {
    state.available = false;
    const res = await put({ enabled: true, policyVersion: "2" });
    expect(res.status).toBe(409);
  });

  it("moves consent to a new profile number and opts the old one out", async () => {
    state.consent = consent({
      enabled: true,
      phone: OLD_PHONE,
      policyVersion: "2",
    });
    const res = await put({ enabled: true });
    expect(res.status).toBe(200);
    expect(nms.optIn).toHaveBeenCalledWith(PHONE);
    expect(nms.optOut).toHaveBeenCalledWith(OLD_PHONE);
    expect(audit.written[0]).toMatchObject({
      beforeSnapshot: { phone: "+91******0001" },
      afterSnapshot: { phone: MASKED },
      metadata: { type: "whatsapp_consent.number_changed" },
    });
    expectNoFullNumberInAudit();
  });

  it("does nothing when nothing changes", async () => {
    state.consent = consent({
      enabled: true,
      phone: PHONE,
      policyVersion: "2",
    });
    const res = await put({ enabled: true });
    expect(res.status).toBe(200);
    expect(nms.optIn).not.toHaveBeenCalled();
    expect(audit.written).toHaveLength(0);
  });
});

describe("PUT /preferences/whatsapp — withdraw (OQ-1 (a))", () => {
  beforeEach(() => {
    state.consent = consent({
      enabled: true,
      phone: PHONE,
      policyVersion: "2",
    });
  });

  it("opts out the number saved at the moment it locks, not the one read before (review S-4)", async () => {
    state.consent = consent({
      enabled: true,
      phone: OLD_PHONE,
      policyVersion: "2",
    });
    // The user's number change to PHONE commits after this withdrawal read
    // the consent and before it locks.
    state.changedBeforeLock = consent({
      enabled: true,
      phone: PHONE,
      policyVersion: "2",
    });
    expect((await put({ enabled: false })).status).toBe(200);
    expect(state.consent).toMatchObject({ enabled: false, phone: null });
    expect(nms.optOut).toHaveBeenCalledWith(PHONE);
    expect(nms.optOut).not.toHaveBeenCalledWith(OLD_PHONE);
  });

  it("No thanks keeps the agreement saved at the moment it locks (review S-4)", async () => {
    state.consent = consent({
      policyVersion: "1",
      declinedPolicyVersion: null,
    });
    state.changedBeforeLock = consent({
      enabled: true,
      phone: PHONE,
      policyVersion: "1",
    });
    const res = await agree({ agreed: false, policyVersion: "2" });
    expect(res.status).toBe(200);
    expect(state.consent).toMatchObject({
      enabled: false,
      phone: null,
      policyVersion: "1",
      declinedPolicyVersion: "2",
    });
    expect(nms.optOut).toHaveBeenCalledWith(PHONE);
  });

  it("turns alerts off, opts the number out and audits it with the number masked", async () => {
    const res = await put({ enabled: false });
    expect(res.status).toBe(200);
    expect(state.consent).toMatchObject({
      enabled: false,
      phone: null,
      policyVersion: "2",
    });
    expect(nms.optOut).toHaveBeenCalledWith(PHONE);
    expect(audit.written).toHaveLength(1);
    expect(audit.written[0]).toMatchObject({
      beforeSnapshot: { enabled: true, phone: MASKED },
      afterSnapshot: { enabled: false, phone: null },
      metadata: { type: "whatsapp_consent.disabled" },
    });
    expectNoFullNumberInAudit();
    // Not asked again for the version they agreed to.
    expect(
      ((await res.json()) as { data: Record<string, unknown> }).data,
    ).toMatchObject({ enabled: false, consentRequired: false });
  });

  it("still withdraws when NMS cannot opt the number out", async () => {
    nms.optOut.mockRejectedValue(new NmsError("UPSTREAM", 503));
    const res = await put({ enabled: false });
    expect(res.status).toBe(200);
    expect(state.consent.enabled).toBe(false);
  });

  it("still withdraws when WhatsApp is not set up on the server", async () => {
    state.available = false;
    const res = await put({ enabled: false });
    expect(res.status).toBe(200);
    expect(state.consent).toMatchObject({ enabled: false, phone: null });
    expect(nms.optOut).not.toHaveBeenCalled();
  });

  it("does nothing when alerts are already off", async () => {
    state.consent = consent({ policyVersion: "2" });
    const res = await put({ enabled: false });
    expect(res.status).toBe(200);
    expect(audit.written).toHaveLength(0);
    expect(nms.optOut).not.toHaveBeenCalled();
  });
});

describe("GET /preferences/whatsapp/activity", () => {
  it("shows only the caller's own consent history, numbers masked", async () => {
    audit.entries = [
      {
        id: "a1",
        actorId: mockAuth.userId,
        createdAt: new Date("2026-10-28T10:42:00.000Z"),
        // An older entry that kept the full number is masked on the way out.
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
          phone: MASKED,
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
        afterSnapshot: { enabled: true, phone: MASKED },
        metadata: { type: "whatsapp_consent.enabled" },
      },
    ];
    const body = (await (
      await makeApp().request("/preferences/whatsapp/activity")
    ).json()) as { data: Array<{ actorName: string }> };
    expect(body.data[0]?.actorName).toBe("bob@example.com");
  });
});
