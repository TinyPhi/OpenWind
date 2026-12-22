/**
 * No route that reads a tenant may return `tenants.config` keys that hold a user's WhatsApp consent
 * (issue #1269, ADR-025). Real Postgres: a tenant is seeded with a consent entry and a summary
 * schedule under a recognisable phone number, and every route that reads the `tenants` table is called
 * with the real handler. The response body, as text, must hold neither the keys nor the number.
 *
 * The static check (src/lib/tenant-config-exposure.architecture.test.ts) catches a new reader early;
 * this one catches a serializer that spreads a row the guard allows to be read whole.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import { db, tenants } from "@platform/db";
import type { AuthContext } from "@platform/auth";
import {
  listTenantsHandlers,
  getTenantHandlers,
} from "../../src/routes/admin/tenants.js";
import { getTenantSettingsHandler } from "../../src/routes/admin/tenant-settings.js";
import { getOrgBrandingHandler } from "../../src/routes/me/org.js";
import { getOrgBrandingByKeyHandler } from "../../src/routes/public/org-branding.js";
import { modulesRouter } from "../../src/routes/modules/index.js";

const TENANT = "dddddddd-0000-4000-d000-000000001269";
const LOGIN_KEY = "0123456789abcdef";
const PHONE = "+919876543210";
const USER = "consent-user-1269";

function app(): Hono {
  const a = new Hono<{ Variables: { auth: AuthContext } }>();
  a.use("*", async (c: Context, next: Next) => {
    c.set("auth", {
      userId: "caller-1269",
      email: "caller@example.invalid",
      displayName: "Caller",
      tenantId: TENANT,
      roles: ["admin", "superadmin", "agent", "user"],
    } as AuthContext);
    await next();
  });
  a.get("/admin/tenants", ...listTenantsHandlers);
  a.get("/admin/tenants/:id", ...getTenantHandlers);
  a.get("/admin/tenant-settings", ...getTenantSettingsHandler);
  a.get("/me/org", ...getOrgBrandingHandler);
  a.get("/public/org/:key", ...getOrgBrandingByKeyHandler);
  a.route("/modules", modulesRouter);
  return a;
}

beforeAll(async () => {
  await db
    .insert(tenants)
    .values({
      id: TENANT,
      name: "Consent exposure 1269",
      slug: `consent-1269-${Date.now()}`,
      isSandbox: true,
      loginKey: LOGIN_KEY,
      config: {
        whatsapp_consent: {
          [USER]: { phone: PHONE, consentedAt: "2026-12-01T00:00:00Z" },
        },
        whatsapp_summary: { [USER]: { day: "mon", hour: 10 } },
        installed_modules: [],
      },
    })
    .onConflictDoNothing();
});

afterAll(async () => {
  await db.delete(tenants).where(eq(tenants.id, TENANT));
});

describe("routes that read the tenants table never return WhatsApp consent (#1269)", () => {
  const routes: [string, string][] = [
    ["platform admin: list tenants", "/admin/tenants"],
    ["platform admin: one tenant", `/admin/tenants/${TENANT}`],
    ["tenant settings", "/admin/tenant-settings"],
    ["the caller's organisation", "/me/org"],
    ["public branding by login key", `/public/org/${LOGIN_KEY}`],
    ["modules (reads installed_modules from the config)", "/modules"],
  ];

  it.each(routes)("%s", async (_name, path) => {
    const res = await app().request(path);
    const body = await res.text();
    expect(res.status, body).toBeLessThan(500);
    expect(body).not.toContain("whatsapp_consent");
    expect(body).not.toContain("whatsapp_summary");
    expect(body).not.toContain(PHONE);
    expect(body).not.toContain(USER);
  });

  it("the seeded tenant is really there, so an empty answer is not a pass by absence", async () => {
    const res = await app().request(`/admin/tenants/${TENANT}`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Consent exposure 1269");
  });
});
