/**
 * #1259 slice 3 (ADR-026): places that select records themselves and return their fields must not return
 * a line-items table's rows or the revision key. Real Postgres.
 *
 * The field type cannot be created through the engine for a tenant without the capability (the tenant capability is off by default), so the field
 * row is inserted directly, as module seed SQL would.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import {
  db,
  withTenantContext,
  withTenantAndUserContext,
  tenants,
  entityTypes,
  entityFields,
  entityInstances,
  entityRelations,
  outboxEvents,
} from "@platform/db";
import {
  collectUserDataBundle,
  createEntity,
  listChildInstances,
  searchEntities,
  setEntityInstanceSeverity,
  shapeFieldsForList,
} from "@platform/entity-engine";
import type { AuthContext } from "@platform/auth";
import { myTicketsHandler } from "../../src/routes/entities/my-tickets.js";

const TENANT = "aaaaaaaa-1259-4000-a000-0000000000d1";
const USER = "ro-user-1259";

const CONFIG = {
  columns: [
    { key: "code", label: "Code", type: "text", required: true },
    { key: "qty", label: "Qty", type: "number" },
    { key: "unit_price", label: "Unit price", type: "currency" },
    {
      key: "amount",
      label: "Amount",
      type: "currency",
      compute: "qty * unit_price",
    },
  ],
  totals: [{ column: "amount", aggregate: "sum" }],
};

let typeWithTable = "";
let typeWithout = "";
let tableRecord = "";
let plainRecord = "";

async function newType(label: string, withTable: boolean): Promise<string> {
  const [type] = await db
    .insert(entityTypes)
    .values({
      tenantId: TENANT,
      name: `ro_${label}_${Date.now()}`,
      plural: `ro_${label}s`,
      allowCustomFields: true,
    })
    .returning({ id: entityTypes.id });
  if (!type) throw new Error("type insert failed");
  await db.insert(entityFields).values([
    {
      entityTypeId: type.id,
      tenantId: TENANT,
      name: "title",
      label: "Title",
      fieldType: "text",
      config: {},
    },
    ...(withTable
      ? [
          {
            entityTypeId: type.id,
            tenantId: TENANT,
            name: "used",
            label: "Items used",
            fieldType: "line_items",
            config: CONFIG,
          },
        ]
      : []),
  ]);
  return type.id;
}

const as = <T>(
  fn: (
    tx: Parameters<Parameters<typeof withTenantContext>[1]>[0],
  ) => Promise<T>,
) => withTenantContext(TENANT, fn);

const ITEMS = [
  { code: "PL-1", qty: 2, unit_price: 100 },
  { code: "SC-2", qty: 3, unit_price: 50 },
];

/** What a table must look like in a list: a count and totals. No rows, no revision key. */
function expectSummary(value: unknown): void {
  expect(value).toEqual({
    rev: 1,
    rowCount: 2,
    totals: { amount: 350 },
  });
  expect(JSON.stringify(value)).not.toContain("PL-1");
}

beforeAll(async () => {
  await db
    .insert(tenants)
    .values({ id: TENANT, name: "#1259 ro", slug: `li-ro-${TENANT}` })
    .onConflictDoNothing();
  typeWithTable = await newType("tbl", true);
  typeWithout = await newType("plain", false);
  const withTable = await as((tx) =>
    createEntity(tx, TENANT, {
      entityTypeId: typeWithTable,
      fields: { title: "Hip kit marker", used: ITEMS },
      createdBy: USER,
      assignedTo: USER,
    }),
  );
  tableRecord = withTable.id;
  const plain = await as((tx) =>
    createEntity(tx, TENANT, {
      entityTypeId: typeWithout,
      fields: { title: "Hip kit marker plain" },
      createdBy: USER,
      assignedTo: USER,
    }),
  );
  plainRecord = plain.id;
  // The record with a table is a child of the plain one: any record can be put under a parent.
  await db.insert(entityRelations).values({
    tenantId: TENANT,
    fromInstanceId: plainRecord,
    toInstanceId: tableRecord,
    relationType: "parent_of",
  });
});

afterAll(async () => {
  const types = [typeWithTable, typeWithout];
  await db.delete(entityRelations).where(eq(entityRelations.tenantId, TENANT));
  await db.delete(outboxEvents).where(eq(outboxEvents.tenantId, TENANT));
  await db
    .delete(entityInstances)
    .where(inArray(entityInstances.entityTypeId, types));
  await db
    .delete(entityFields)
    .where(inArray(entityFields.entityTypeId, types));
  await db.delete(entityTypes).where(inArray(entityTypes.id, types));
  await db.delete(tenants).where(eq(tenants.id, TENANT));
});

