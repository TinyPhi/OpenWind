/**
 * #1473 follow-up 1 — a third-party call made with a service key is stored in
 * admin_audit_log as the registered service, and the Access Log reads it back
 * under the service's name. Real Postgres, RLS and app_user enforced; the
 * auth and acting-person identities are set by a stub middleware, as in the
 * other third-party isolation suites.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  db,
  tenants,
  apiKeys,
  registeredServices,
  adminAuditLog,
} from "@platform/db";
import { hashApiKey } from "@platform/auth";
import type { AuthContext, ActingPersonContext } from "@platform/auth";
import { listThirdPartyWorkflowsHandler } from "../../src/routes/third-party/workflows.js";
import { getThirdPartyAccessLogsHandler } from "../../src/routes/admin/third-party-access-logs.js";

const TENANT = "eeeeeeee-1473-4000-e000-000000000011";
const OTHER_TENANT = "eeeeeeee-1473-4000-e000-000000000012";
const SERVICE_ID = "eeeeeeee-1473-4000-e000-0000000000a1";
const KEY_ID = "eeeeeeee-1473-4000-e000-0000000000b1";
// A second key of the same service, as after a rotation.
const KEY_2_ID = "eeeeeeee-1473-4000-e000-0000000000b2";
const SERVICE_NAME = "AssetFlow maintenance";
const SERVICE_ACTOR = `service:${SERVICE_ID}`;

beforeAll(async () => {
  await db.insert(tenants).values([
    { id: TENANT, name: "Svc Audit Tenant", slug: `svc-audit-${TENANT}` },
    {
      id: OTHER_TENANT,
      name: "Svc Audit Other Tenant",
      slug: `svc-audit-other-${OTHER_TENANT}`,
    },
  ]);
  await db.insert(registeredServices).values({
    id: SERVICE_ID,
    tenantId: TENANT,
    name: SERVICE_NAME,
    contactEmail: "maintenance-team@example.com",
    status: "active",
    createdBy: "u-1473-minter",
  });
  await db.insert(apiKeys).values([
    {
      id: KEY_ID,
      tenantId: TENANT,
      name: "AssetFlow service key",
      keyHash: hashApiKey(`sk_service_audit_${TENANT}`),
      scopesFormat: "action",
      scopes: ["entity:ticket:read"],
      keyKind: "service",
      serviceId: SERVICE_ID,
      createdBy: "u-1473-minter",
    },
    {
      id: KEY_2_ID,
      tenantId: TENANT,
      name: "AssetFlow service key 2",
      keyHash: hashApiKey(`sk_service_audit_2_${TENANT}`),
      scopesFormat: "action",
      scopes: ["entity:ticket:read"],
      keyKind: "service",
      serviceId: SERVICE_ID,
      createdBy: "u-1473-minter",
    },
  ]);
});

afterAll(async () => {
  await db
    .delete(adminAuditLog)
    .where(inArray(adminAuditLog.tenantId, [TENANT, OTHER_TENANT]));
  await db.delete(apiKeys).where(eq(apiKeys.tenantId, TENANT));
  await db
    .delete(registeredServices)
    .where(eq(registeredServices.tenantId, TENANT));
  await db.delete(tenants).where(inArray(tenants.id, [TENANT, OTHER_TENANT]));
});

type Vars = {
  Variables: { auth: AuthContext; actingPerson: ActingPersonContext };
};

function makeServiceApp(keyId: string = KEY_ID): Hono<Vars> {
  const app = new Hono<Vars>();
  app.use("*", async (c: Context<Vars>, next: Next) => {
    c.set("auth", {
      userId: `apikey:${keyId}`,
      tenantId: TENANT,
      roles: ["entity:ticket:read"],
      email: "",
      displayName: "API Key",
    });
    c.set("actingPerson", {
      userId: SERVICE_ACTOR,
      email: "",
      displayName: SERVICE_NAME,
      orgId: undefined,
      isService: true,
    });
    await next();
  });
  app.get("/workflows", ...listThirdPartyWorkflowsHandler);
  return app;
}

function makeAdminApp(
  tenantId: string,
): Hono<{ Variables: { auth: AuthContext } }> {
  const app = new Hono<{ Variables: { auth: AuthContext } }>();
  app.use("*", async (c, next) => {
    c.set("auth", {
      userId: "admin-user",
      tenantId,
      roles: ["admin"],
      email: "admin@example.com",
      displayName: "Admin",
    });
    await next();
  });
  app.get("/admin/third-party-access-logs", ...getThirdPartyAccessLogsHandler);
  return app;
}

type AccessLogRow = {
  applicationName: string | null;
  applicationKeyId: string;
  actingPersonId: string | null;
  action: string;
};

describe("service key calls are audited as the registered service (#1473)", () => {
  beforeAll(async () => {
    const res = await makeServiceApp().request("/workflows");
    expect(res.status).toBe(200);
  });

  async function listedRowsFor(keyId: string): Promise<number> {
    const rows = await db
      .select()
      .from(adminAuditLog)
      .where(
        and(
          eq(adminAuditLog.tenantId, TENANT),
          eq(adminAuditLog.action, "workflow.listed"),
          sql`${adminAuditLog.metadata} ->> 'apiKeyId' = ${keyId}`,
        ),
      );
    return rows.length;
  }

  it("stores actor_type 'service', actor_id 'service:<id>', no acting person and the key id in metadata", async () => {
    const rows = await db
      .select()
      .from(adminAuditLog)
      .where(
        and(
          eq(adminAuditLog.tenantId, TENANT),
          eq(adminAuditLog.action, "workflow.listed"),
          sql`${adminAuditLog.metadata} ->> 'apiKeyId' = ${KEY_ID}`,
        ),
      );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorType: "service",
      actorId: SERVICE_ACTOR,
      actingPersonId: null,
      metadata: { apiKeyId: KEY_ID },
    });
  });

  it("shows the service's name and the key id in the Access Log", async () => {
    const res = await makeAdminApp(TENANT).request(
      "/admin/third-party-access-logs",
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: AccessLogRow[] };
    const row = body.data.find((r) => r.action === "workflow.listed");
    expect(row).toMatchObject({
      applicationName: SERVICE_NAME,
      applicationKeyId: KEY_ID,
      actingPersonId: null,
    });
  });

  it("finds the service's rows when the Access Log is filtered by the key id", async () => {
    const res = await makeAdminApp(TENANT).request(
      `/admin/third-party-access-logs?application=${KEY_ID}`,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: AccessLogRow[] };
    expect(body.data.map((r) => r.action)).toContain("workflow.listed");
  });

  it("does not return the rows of the service's other key when filtered by one key (PR 1555 G-1)", async () => {
    const res2 = await makeServiceApp(KEY_2_ID).request("/workflows");
    expect(res2.status).toBe(200);
    expect(await listedRowsFor(KEY_2_ID)).toBe(1);

    const res = await makeAdminApp(TENANT).request(
      `/admin/third-party-access-logs?application=${KEY_ID}`,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: AccessLogRow[] };
    const keyIds = body.data
      .filter((r) => r.action === "workflow.listed")
      .map((r) => r.applicationKeyId);
    expect(keyIds).toEqual([KEY_ID]);
  });

  it("does not show the service's rows to another tenant's admin, even filtered by the key id", async () => {
    const res = await makeAdminApp(OTHER_TENANT).request(
      `/admin/third-party-access-logs?application=${KEY_ID}`,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: AccessLogRow[] };
    expect(body.data).toHaveLength(0);
  });
});
