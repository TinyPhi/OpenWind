/**
 * Tenant isolation tests for the WhatsApp alerts routes:
 * /preferences/whatsapp (+ /consent, /summary, /activity) and
 * /admin/whatsapp-settings.
 *
 * All of this state lives in tenants.config (whatsapp_consent.{userId},
 * whatsapp_summary.{userId}, whatsapp_enabled) and admin_audit_log, so the
 * boundary to prove is that one tenant's request never reads or writes
 * another tenant's row. The same user id is used in both tenants on purpose:
 * only the tenant may tell them apart.
 *
 * Each organisation's NMS credentials live in tenant_messaging_credentials
 * (ADR-025 Decision 6); the admin credential routes are checked here too.
 *
 * Mounts the real routers behind a pre-populated `auth` context (requireAuth
 * short-circuits when `c.get("auth")` is set) against real Postgres. Only the
 * service boundaries are faked: the Zitadel profile lookup (getUserById), the
 * NMS WhatsApp client (an external HTTP API) and the Transit encrypt / decrypt
 * (OpenBao) behind the credentials.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import {
  db,
  tenants,
  adminAuditLog,
  tenantMessagingCredentials,
} from "@platform/db";
import type { AuthContext } from "@platform/auth";
import type * as PlatformAuth from "@platform/auth";
import type * as PlatformNotifications from "@platform/notifications";

vi.mock("@platform/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof PlatformAuth>();
  return {
    ...actual,
    getUserById: () => Promise.resolve({ phone: "+15550100001" }),
  };
});

vi.mock("@platform/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof PlatformNotifications>();
  const fakeNms = {
    // The real client's reply: the route saves "on" only when optedIn is true.
    optIn: (phoneNumber: string) =>
      Promise.resolve({ phoneNumber, optedIn: true }),
    optOut: () => Promise.resolve(),
  };
  return {
    ...actual,
    isWhatsAppServerEnabled: () => true,
    // The real read of the organisation's row stays out of this test (it
    // needs OpenBao to decrypt); the row itself is real, see beforeAll.
    loadWhatsAppSender: () =>
      Promise.resolve({ client: fakeNms, templates: {} }),
    encryptWhatsAppApiKey: (tenantId: string, plain: string) =>
      Promise.resolve(`placeholder:${tenantId}:${plain.length}`),
  };
});

import {
  DEFAULT_COMMUNICATION_POLICY,
  setWhatsAppConsent,
} from "@platform/notifications";
import { preferencesRouter } from "../../src/routes/preferences/index.js";
import { adminRouter } from "../../src/routes/admin/index.js";

const TENANT_A = "aaaaaaaa-3680-4000-a000-000000000001";
const TENANT_B = "bbbbbbbb-3680-4000-b000-000000000002";
const USER_ID = "whatsapp-isolation-user";
const POLICY_VERSION = DEFAULT_COMMUNICATION_POLICY.version;

function makeApp(tenantId: string, roles: string[]) {
  const app = new Hono<{ Variables: { auth: AuthContext } }>();
  app.use(
    "*",
    async (c: Context<{ Variables: { auth: AuthContext } }>, next: Next) => {
      c.set("auth", {
        tenantId,
        userId: USER_ID,
        roles,
        email: "whatsapp-isolation@example.com",
      });
      await next();
    },
  );
  app.route("/preferences", preferencesRouter);
  app.route("/admin", adminRouter);
  return app;
}

function send(
  app: Hono<{ Variables: { auth: AuthContext } }>,
  method: string,
  path: string,
  body: unknown,
) {
  return app.request(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

interface PreferenceBody {
  data: {
    orgEnabled: boolean;
    enabled: boolean;
    phone: string | null;
    agreedPolicyVersion: string | null;
    summary: { frequency: string; time?: string } | null;
  };
}

async function readPreference(
  tenantId: string,
): Promise<PreferenceBody["data"]> {
  const res = await makeApp(tenantId, ["agent"]).request(
    "/preferences/whatsapp",
  );
  expect(res.status).toBe(200);
  return ((await res.json()) as PreferenceBody).data;
}

async function readConfig(tenantId: string): Promise<Record<string, unknown>> {
  const [row] = await db
    .select({ config: tenants.config })
    .from(tenants)
    .where(eq(tenants.id, tenantId));
  return (row?.config ?? {}) as Record<string, unknown>;
}

async function cleanUp() {
  await db
    .delete(tenantMessagingCredentials)
    .where(inArray(tenantMessagingCredentials.tenantId, [TENANT_A, TENANT_B]));
  await db
    .delete(adminAuditLog)
    .where(inArray(adminAuditLog.tenantId, [TENANT_A, TENANT_B]));
  await db.delete(tenants).where(inArray(tenants.id, [TENANT_A, TENANT_B]));
}

beforeAll(async () => {
  await cleanUp();
  await db.insert(tenants).values([
    {
      id: TENANT_A,
      name: "WhatsApp Iso A",
      slug: `whatsapp-iso-a-${TENANT_A}`,
      // Off by default (ADR-025 Decision 3): both admins turned it on.
      config: { whatsapp_enabled: true },
    },
    {
      id: TENANT_B,
      name: "WhatsApp Iso B",
      slug: `whatsapp-iso-b-${TENANT_B}`,
      // Off by default (ADR-025 Decision 3): both admins turned it on.
      config: { whatsapp_enabled: true },
    },
  ]);
  // Both organisations have saved credentials, so WhatsApp is available.
  await db.insert(tenantMessagingCredentials).values(
    [TENANT_A, TENANT_B].map((tenantId, i) => ({
      tenantId,
      provider: "nms",
      apiKeyCiphertext: `placeholder:${tenantId}`,
      senderNumber: `+1000000000${i + 1}`,
      templates: {},
    })),
  );
});

afterAll(cleanUp);

describe("/preferences/whatsapp — tenant isolation", () => {
  it("consent and summary saved in tenant A are not visible to the same user id in tenant B", async () => {
    const appA = makeApp(TENANT_A, ["agent"]);
    const consentRes = await send(
      appA,
      "POST",
      "/preferences/whatsapp/consent",
      {
        agreed: true,
        policyVersion: POLICY_VERSION,
      },
    );
    expect(consentRes.status).toBe(200);
    const summaryRes = await send(
      appA,
      "PUT",
      "/preferences/whatsapp/summary",
      {
        frequency: "daily",
        time: "09:00",
      },
    );
    expect(summaryRes.status).toBe(200);

    const a = await readPreference(TENANT_A);
    expect(a.enabled).toBe(true);
    expect(a.agreedPolicyVersion).toBe(POLICY_VERSION);
    expect(a.summary).toEqual({ frequency: "daily", time: "09:00" });

    const b = await readPreference(TENANT_B);
    expect(b.enabled).toBe(false);
    expect(b.phone).toBeNull();
    expect(b.agreedPolicyVersion).toBeNull();
    expect(b.summary).toBeNull();
  });

  it("consent activity in tenant A is not listed for the same user id in tenant B", async () => {
    const resA = await makeApp(TENANT_A, ["agent"]).request(
      "/preferences/whatsapp/activity",
    );
    const resB = await makeApp(TENANT_B, ["agent"]).request(
      "/preferences/whatsapp/activity",
    );
    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);
    const { data: listA } = (await resA.json()) as {
      data: { event: string }[];
    };
    const { data: listB } = (await resB.json()) as { data: unknown[] };
    expect(listA.map((e) => e.event)).toEqual(["agreed"]);
    expect(listB).toEqual([]);
  });

  it("changing the summary in tenant B leaves tenant A's summary and consent untouched", async () => {
    const appB = makeApp(TENANT_B, ["agent"]);
    const res = await send(appB, "PUT", "/preferences/whatsapp/summary", {
      frequency: "off",
    });
    expect(res.status).toBe(200);
    // Tenant A's agreement does not count in tenant B: turning on there
    // still needs the user's own agreement.
    const reenable = await send(appB, "PUT", "/preferences/whatsapp", {
      enabled: true,
    });
    expect(reenable.status).toBe(409);

    const a = await readPreference(TENANT_A);
    expect(a.summary).toEqual({ frequency: "daily", time: "09:00" });
    expect(a.agreedPolicyVersion).toBe(POLICY_VERSION);
    const b = await readPreference(TENANT_B);
    expect(b.summary).toEqual({ frequency: "off" });
    expect(b.agreedPolicyVersion).toBeNull();
  });
});

describe("/preferences/whatsapp — withdrawal and No thanks stay in their tenant", () => {
  it("No thanks in tenant B leaves tenant A's agreement on", async () => {
    const res = await send(
      makeApp(TENANT_B, ["agent"]),
      "POST",
      "/preferences/whatsapp/consent",
      { agreed: false, policyVersion: POLICY_VERSION },
    );
    expect(res.status).toBe(200);
    expect((await readPreference(TENANT_A)).enabled).toBe(true);
  });

  it("withdrawing in tenant A stores no full number in tenants.config or the audit log", async () => {
    const res = await send(
      makeApp(TENANT_A, ["agent"]),
      "PUT",
      "/preferences/whatsapp",
      { enabled: false },
    );
    expect(res.status).toBe(200);
    expect((await readPreference(TENANT_A)).enabled).toBe(false);

    const consentA = (
      (await readConfig(TENANT_A))["whatsapp_consent"] as Record<
        string,
        { phone: string | null }
      >
    )[USER_ID];
    expect(consentA?.phone).toBeNull();

    const entries = await db
      .select({
        before: adminAuditLog.beforeSnapshot,
        after: adminAuditLog.afterSnapshot,
      })
      .from(adminAuditLog)
      .where(inArray(adminAuditLog.tenantId, [TENANT_A, TENANT_B]));
    expect(entries.length).toBeGreaterThan(0);
    expect(JSON.stringify(entries)).not.toContain("+15550100001");
  });
});

describe("/admin/whatsapp-settings — tenant isolation and role gate", () => {
  it("tenant A's admin turning WhatsApp off does not change tenant B", async () => {
    const res = await send(
      makeApp(TENANT_A, ["admin"]),
      "PUT",
      "/admin/whatsapp-settings",
      {
        enabled: false,
      },
    );
    expect(res.status).toBe(200);

    expect((await readConfig(TENANT_A))["whatsapp_enabled"]).toBe(false);
    expect((await readConfig(TENANT_B))["whatsapp_enabled"]).toBe(true);

    const getB = await makeApp(TENANT_B, ["admin"]).request(
      "/admin/whatsapp-settings",
    );
    expect(getB.status).toBe(200);
    expect(
      ((await getB.json()) as { data: { enabled: boolean } }).data.enabled,
    ).toBe(true);

    expect((await readPreference(TENANT_A)).orgEnabled).toBe(false);
    expect((await readPreference(TENANT_B)).orgEnabled).toBe(true);
  });

  it("a non-admin cannot read or change the organisation switch", async () => {
    const appAgent = makeApp(TENANT_B, ["agent"]);
    expect((await appAgent.request("/admin/whatsapp-settings")).status).toBe(
      403,
    );
    const res = await send(appAgent, "PUT", "/admin/whatsapp-settings", {
      enabled: false,
    });
    expect(res.status).toBe(403);
    expect((await readConfig(TENANT_B))["whatsapp_enabled"]).toBe(true);
  });
});

describe("/admin/whatsapp-settings/credentials — tenant isolation and role gate", () => {
  interface SettingsBody {
    data: {
      enabled: boolean;
      credentials: { senderNumber: string; keySet: boolean } | null;
    };
  }

  async function settings(tenantId: string): Promise<SettingsBody["data"]> {
    const res = await makeApp(tenantId, ["admin"]).request(
      "/admin/whatsapp-settings",
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as SettingsBody).data;
  }

  it("tenant A's admin replacing its credentials does not change tenant B's", async () => {
    const res = await send(
      makeApp(TENANT_A, ["admin"]),
      "PUT",
      "/admin/whatsapp-settings/credentials",
      {
        apiKey: ["fake", "key", "a"].join("-"),
        senderNumber: "+10000000009",
        templates: {},
      },
    );
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain("fake-key-a");

    expect((await settings(TENANT_A)).credentials?.senderNumber).toBe(
      "+10000000009",
    );
    expect((await settings(TENANT_B)).credentials?.senderNumber).toBe(
      "+10000000002",
    );
  });

  it("tenant A's admin removing its credentials leaves tenant B's", async () => {
    const res = await makeApp(TENANT_A, ["admin"]).request(
      "/admin/whatsapp-settings/credentials",
      { method: "DELETE" },
    );
    expect(res.status).toBe(200);
    expect((await settings(TENANT_A)).credentials).toBeNull();
    expect((await settings(TENANT_B)).credentials).not.toBeNull();
    expect((await readPreference(TENANT_B)).orgEnabled).toBe(true);
  });

  it("a non-admin cannot save or remove credentials", async () => {
    const appAgent = makeApp(TENANT_B, ["agent"]);
    const save = await send(
      appAgent,
      "PUT",
      "/admin/whatsapp-settings/credentials",
      { senderNumber: "+10000000008", templates: {} },
    );
    expect(save.status).toBe(403);
    const remove = await appAgent.request(
      "/admin/whatsapp-settings/credentials",
      { method: "DELETE" },
    );
    expect(remove.status).toBe(403);
    expect((await settings(TENANT_B)).credentials?.senderNumber).toBe(
      "+10000000002",
    );
  });

  it("counts only the tenant's own users with WhatsApp on when a key is saved, without who they are (#1407)", async () => {
    const consent = (phone: string) => ({
      enabled: true,
      phone,
      updatedAt: "2026-12-01T10:00:00.000Z",
      policyVersion: POLICY_VERSION,
    });
    // Tenant A removed its credentials above: this is adding them again.
    await setWhatsAppConsent(db, TENANT_A, "u-on", consent("+15550100011"));
    await setWhatsAppConsent(db, TENANT_B, "u-on-1", consent("+15550100021"));
    await setWhatsAppConsent(db, TENANT_B, "u-on-2", consent("+15550100022"));

    for (const [tenantId, expected] of [
      [TENANT_A, 1],
      [TENANT_B, 2],
    ] as const) {
      const res = await send(
        makeApp(tenantId, ["admin"]),
        "PUT",
        "/admin/whatsapp-settings/credentials",
        {
          apiKey: ["fake", "key", "c"].join("-"),
          senderNumber: "+10000000002",
          templates: {},
        },
      );
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(
        (JSON.parse(text) as { data: { consentsBeforeKey: number } }).data
          .consentsBeforeKey,
      ).toBe(expected);
      expect(text).not.toContain("+155501000");
      expect(text).not.toContain("u-on");
      expect(text).not.toContain("whatsapp_consent");
    }
  });
});

describe("/admin/whatsapp-settings/ticket-name — tenant isolation (ADR-025 OQ-5)", () => {
  it("is off by default, and tenant A turning it on leaves tenant B off", async () => {
    const getB = await makeApp(TENANT_B, ["admin"]).request(
      "/admin/whatsapp-settings/ticket-name",
    );
    expect(getB.status).toBe(200);
    expect(
      ((await getB.json()) as { data: { enabled: boolean } }).data.enabled,
    ).toBe(false);

    const res = await send(
      makeApp(TENANT_A, ["admin"]),
      "PUT",
      "/admin/whatsapp-settings/ticket-name",
      { enabled: true },
    );
    expect(res.status).toBe(200);
    expect((await readConfig(TENANT_A))["whatsapp_ticket_name"]).toBe(true);
    expect(
      (await readConfig(TENANT_B))["whatsapp_ticket_name"],
    ).toBeUndefined();
  });

  it("a non-admin cannot change it", async () => {
    const res = await send(
      makeApp(TENANT_B, ["agent"]),
      "PUT",
      "/admin/whatsapp-settings/ticket-name",
      { enabled: true },
    );
    expect(res.status).toBe(403);
    expect(
      (await readConfig(TENANT_B))["whatsapp_ticket_name"],
    ).toBeUndefined();
  });
});