describe("shapeFieldsForList", () => {
  it("returns a table as its count and totals and drops the revision key, for records of different types", async () => {
    const rows = await as((tx) =>
      tx
        .select({
          entityTypeId: entityInstances.entityTypeId,
          fields: entityInstances.fields,
        })
        .from(entityInstances)
        .where(inArray(entityInstances.id, [tableRecord, plainRecord])),
    );
    // The stored column really holds the rows and the revision key: this is what a route would leak.
    const stored = rows.find((r) => r.entityTypeId === typeWithTable);
    expect(JSON.stringify(stored?.fields)).toContain("PL-1");
    expect(stored?.fields).toHaveProperty("__rev");

    const shaped = await as((tx) =>
      shapeFieldsForList(
        tx,
        TENANT,
        rows.map((r) => ({
          entityTypeId: r.entityTypeId,
          fields: r.fields as Record<string, unknown>,
        })),
      ),
    );
    const withTable =
      shaped[rows.findIndex((r) => r.entityTypeId === typeWithTable)];
    expectSummary(withTable?.["used"]);
    expect(withTable).not.toHaveProperty("__rev");
    expect(withTable?.["title"]).toBe("Hip kit marker");
    const plain = shaped[rows.findIndex((r) => r.entityTypeId === typeWithout)];
    expect(plain).toEqual({ title: "Hip kit marker plain" });
  });

  it("returns nothing for no records and makes no query", async () => {
    expect(await as((tx) => shapeFieldsForList(tx, TENANT, []))).toEqual([]);
  });
});

describe("searchEntities", () => {
  it("returns a table as its count and totals, never its rows or the revision key", async () => {
    const page = await as((tx) =>
      searchEntities(tx, TENANT, {
        entityTypeId: typeWithTable,
        query: "Hip kit marker",
        limit: 10,
      }),
    );
    expect(page.data.map((r) => r.id)).toContain(tableRecord);
    const record = page.data.find((r) => r.id === tableRecord);
    expectSummary(record?.fields["used"]);
    expect(record?.fields).not.toHaveProperty("__rev");
  });
});

describe("listChildInstances", () => {
  it("returns a child's table as its count and totals, never its rows or the revision key", async () => {
    const page = await as((tx) => listChildInstances(tx, TENANT, plainRecord));
    const child = page.data.find((r) => r.id === tableRecord);
    expect(child).toBeDefined();
    expectSummary(child?.fields["used"]);
    expect(child?.fields).not.toHaveProperty("__rev");
  });
});

describe("setEntityInstanceSeverity (returned to PATCH /entities/:id/severity)", () => {
  it("returns the record shaped like a get: the table with its computed cells, revision and totals, and no raw revision key", async () => {
    const { instance } = await as((tx) =>
      setEntityInstanceSeverity(tx, TENANT, tableRecord, "high"),
    );
    expect(instance.severity).toBe("high");
    const table = instance.fields["used"] as {
      rev: number;
      rowCount: number;
      rows: Array<Record<string, unknown>>;
      totals: Record<string, number>;
    };
    // Shaped (a get's form), not the stored form: the computed `amount` is there and the revision is a
    // number of the table, not the engine's `__rev` map.
    expect(table.rev).toBe(1);
    expect(table.rowCount).toBe(2);
    expect(table.totals).toEqual({ amount: 350 });
    expect(table.rows.map((r) => r["amount"])).toEqual([200, 150]);
    expect(instance.fields).not.toHaveProperty("__rev");
  });
});

describe("the data-subject export", () => {
  it("never carries the engine's revision map or the access list, and keeps the subject's own table rows (a deliberate choice)", async () => {
    const bundle = await withTenantAndUserContext(TENANT, USER, (tx) =>
      collectUserDataBundle(tx, {
        tenantId: TENANT,
        userId: USER,
        rowLimit: 1000,
        includeAudit: false,
      }),
    );
    const record = bundle.data.entityInstances?.find(
      (r) => r["id"] === tableRecord,
    );
    expect(record).toBeDefined();
    const fields = record?.["fields"] as Record<string, unknown>;
    expect(fields).not.toHaveProperty("__rev");
    expect(fields).not.toHaveProperty("__accessUsers");
    // Held about the person, so given back in full: not a screen, and the owner can narrow it.
    expect(JSON.stringify(fields["used"])).toContain("PL-1");
  });
});

describe("GET /entities/my-tickets", () => {
  it("returns a table as its count and totals, never its rows", async () => {
    const app = new Hono<{ Variables: { auth: AuthContext } }>();
    app.use("*", async (c: Context, next: Next) => {
      c.set("auth", {
        tenantId: TENANT,
        userId: USER,
        roles: ["user"],
        email: "u@example.invalid",
      } as AuthContext);
      await next();
    });
    app.get("/my-tickets", ...myTicketsHandler);
    const res = await app.request("/my-tickets");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: {
        parentTickets: Array<{ id: string; fields: Record<string, unknown> }>;
      };
    };
    const ticket = body.data.parentTickets.find((t) => t.id === tableRecord);
    expect(ticket).toBeDefined();
    expectSummary(ticket?.fields["used"]);
    expect(JSON.stringify(body)).not.toContain("PL-1");
    expect(ticket?.fields).not.toHaveProperty("__rev");
  });
});
