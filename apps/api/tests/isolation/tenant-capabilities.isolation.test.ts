/**
 * Tenant isolation tests for the per-tenant line-items capability (#1477, ADR-030 Decision 7).
 *
 * Real Postgres, no database mocks. Only the live Zitadel introspection the platform-staff route asks
 * for is stubbed out.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import {
  db,
  entityFields,
  entityTypes,
  tenants,
  tenantSettings,
  withTenantContext,
} from "@platform/db";
import type { AuthContext } from "@platform/auth";
import {
  addEntityField,
  isLineItemsEnabledForTenant,
} from "@platform/entity-engine";

vi.mock("@platform/auth", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requireIntrospection: () => async (_c: Context, next: Next) => {
    await next();
  },
}));

const { adminRouter } = await import("../../src/routes/admin/index.js");

const TENANT_A = "aaaaaaaa-7788-4000-a000-000000000071";
const TENANT_B = "bbbbbbbb-7788-4000-b000-000000000072";
const TENANT_NO_ROW = "cccccccc-7788-4000-c000-000000000073";

const LINE_ITEMS_CONFIG = {
  columns: [{ key: "qty", label: "Qty", type: "number", decimals: 0 }],
  totals: [],
};

let typeA: string;
let typeB: string;

function appAs(tenantId: string, roles: string[]) {
  const app = new Hono<{ Variables: { auth: AuthContext } }>();
  app.use(
    "*",
    async (c: Context<{ Variables: { auth: AuthContext } }>, next: Next) => {
      c.set("auth", {
        tenantId,
        userId: "u-test",
        roles,
        email: "test@example.com",
      });
      await next();
    },
  );
  app.route("/admin", adminRouter);
  return app;
}

function capabilityOf(tenantId: string): Promise<boolean | undefined> {
  return db
    .select({ on: tenantSettings.lineItemsEnabled })
    .from(tenantSettings)
    .where(eq(tenantSettings.tenantId, tenantId))
    .then((rows) => rows[0]?.on);
}

function addLineItems(tenantId: string, entityTypeId: string, name: string) {
  return withTenantContext(tenantId, (tx) =>
    addEntityField(tx, tenantId, entityTypeId, {
      entityTypeId,
      name,
      label: "Parts",
      fieldType: "line_items",
      config: LINE_ITEMS_CONFIG,
      isRequired: false,
      isIndexed: false,
      isSystem: false,
      sortOrder: 0,
      createdAt: new Date(),
    } as never),
  );
}

beforeAll(async () => {
  await db.insert(tenants).values(
    [TENANT_A, TENANT_B, TENANT_NO_ROW].map((id) => ({
      id,
      name: `Capabilities ${id.slice(0, 4)}`,
      slug: `capabilities-${id}`,
    })),
  );
  const insertType = async (tenantId: string, name: string) => {
    const [row] = await db
      .insert(entityTypes)
      .values({
        tenantId,
        name,
        plural: `${name}s`,
        allowCustomFields: true,
      })
      .returning();
    if (!row) throw new Error("entity type insert failed");
    return row.id;
  };
  typeA = await insertType(TENANT_A, `cap_iso_a_${Date.now()}`);
  typeB = await insertType(TENANT_B, `cap_iso_b_${Date.now()}`);
  await db
    .insert(tenantSettings)
    .values([
      { tenantId: TENANT_A, lineItemsEnabled: true },
      { tenantId: TENANT_B },
    ]);
});

afterAll(async () => {
  await db
    .delete(entityFields)
    .where(inArray(entityFields.entityTypeId, [typeA, typeB]));
  await db.delete(entityTypes).where(inArray(entityTypes.id, [typeA, typeB]));
  await db
    .delete(tenantSettings)
    .where(
      inArray(tenantSettings.tenantId, [TENANT_A, TENANT_B, TENANT_NO_ROW]),
    );
  await db
    .delete(tenants)
    .where(inArray(tenants.id, [TENANT_A, TENANT_B, TENANT_NO_ROW]));
});

describe("the line-items capability is off by default and per tenant", () => {
  it("defaults to off for a new settings row and for a tenant with no row", async () => {
    expect(await capabilityOf(TENANT_B)).toBe(false);
    expect(await isLineItemsEnabledForTenant(db, TENANT_B)).toBe(false);
    expect(await isLineItemsEnabledForTenant(db, TENANT_NO_ROW)).toBe(false);
  });

  it("refuses a line-items field for a tenant that does not have it, and accepts it for one that does", async () => {
    await expect(addLineItems(TENANT_B, typeB, "parts")).rejects.toMatchObject({
      fields: [{ code: "NOT_AVAILABLE" }],
    });

    const added = await addLineItems(TENANT_A, typeA, "parts");
    expect(added.fieldType).toBe("line_items");
  });

  it("does not let a tenant that has it affect the tenant next to it", async () => {
    expect(await capabilityOf(TENANT_A)).toBe(true);
    expect(await capabilityOf(TENANT_B)).toBe(false);
    await expect(
      addLineItems(TENANT_B, typeB, "parts_2"),
    ).rejects.toMatchObject({ fields: [{ code: "NOT_AVAILABLE" }] });
  });

  it("shows a tenant only its own settings row under row-level security", async () => {
    const rows = await withTenantContext(TENANT_B, (tx) =>
      tx
        .select({
          tenantId: tenantSettings.tenantId,
          on: tenantSettings.lineItemsEnabled,
        })
        .from(tenantSettings),
    );

    expect(rows).toEqual([{ tenantId: TENANT_B, on: false }]);
  });
});

describe("only platform staff change the capability", () => {
  const patchCapability = (
    tenantId: string,
    roles: string[],
    target: string,
    body: unknown,
  ) =>
    appAs(tenantId, roles).request(`/admin/tenants/${target}/capabilities`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  it("lets a platform superadmin switch it on for one tenant and leaves the other alone", async () => {
    const res = await patchCapability(TENANT_NO_ROW, ["superadmin"], TENANT_B, {
      lineItems: true,
    });

    expect(res.status).toBe(200);
    expect(await capabilityOf(TENANT_B)).toBe(true);
    expect(await capabilityOf(TENANT_A)).toBe(true);
    expect(await capabilityOf(TENANT_NO_ROW)).toBeUndefined();

    const off = await patchCapability(TENANT_NO_ROW, ["superadmin"], TENANT_B, {
      lineItems: false,
    });
    expect(off.status).toBe(200);
    expect(await capabilityOf(TENANT_B)).toBe(false);
  });

  it("creates the settings row for a tenant that has none", async () => {
    const res = await patchCapability(TENANT_A, ["superadmin"], TENANT_NO_ROW, {
      lineItems: true,
    });

    expect(res.status).toBe(200);
    expect(await capabilityOf(TENANT_NO_ROW)).toBe(true);
    await db
      .update(tenantSettings)
      .set({ lineItemsEnabled: false })
      .where(eq(tenantSettings.tenantId, TENANT_NO_ROW));
  });

  it("refuses a tenant admin who tries to give their own tenant the capability", async () => {
    const res = await patchCapability(TENANT_B, ["admin"], TENANT_B, {
      lineItems: true,
    });

    expect(res.status).toBe(403);
    expect(await capabilityOf(TENANT_B)).toBe(false);
  });

  it("ignores a capability a tenant admin sends through the tenant settings route", async () => {
    const res = await appAs(TENANT_B, ["admin"]).request(
      "/admin/tenant-settings",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          defaultTimezone: "UTC",
          lineItems: true,
          lineItemsEnabled: true,
          capabilities: { lineItems: true },
        }),
      },
    );

    expect(res.status).toBe(200);
    expect(await capabilityOf(TENANT_B)).toBe(false);
  });

  it("shows a tenant admin their own capability and nobody else's", async () => {
    const res = await appAs(TENANT_A, ["admin"]).request(
      "/admin/tenant-settings",
    );

    const { data } = (await res.json()) as {
      data: { capabilities: { lineItems: boolean } };
    };
    expect(data.capabilities).toEqual({ lineItems: true });

    const other = await appAs(TENANT_B, ["admin"]).request(
      "/admin/tenant-settings",
    );
    const body = (await other.json()) as {
      data: { capabilities: { lineItems: boolean } };
    };
    expect(body.data.capabilities).toEqual({ lineItems: false });
  });
});
