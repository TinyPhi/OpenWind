/**
 * A column's sensitivity can change after records hold rows, and the change is audited (#1259 T4, spec
 * R5). Real Postgres and the real PATCH route; only auth is stood in for, as in
 * definition-edit-audit.isolation.test.ts. The field type cannot be created through the engine for a tenant without the capability
 * (the tenant capability is off by default), so the field is inserted directly.
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import {
  db,
  tenants,
  withTenantContext,
  adminAuditLog,
  entityTypes,
  entityFields,
  entityInstances,
} from "@platform/db";
import type { AuthContext } from "@platform/auth";
import { createEntity } from "@platform/entity-engine";

vi.mock("@platform/auth", () => ({
  requireAuth: () => async (_c: Context, next: Next) => {
    await next();
  },
  requireRole: () => async (_c: Context, next: Next) => {
    await next();
  },
}));

const { updateEntityFieldHandler } =
  await import("../../src/routes/entity-types/fields/update-field.js");

const TENANT = "aaaaaaaa-1259-4000-a000-000000000004";
const ADMIN = "u-1259-t4-admin";
const SECRET_NOTE = "ROW-VALUE-MUST-NOT-APPEAR-IN-AUDIT";
const SECRET_PRICE = 987654321;

let typeId: string;
let fieldId: string;

const column = (key: string, extra: Record<string, unknown> = {}) => ({
  key,
  label: key,
  type: key === "note" ? "text" : "number",
  ...extra,
});

function config(levels: Record<string, string | undefined> = {}) {
  return {
    columns: [
      column("qty", levels["qty"] ? { sensitivity: levels["qty"] } : {}),
      column(
        "unit_price",
        levels["unit_price"] ? { sensitivity: levels["unit_price"] } : {},
      ),
      column("note", levels["note"] ? { sensitivity: levels["note"] } : {}),
    ],
    totals: [{ column: "qty", aggregate: "sum" }],
  };
}

function app(): Hono<{ Variables: { auth: AuthContext; typeId: string } }> {
  const a = new Hono<{ Variables: { auth: AuthContext; typeId: string } }>();
  a.use("*", async (c, next) => {
    c.set("auth", {
      tenantId: TENANT,
      userId: ADMIN,
      roles: ["admin"],
      email: "admin@example.com",
    });
    c.set("typeId", typeId);
    await next();
  });
  a.patch("/fields/:fieldId", ...updateEntityFieldHandler);
  return a;
}

async function patch(body: unknown): Promise<{ status: number }> {
  const res = await app().request(`/fields/${fieldId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  await res.text();
  return { status: res.status };
}

interface Entry {
  action: string;
  actorId: string;
  beforeSnapshot: Record<string, unknown> | null;
  afterSnapshot: Record<string, unknown> | null;
  metadata: Record<string, unknown> | null;
}

async function entries(): Promise<Entry[]> {
  const rows = await withTenantContext(TENANT, (tx) =>
    tx
      .select()
      .from(adminAuditLog)
      .where(eq(adminAuditLog.tenantId, TENANT))
      .orderBy(adminAuditLog.createdAt),
  );
  return rows as unknown as Entry[];
}

async function storedConfig(): Promise<unknown> {
  const [row] = await db
    .select({ config: entityFields.config })
    .from(entityFields)
    .where(eq(entityFields.id, fieldId));
  return row?.config;
}

async function storedRows(): Promise<unknown[]> {
  const rows = await db
    .select({ fields: entityInstances.fields })
    .from(entityInstances)
    .where(eq(entityInstances.tenantId, TENANT));
  return rows.map((r) => r.fields);
}

async function setStoredConfig(value: unknown): Promise<void> {
  await db
    .update(entityFields)
    .set({ config: value as Record<string, unknown> })
    .where(eq(entityFields.id, fieldId));
}

async function cleanup(): Promise<void> {
  await db.delete(adminAuditLog).where(eq(adminAuditLog.tenantId, TENANT));
  await db.delete(entityInstances).where(eq(entityInstances.tenantId, TENANT));
  await db.delete(entityFields).where(eq(entityFields.tenantId, TENANT));
  await db.delete(entityTypes).where(eq(entityTypes.tenantId, TENANT));
  await db.delete(tenants).where(eq(tenants.id, TENANT));
}

beforeAll(async () => {
  await cleanup();
  await db
    .insert(tenants)
    .values({ id: TENANT, name: "#1259 T4", slug: `li-audit-${TENANT}` })
    .onConflictDoNothing();
  const [type] = await db
    .insert(entityTypes)
    .values({
      tenantId: TENANT,
      name: `li_audit_${Date.now()}`,
      plural: "li_audits",
      allowCustomFields: true,
    })
    .returning({ id: entityTypes.id });
  if (!type) throw new Error("type insert failed");
  typeId = type.id;
  const [field] = await db
    .insert(entityFields)
    .values({
      entityTypeId: typeId,
      tenantId: TENANT,
      name: "used",
      label: "Items used",
      fieldType: "line_items",
      config: config(),
    })
    .returning({ id: entityFields.id });
  if (!field) throw new Error("field insert failed");
  fieldId = field.id;
  // Records that hold rows: a column's level is edited while data exists.
  await withTenantContext(TENANT, (tx) =>
    createEntity(tx, TENANT, {
      entityTypeId: typeId,
      fields: {
        used: [{ qty: 3, unit_price: SECRET_PRICE, note: SECRET_NOTE }],
      },
      createdBy: "u-1",
    }),
  );
});

beforeEach(async () => {
  await setStoredConfig(config());
  // append-only for app_user, so the superuser connection does the clean-up
  await db.delete(adminAuditLog).where(eq(adminAuditLog.tenantId, TENANT));
});

afterAll(cleanup);

describe("changing a column's sensitivity while records hold rows (R5)", () => {
  it("is allowed in every direction and stores the new definition", async () => {
    const rowsBefore = await storedRows();
    expect(rowsBefore).toHaveLength(1);

    expect(
      (await patch({ config: config({ unit_price: "financial" }) })).status,
    ).toBe(200);
    expect(await storedConfig()).toEqual(config({ unit_price: "financial" }));

    expect(
      (await patch({ config: config({ unit_price: "public" }) })).status,
    ).toBe(200);
    expect(await storedConfig()).toEqual(config({ unit_price: "public" }));

    expect((await patch({ config: config() })).status).toBe(200);
    expect(await storedConfig()).toEqual(config());

    // the stored rows are not touched by any of it
    expect(await storedRows()).toEqual(rowsBefore);
  });

  it("refuses an unknown level and stores nothing and writes nothing", async () => {
    const res = await patch({ config: config({ unit_price: "secret" }) });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(await storedConfig()).toEqual(config());
    expect(await entries()).toEqual([]);
  });
});

describe("the change is written to the definition-edit audit (R5)", () => {
  it("names each column whose level changed, with the old and new level", async () => {
    await setStoredConfig(config({ note: "pii" }));
    const res = await patch({
      config: config({ qty: "internal", unit_price: "financial" }),
    });
    expect(res.status).toBe(200);

    const written = (await entries()).filter(
      (e) => e.action === "entity_field.updated",
    );
    expect(written).toHaveLength(1);
    const [entry] = written;
    expect(entry?.actorId).toBe(ADMIN);
    expect(entry?.metadata).toMatchObject({
      entityTypeId: typeId,
      fieldName: "used",
      changed: ["config"],
      columnSensitivity: [
        { column: "qty", old: null, new: "internal" },
        { column: "unit_price", old: null, new: "financial" },
        { column: "note", old: "pii", new: null },
      ],
    });
    // the whole old and new definitions are in the entry too, as for any config edit
    expect(entry?.beforeSnapshot).toMatchObject({
      config: config({ note: "pii" }),
    });
    expect(entry?.afterSnapshot).toMatchObject({
      config: config({ qty: "internal", unit_price: "financial" }),
    });
  });

  it("writes no columnSensitivity for an edit that changes no column's level", async () => {
    const res = await patch({
      config: {
        ...config(),
        columns: config().columns.map((c) => ({ ...c, label: `${c.key}!` })),
      },
    });
    expect(res.status).toBe(200);
    const [entry] = (await entries()).filter(
      (e) => e.action === "entity_field.updated",
    );
    expect(entry?.metadata).toMatchObject({ changed: ["config"] });
    expect(entry?.metadata).not.toHaveProperty("columnSensitivity");
  });

  it("writes nothing for an edit that changes nothing", async () => {
    expect((await patch({ config: config() })).status).toBe(200);
    expect(await entries()).toEqual([]);
  });

  it("holds definitions only: no stored row value appears in the entry", async () => {
    await patch({ config: config({ unit_price: "financial", note: "pii" }) });
    const text = JSON.stringify(await entries());
    expect(text).not.toContain(SECRET_NOTE);
    expect(text).not.toContain(String(SECRET_PRICE));
  });

  it("leaves no entry when the edit is refused (rolled back with the write)", async () => {
    // a column cannot change type: the edit is refused after the audit input is read
    const res = await patch({
      config: {
        ...config({ unit_price: "financial" }),
        columns: config({ unit_price: "financial" }).columns.map((c) =>
          c.key === "qty" ? { ...c, type: "text" } : c,
        ),
      },
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await entries()).toEqual([]);
    expect(await storedConfig()).toEqual(config());
  });
});
