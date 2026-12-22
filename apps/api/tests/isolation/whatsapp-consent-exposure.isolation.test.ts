/**
 * #1269 (ADR-025 Decisions 4 and 5), the routes this pull request adds or
 * that write tenants.config: no answer and no audit entry carries the
 * WhatsApp consent or summary entries, or another user's number.
 *
 * tenant-config-exposure.isolation.test.ts covers the routes that only read
 * the tenants row. This file adds the WhatsApp settings routes, the retention
 * change (reads config under a row lock and writes it back), its audit entry,
 * and `GET /preferences/whatsapp`, which may show the caller their own number
 * and never anyone else's.
 *
 * Real routers and real Postgres behind a pre-populated `auth` context
 * (requireAuth short-circuits when it is set). Only the Zitadel profile
 * lookup and the NMS client (external services) are faked.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import { db, tenants, adminAuditLog } from "@platform/db";
import type { AuthContext } from "@platform/auth";
import type * as PlatformAuth from "@platform/auth";
import type * as PlatformNotifications from "@platform/notifications";

const TENANT = "aaaaaaaa-1269-4000-a000-000000000001";
const CALLER = "u-config-exposure-caller";
const OTHER = "u-config-exposure-other";
const CALLER_PHONE = "+15550112691";
const OTHER_PHONE = "+15550112692";

vi.mock("@platform/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof PlatformAuth>();
  return {
    ...actual,
    getUserById: () => Promise.resolve({ phone: CALLER_PHONE }),
  };
});

vi.mock("@platform/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof PlatformNotifications>();
  return {
    ...actual,
    isWhatsAppServerEnabled: () => true,
    loadWhatsAppSender: () => Promise.resolve(null),
  };
});

import { preferencesRouter } from "../../src/routes/preferences/index.js";
import { adminRouter } from "../../src/routes/admin/index.js";

function makeApp() {
  const app = new Hono<{ Variables: { auth: AuthContext } }>();
  app.use(
    "*",
    async (c: Context<{ Variables: { auth: AuthContext } }>, next: Next) => {
      c.set("auth", {
        tenantId: TENANT,
        userId: CALLER,
        roles: ["admin", "superadmin"],
        email: "config-exposure@example.com",
      });
      await next();
    },
  );
  app.route("/preferences", preferencesRouter);
  app.route("/admin", adminRouter);
  return app;
}

function consent(phone: string) {
  return {
    enabled: true,
    phone,
    updatedAt: "2026-12-01T10:00:00.000Z",
    policyVersion: "2",
  };
}

async function cleanUp(): Promise<void> {
  await db.delete(adminAuditLog).where(eq(adminAuditLog.tenantId, TENANT));
  await db.delete(tenants).where(eq(tenants.id, TENANT));
}

beforeAll(async () => {
  await cleanUp();
  await db.insert(tenants).values({
    id: TENANT,
    name: "Config Exposure",
    slug: `config-exposure-${TENANT}`,
    config: {
      whatsapp_enabled: true,
      whatsapp_consent: {
        [CALLER]: consent(CALLER_PHONE),
        [OTHER]: consent(OTHER_PHONE),
      },
      whatsapp_summary: {
        [CALLER]: { frequency: "daily", time: "09:00" },
        [OTHER]: { frequency: "weekly", day: "mon", time: "10:00" },
      },
      communication_policy: { version: "2", text: "Our rules." },
      installed_modules: [],
    },
  });
});

afterAll(cleanUp);

// requireIntrospection() (the retention route) reads the Authorization header
// itself; an sk_-prefixed bearer skips the live Zitadel call, as in
// api-key-rotate.isolation.test.ts. Not a credential.
const AUTH_HEADER = {
  Authorization: `Bearer ${["sk", "isolation", "test", "bypass"].join("_")}`,
};

const FORBIDDEN = ["whatsapp_consent", "whatsapp_summary", OTHER_PHONE];

/** Routes not in tenant-config-exposure.isolation.test.ts. */
const ROUTES: ReadonlyArray<{
  method: "GET" | "PATCH";
  path: string;
  body?: unknown;
}> = [
  { method: "GET", path: "/admin/whatsapp-settings" },
  { method: "GET", path: "/admin/whatsapp-settings/ticket-name" },
  // Reads config under a row lock and writes it back: the answer must carry
  // only the retention values.
  {
    method: "PATCH",
    path: `/admin/tenants/${TENANT}/retention`,
    body: { retention_hold: true },
  },
];

describe("WhatsApp consent exposure (#1269, ADR-025)", () => {
  it.each(ROUTES)(
    "$method $path answers without WhatsApp consent data or any consent number",
    async ({ method, path, body }) => {
      const res = await makeApp().request(path, {
        method,
        headers: {
          ...AUTH_HEADER,
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      // The guard is only real if the route answered with data.
      expect(res.status).toBe(200);
      const text = await res.text();
      for (const value of [...FORBIDDEN, CALLER_PHONE]) {
        expect(text).not.toContain(value);
      }
    },
  );

  it("GET /preferences/whatsapp shows the caller's own number, never another user's", async () => {
    const res = await makeApp().request("/preferences/whatsapp");
    expect(res.status).toBe(200);
    const text = await res.text();
    for (const value of FORBIDDEN) {
      expect(text).not.toContain(value);
    }
    expect(text).toContain(CALLER_PHONE);
  });

  it("the audit entry for the retention change carries no consent data", async () => {
    const entries = await db
      .select()
      .from(adminAuditLog)
      .where(eq(adminAuditLog.tenantId, TENANT));
    expect(entries.length).toBeGreaterThan(0);
    const text = JSON.stringify(entries);
    for (const value of [...FORBIDDEN, CALLER_PHONE]) {
      expect(text).not.toContain(value);
    }
  });
});
