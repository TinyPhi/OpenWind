/**
 * #1562: POST /api-keys refuses a partner key whose oidcClientId starts with
 * the reserved `service:` prefix, against a real Postgres.
 *
 * Since #1560 a service key's records carry `service:<registered service id>`
 * as their origin client id, and resolve-origin-display names any such value
 * from registered_services. The attack is a tenant admin minting a partner key
 * with `service:<id of one of the tenant's own services>`, so every record it
 * creates reads "External · <that service>". This sets up exactly that case.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import {
  db,
  withTenantContext,
  apiKeys,
  registeredServices,
  tenants,
} from "@platform/db";
import type { AuthContext } from "@platform/auth";
import { createApiKeyHandler } from "../../src/routes/api-keys/create.js";

const TENANT_A = "aaaaaaaa-0000-4000-a000-000000001562";

let serviceId = "";

beforeAll(async () => {
  await db.insert(tenants).values({
    id: TENANT_A,
    name: "Reserved Service Prefix Test A",
    slug: `reserved-service-prefix-a-${TENANT_A}`,
  });
  const [svc] = await withTenantContext(TENANT_A, (tx) =>
    tx
      .insert(registeredServices)
      .values({
        tenantId: TENANT_A,
        name: "Billing Sync",
        contactEmail: "ops@billing-sync.example",
        status: "active",
      })
      .returning({ id: registeredServices.id }),
  );
  if (!svc) {
    throw new Error("registered service insert failed");
  }
  serviceId = svc.id;
});

afterAll(async () => {
  await withTenantContext(TENANT_A, async (tx) => {
    // Every key in the tenant, so a row a failed check let through is
    // removed too and the tenant delete below is not blocked.
    await tx.delete(apiKeys).where(eq(apiKeys.tenantId, TENANT_A));
    await tx
      .delete(registeredServices)
      .where(eq(registeredServices.tenantId, TENANT_A));
  });
  await db.delete(tenants).where(eq(tenants.id, TENANT_A));
});

function makeApp() {
  const app = new Hono<{ Variables: { auth: AuthContext } }>();
  app.use("*", async (c, next) => {
    c.set("auth", {
      tenantId: TENANT_A,
      userId: "isolation-test-admin",
      roles: ["admin"],
      email: "admin@example.com",
    });
    await next();
  });
  app.post("/", ...createApiKeyHandler);
  return app;
}

// requireIntrospection() exempts sk_-prefixed bearer tokens from live Zitadel
// introspection, as in the other api-keys isolation tests.
function mint(oidcClientId: string) {
  return makeApp().request("/", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer sk_isolation_test_bypass",
    },
    body: JSON.stringify({
      name: "reserved-prefix-test",
      scopes: ["entity:ticket:read"],
      applicationName: `Reserved Prefix App (${oidcClientId})`,
      applicationContactEmail: "ops@reserved-prefix.example",
      oidcClientId,
    }),
  });
}

// Same match as the runbook's check query, so a leaked row in any letter case
// or with leading spaces is found.
async function keysWithServicePrefix(): Promise<number> {
  const rows = await withTenantContext(TENANT_A, (tx) =>
    tx
      .select({ id: apiKeys.id })
      .from(apiKeys)
      .where(sql`lower(btrim(${apiKeys.oidcClientId})) LIKE 'service:%'`),
  );
  return rows.length;
}

describe("POST /api-keys — reserved service: prefix on oidcClientId (#1562), real Postgres", () => {
  it("refuses a partner key posing as one of the tenant's registered services and stores nothing", async () => {
    const res = await mint(`service:${serviceId}`);
    expect(res.status).toBe(422);
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe("VALIDATION_ERROR");
    expect(await keysWithServicePrefix()).toBe(0);
  });

  it("refuses the prefix in another letter case", async () => {
    const res = await mint(`Service:${serviceId}`);
    expect(res.status).toBe(422);
    expect(await keysWithServicePrefix()).toBe(0);
  });

  it("still mints a partner key with an ordinary client id", async () => {
    const res = await mint(`billing-sync-partner-${TENANT_A}`);
    expect(res.status).toBe(201);
    expect(await keysWithServicePrefix()).toBe(0);
  });
});
