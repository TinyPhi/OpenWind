/**
 * #1561: a partner key's application_contact_email equal to the erased member's address is
 * redacted, as #1554 does for a registered service's contact_email. Runs the real
 * eraseUserFromTenant in the route's context (withTenantContext), then rotates a redacted key
 * through the real route to show the replacement does not bring the address back.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import {
  db,
  tenants,
  tenantUsers,
  apiKeys,
  withTenantContext,
} from "@platform/db";
import { hashApiKey } from "@platform/auth";
import type { AuthContext } from "@platform/auth";
import {
  eraseUserFromTenant,
  type UserErasureResult,
} from "../../src/services/user-erasure.js";
import { rotateApiKeyHandler } from "../../src/routes/api-keys/rotate.js";

const TENANT = "dddddddd-1561-4000-d000-000000000001";
const OTHER_TENANT = "dddddddd-1561-4000-d000-000000000002";
const MEMBER = "u-1561-member";
const MEMBER_EMAIL = "partner.owner@example.com";
const ROLE_MAILBOX = "integrations@example.com";

const PARTNER_KEY = "dddddddd-1561-4000-d000-0000000000a1";
const CASE_KEY = "dddddddd-1561-4000-d000-0000000000a2";
const REVOKED_KEY = "dddddddd-1561-4000-d000-0000000000a3";
const MAILBOX_KEY = "dddddddd-1561-4000-d000-0000000000a4";
const OTHER_TENANT_KEY = "dddddddd-1561-4000-d000-0000000000b1";

let erased: UserErasureResult;
const rotatedIds: string[] = [];

function key(
  id: string,
  tenantId: string,
  contact: string,
  extra: Partial<typeof apiKeys.$inferInsert> = {},
): typeof apiKeys.$inferInsert {
  return {
    id,
    tenantId,
    name: `#1561 ${id.slice(-2)}`,
    keyHash: hashApiKey(`sk_1561_${id}`),
    scopes: ["agent"],
    applicationContactEmail: contact,
    ...extra,
  };
}

async function contactOf(id: string): Promise<string | null | undefined> {
  const [row] = await db
    .select({ contact: apiKeys.applicationContactEmail })
    .from(apiKeys)
    .where(eq(apiKeys.id, id));
  return row?.contact;
}

beforeAll(async () => {
  await db.insert(tenants).values([
    { id: TENANT, name: "#1561 partner contact", slug: `pc-${TENANT}` },
    { id: OTHER_TENANT, name: "#1561 other", slug: `pc-${OTHER_TENANT}` },
  ]);
  await db.insert(tenantUsers).values({
    tenantId: TENANT,
    userId: MEMBER,
    email: MEMBER_EMAIL,
    displayName: "Pat Partner",
  });
  await db.insert(apiKeys).values([
    // An action-scoped partner key whose contact is the member's own address.
    key(PARTNER_KEY, TENANT, MEMBER_EMAIL, {
      scopesFormat: "action",
      scopes: ["entity:ticket:read"],
      applicationName: `#1561 app ${Date.now()}`,
      oidcClientId: `1561-client-${Date.now()}`,
    }),
    // The same address in another case and with spaces.
    key(CASE_KEY, TENANT, "  Partner.Owner@Example.COM "),
    // A revoked key keeps its contact until erasure reaches it.
    key(REVOKED_KEY, TENANT, MEMBER_EMAIL, {
      revokedAt: new Date(),
      revokedBy: "u-1561-admin",
    }),
    // A role mailbox is left alone.
    key(MAILBOX_KEY, TENANT, ROLE_MAILBOX),
  ]);
  // Another tenant's key with the same address is out of reach.
  await db
    .insert(apiKeys)
    .values(key(OTHER_TENANT_KEY, OTHER_TENANT, MEMBER_EMAIL));

  erased = await withTenantContext(TENANT, (tx) =>
    eraseUserFromTenant(tx, TENANT, MEMBER),
  );
});

afterAll(async () => {
  // Rotated replacements reference their originals, so they go first.
  if (rotatedIds.length > 0) {
    await db.delete(apiKeys).where(inArray(apiKeys.id, rotatedIds));
  }
  await db.delete(apiKeys).where(eq(apiKeys.tenantId, TENANT));
  await db.delete(apiKeys).where(eq(apiKeys.tenantId, OTHER_TENANT));
  await db.delete(tenantUsers).where(eq(tenantUsers.tenantId, TENANT));
  await db.execute(sql`DELETE FROM tenants WHERE id = ${TENANT}`);
  await db.execute(sql`DELETE FROM tenants WHERE id = ${OTHER_TENANT}`);
});

describe("user erasure redacts a partner key's personal contact email (#1561)", () => {
  it("redacts a matching contact, in any case and with spaces, on live and revoked keys", async () => {
    expect(await contactOf(PARTNER_KEY)).toBe("[REDACTED]");
    expect(await contactOf(CASE_KEY)).toBe("[REDACTED]");
    expect(await contactOf(REVOKED_KEY)).toBe("[REDACTED]");
  });

  it("returns each redacted key for the route to audit", () => {
    expect(erased.redactedPartnerContacts.map((k) => k.id).sort()).toEqual(
      [CASE_KEY, PARTNER_KEY, REVOKED_KEY].sort(),
    );
  });

  it("leaves a role mailbox alone", async () => {
    expect(await contactOf(MAILBOX_KEY)).toBe(ROLE_MAILBOX);
  });

  it("leaves another tenant's key with the same address untouched", async () => {
    expect(await contactOf(OTHER_TENANT_KEY)).toBe(MEMBER_EMAIL);
  });

  it("does not bring the address back when a redacted key is rotated", async () => {
    const app = new Hono<{ Variables: { auth: AuthContext } }>();
    app.use("*", async (c, next) => {
      c.set("auth", {
        tenantId: TENANT,
        userId: "u-1561-admin",
        roles: ["admin"],
        email: "admin@example.com",
        displayName: "Isolation Admin",
      });
      await next();
    });
    app.post("/:id/rotate", ...rotateApiKeyHandler);

    // An sk_ bearer token skips introspection, as in api-key-rotate.isolation.test.ts. Rotation
    // carries the contact forward only for an action-scoped (partner) key, so rotate that one.
    const res = await app.request(`/${PARTNER_KEY}/rotate`, {
      method: "POST",
      headers: { Authorization: "Bearer sk_isolation_test_bypass" },
    });
    expect(res.status).toBe(201);
    const json = (await res.json()) as { data: { id: string } };
    rotatedIds.push(json.data.id);

    expect(await contactOf(json.data.id)).toBe("[REDACTED]");
  });
});
