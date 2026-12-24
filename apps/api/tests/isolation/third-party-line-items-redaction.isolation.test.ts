/**
 * What a third party sees of a line-items table (#1259 T3, spec R4, ADR-026 Amendment 1).
 *
 * Real Postgres, RLS + app_user enforced. The partner routes (get, list, create) are mounted as they are
 * in production; `actingPerson` is set by a stub, as in the other third-party isolation suites. The
 * field type cannot be created through the engine for a tenant without the capability (the tenant capability is off by default), so the fields
 * are inserted directly, as line-items-engine.isolation.test.ts does.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import { eq } from "drizzle-orm";
import {
  db,
  tenants,
  entityTypes,
  entityFields,
  workflows,
  workflowStates,
  adminAuditLog,
  apiKeys,
  withTenantContext,
} from "@platform/db";
import { createEntity, getEntity } from "@platform/entity-engine";
import { hashApiKey } from "@platform/auth";
import type { AuthContext, ActingPersonContext } from "@platform/auth";
import {
  createThirdPartyTicketHandler,
  getThirdPartyTicketHandler,
} from "../../src/routes/third-party/tickets.js";
import { listThirdPartyTicketsHandler } from "../../src/routes/third-party/list-tickets.js";

import type * as ZitadelManagement from "../../src/lib/zitadel-management.js";
vi.mock("../../src/lib/zitadel-management.js", async (importOriginal) => {
  const real = await importOriginal<typeof ZitadelManagement>();
  return {
    ...real,
    listOrgUsers: async () => [
      {
        userId: "some-assignee",
        email: "some-assignee@example.com",
        displayName: "some-assignee",
        loginName: "some-assignee",
        phone: undefined,
      },
    ],
  };
});

const TENANT = "13131313-0000-4000-a000-000000001259";
const API_KEY_ID = "44444444-4444-4444-4444-444444441259";
const PERSON = "li-partner-person";
const R = "[REDACTED]";

const COLUMNS = [
  { key: "code", label: "Code", type: "text", required: true },
  { key: "qty", label: "Qty", type: "number" },
  {
    key: "unit_price",
    label: "Unit price",
    type: "currency",
    sensitivity: "financial",
  },
  {
    key: "amount",
    label: "Amount",
    type: "currency",
    compute: "qty * unit_price",
  },
  { key: "note", label: "Note", type: "text", sensitivity: "pii" },
];
const TOTALS = [
  { column: "qty", aggregate: "sum" },
  { column: "amount", aggregate: "sum" },
];
const PLAIN_COLUMNS = COLUMNS.map(
  ({ key, label, type, ...rest }: Record<string, unknown>) => ({
    key,
    label,
    type,
    ...("required" in rest ? { required: rest["required"] } : {}),
    ...("compute" in rest ? { compute: rest["compute"] } : {}),
  }),
);

const ITEMS = [
  { code: "PL-1", qty: 1, unit_price: 18500, note: "left at the side gate" },
  { code: "SC-2", qty: 8, unit_price: 1200, note: "ask for Mrs Rao" },
];
const RAW_VALUES = [
  "18500",
  "1200",
  "left at the side gate",
  "ask for Mrs Rao",
];

type Table = {
  rev: number;
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  totals: Record<string, number | null>;
};

let tableWorkflowId: string;

async function newType(
  label: string,
  opts: {
    columns: unknown[];
    fieldSensitivity?: "public" | "pii" | "financial";
  },
): Promise<{ typeId: string; workflowId: string; fieldId: string }> {
  const [type] = await db
    .insert(entityTypes)
    .values({
      tenantId: TENANT,
      name: `li_partner_${label}_${Date.now()}`,
      plural: `li_partner_${label}s`,
      allowCustomFields: true,
    })
    .returning({ id: entityTypes.id });
  if (!type) throw new Error("type insert failed");
  const [field] = await db
    .insert(entityFields)
    .values({
      entityTypeId: type.id,
      tenantId: TENANT,
      name: "used",
      label: "Items used",
      fieldType: "line_items",
      config: { columns: opts.columns, totals: TOTALS },
      sensitivity: opts.fieldSensitivity ?? "public",
    })
    .returning({ id: entityFields.id });
  if (!field) throw new Error("field insert failed");
  const [workflow] = await db
    .insert(workflows)
    .values({
      tenantId: TENANT,
      entityTypeId: type.id,
      name: `LI partner ${label}`,
      initialState: "open",
    })
    .returning({ id: workflows.id });
  if (!workflow) throw new Error("workflow insert failed");
  await db.insert(workflowStates).values({
    tenantId: TENANT,
    workflowId: workflow.id,
    name: "open",
    label: "Open",
    sortOrder: 0,
  });
  return { typeId: type.id, workflowId: workflow.id, fieldId: field.id };
}

async function makeRecord(typeId: string, workflowId: string): Promise<string> {
  const created = await withTenantContext(TENANT, (tx) =>
    createEntity(tx, TENANT, {
      entityTypeId: typeId,
      workflowId,
      currentState: "open",
      fields: { used: ITEMS },
      createdBy: PERSON,
    }),
  );
  return created.id;
}

let tableRecord: string;
let plainRecord: string;
let taggedRecord: string;
let brokenRecord: string;

beforeAll(async () => {
  await db
    .insert(tenants)
    .values({ id: TENANT, name: "#1259 T3", slug: `li-partner-${TENANT}` })
    .onConflictDoNothing();
  await db.insert(apiKeys).values({
    id: API_KEY_ID,
    tenantId: TENANT,
    name: "LI partner redaction test key",
    keyHash: hashApiKey(`sk_li_partner_${TENANT}`),
    scopesFormat: "action",
    scopes: ["entity:ticket:read", "entity:ticket:create"],
    oidcClientId: "li-partner-client",
  });

  const table = await newType("table", { columns: COLUMNS });
  tableWorkflowId = table.workflowId;
  tableRecord = await makeRecord(table.typeId, table.workflowId);

  const plain = await newType("plain", { columns: PLAIN_COLUMNS });
  plainRecord = await makeRecord(plain.typeId, plain.workflowId);

  const tagged = await newType("tagged", {
    columns: PLAIN_COLUMNS,
    fieldSensitivity: "financial",
  });
  taggedRecord = await makeRecord(tagged.typeId, tagged.workflowId);

  const broken = await newType("broken", { columns: COLUMNS });
  brokenRecord = await makeRecord(broken.typeId, broken.workflowId);
  // The definition becomes unreadable after the rows were written.
  await db
    .update(entityFields)
    .set({ config: { columns: "not a list" } })
    .where(eq(entityFields.id, broken.fieldId));
});

afterAll(async () => {
  await db.delete(adminAuditLog).where(eq(adminAuditLog.tenantId, TENANT));
  await db.delete(apiKeys).where(eq(apiKeys.id, API_KEY_ID));
  await db.delete(tenants).where(eq(tenants.id, TENANT));
});

type Vars = {
  Variables: { auth: AuthContext; actingPerson: ActingPersonContext };
};

function app() {
  const a = new Hono<Vars>();
  a.use("*", async (c: Context<Vars>, next: Next) => {
    c.set("auth", {
      userId: `apikey:${API_KEY_ID}`,
      tenantId: TENANT,
      roles: ["entity:ticket:read", "entity:ticket:create"],
      email: "",
      displayName: "API Key",
      orgId: "org-li",
    });
    c.set("actingPerson", {
      userId: PERSON,
      email: "p@example.com",
      displayName: PERSON,
      orgId: "org-li",
    });
    await next();
  });
  a.get("/tickets/:id", ...getThirdPartyTicketHandler);
  a.get("/workflows/:workflowId/tickets", ...listThirdPartyTicketsHandler);
  a.post("/tickets", ...createThirdPartyTicketHandler);
  return a;
}

async function partnerGet(
  id: string,
): Promise<{ text: string; used: unknown }> {
  const res = await app().request(`/tickets/${id}`);
  expect(res.status).toBe(200);
  const text = await res.text();
  const body = JSON.parse(text) as {
    data: { fields: Record<string, unknown> };
  };
  return { text, used: body.data.fields["used"] };
}

async function internalTable(id: string): Promise<Table> {
  const e = await withTenantContext(TENANT, (tx) => getEntity(tx, TENANT, id));
  return e.fields["used"] as Table;
}

describe("a partner get of a record with a line-items table (R4)", () => {
  it("returns every row with its id, the redacted columns' cells replaced, and the count and totals kept", async () => {
    const { used, text } = await partnerGet(tableRecord);
    const inside = await internalTable(tableRecord);
    const table = used as Table;

    expect(table.rowCount).toBe(2);
    expect(table.totals).toEqual(inside.totals);
    expect(table.rows.map((r) => r["id"])).toEqual(
      inside.rows.map((r) => r["id"]),
    );
    expect(table.rows.map((r) => r["code"])).toEqual(["PL-1", "SC-2"]);
    expect(table.rows.map((r) => r["qty"])).toEqual([1, 8]);
    for (const row of table.rows) {
      expect(row["unit_price"]).toBe(R); // tagged financial
      expect(row["amount"]).toBe(R); // computed from a financial column
      expect(row["note"]).toBe(R); // tagged pii
    }
    for (const raw of RAW_VALUES) expect(text).not.toContain(raw);
  });

  it("keeps the cell keys, so a reader can tell a cell exists", async () => {
    const { used } = await partnerGet(tableRecord);
    for (const row of (used as Table).rows) {
      expect(Object.keys(row).sort()).toEqual(
        ["amount", "code", "id", "note", "qty", "unit_price"].sort(),
      );
    }
  });

  it("does not change what an agent or admin reads: the same record still has every cell", async () => {
    const inside = await internalTable(tableRecord);
    expect(inside.rows.map((r) => r["unit_price"])).toEqual([18500, 1200]);
    expect(inside.rows.map((r) => r["note"])).toEqual([
      "left at the side gate",
      "ask for Mrs Rao",
    ]);
    expect(inside.rows.map((r) => r["amount"])).toEqual([18500, 9600]);
  });

  it("returns exactly what the engine returns when no column has a level and the table is not tagged", async () => {
    const { used } = await partnerGet(plainRecord);
    const inside = await internalTable(plainRecord);
    expect(used).toEqual(inside);
  });

  it("replaces a table tagged financial as a whole, as before this change", async () => {
    const { used, text } = await partnerGet(taggedRecord);
    expect(used).toBe(R); // the field-level pass already replaced the whole table
    for (const raw of RAW_VALUES) expect(text).not.toContain(raw);
  });

  it("returns the table as a whole as [REDACTED] when its stored definition can no longer be read", async () => {
    const { used, text } = await partnerGet(brokenRecord);
    expect(used).toBe(R);
    for (const raw of RAW_VALUES) expect(text).not.toContain(raw);
    for (const code of ["PL-1", "SC-2"]) expect(text).not.toContain(code);
  });
});

describe("a partner list (R4)", () => {
  it("returns the count and totals only, never rows", async () => {
    const res = await app().request(`/workflows/${tableWorkflowId}/tickets`);
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text) as {
      data: Array<{ id: string; fields: Record<string, unknown> }>;
    };
    const mine = body.data.find((t) => t.id === tableRecord);
    expect(mine).toBeDefined();
    const used = mine?.fields["used"] as Record<string, unknown>;
    expect(used["rowCount"]).toBe(2);
    expect(used).not.toHaveProperty("rows");
    for (const raw of RAW_VALUES) expect(text).not.toContain(raw);
  });
});

describe("a partner create (R4)", () => {
  it("returns the new record's table with the same cells redacted", async () => {
    const res = await app().request("/tickets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workflowId: tableWorkflowId,
        fields: { used: ITEMS },
        assignedTo: "some-assignee",
        dueDate: new Date(Date.now() + 7 * 86_400_000).toISOString(),
        remark: "created through the partner API",
      }),
    });
    const text = await res.text();
    expect(res.status).toBe(201);
    const used = (
      JSON.parse(text) as { data: { fields: Record<string, unknown> } }
    ).data.fields["used"] as Table;
    expect(used.rowCount).toBe(2);
    for (const row of used.rows) {
      expect(row["unit_price"]).toBe(R);
      expect(row["amount"]).toBe(R);
      expect(row["note"]).toBe(R);
    }
    expect(used.rows.map((r) => r["code"])).toEqual(["PL-1", "SC-2"]);
    for (const raw of RAW_VALUES) expect(text).not.toContain(raw);
  });
});
