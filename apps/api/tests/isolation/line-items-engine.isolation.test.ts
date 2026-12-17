/**
 * Issue #1259 slice 2b (ADR-026): the engine's create, update, get and list paths for a line-items
 * field, against a real Postgres.
 *
 * The field type cannot be created through the engine yet (LINE_ITEMS_FIELD_ENABLED is off until every
 * read surface is shaped), so the field row is inserted directly, as module seed SQL would.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import {
  db,
  withTenantContext,
  tenants,
  entityTypes,
  entityFields,
  entityInstances,
  outboxEvents,
} from "@platform/db";
import {
  createEntity,
  getEntity,
  listEntities,
  updateEntity,
  bulkCreateEntities,
  bulkUpdateEntities,
  addEntityField,
  updateEntityField,
  deleteEntity,
  registerEntityAuditHook,
  type EntityAuditHookParams,
} from "@platform/entity-engine";
import { executeTransition, WorkflowError } from "@platform/workflow-engine";

const TENANT = "aaaaaaaa-1259-4000-a000-0000000000c1";
let typeId = "";
let requiredTypeId = "";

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
  totals: [
    { column: "qty", aggregate: "sum" },
    { column: "amount", aggregate: "sum" },
  ],
};

async function newType(label: string, tableRequired: boolean): Promise<string> {
  const [type] = await db
    .insert(entityTypes)
    .values({
      tenantId: TENANT,
      name: `line_items_${label}_${Date.now()}`,
      plural: `line_items_${label}s`,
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
    {
      entityTypeId: type.id,
      tenantId: TENANT,
      name: "used",
      label: "Items used",
      fieldType: "line_items",
      config: CONFIG,
      isRequired: tableRequired,
    },
  ]);
  return type.id;
}

const as = <T>(
  fn: (
    tx: Parameters<Parameters<typeof withTenantContext>[1]>[0],
  ) => Promise<T>,
) => withTenantContext(TENANT, fn);

type Table = {
  rev: number;
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  totals: Record<string, number | null>;
};
const tableOf = (fields: Record<string, unknown>): Table =>
  fields["used"] as Table;

const THREE_ITEMS = [
  { code: "PL-1", qty: 1, unit_price: 18500 },
  { code: "SC-2", qty: 8, unit_price: 1200 },
  { code: "LS-3", qty: 2, unit_price: 1500 },
];

const audit: EntityAuditHookParams[] = [];

async function make(
  fields: Record<string, unknown> = {},
  type = typeId,
): Promise<string> {
  const created = await as((tx) =>
    createEntity(tx, TENANT, {
      entityTypeId: type,
      fields: { title: "t", ...fields },
      createdBy: "u-1",
    }),
  );
  return created.id;
}

beforeAll(async () => {
  await db
    .insert(tenants)
    .values({ id: TENANT, name: "#1259", slug: `li-engine-${TENANT}` })
    .onConflictDoNothing();
  typeId = await newType("opt", false);
  requiredTypeId = await newType("req", true);
  registerEntityAuditHook((p) => {
    audit.push(p);
    return Promise.resolve();
  });
});

beforeEach(() => {
  audit.length = 0;
});

afterAll(async () => {
  const types = [typeId, requiredTypeId];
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

describe("create (#1259)", () => {
  it("stores the rows with server ids and revision 1, and returns the owner's example computed: 11 pieces, 31,100", async () => {
    const created = await as((tx) =>
      createEntity(tx, TENANT, {
        entityTypeId: typeId,
        fields: { title: "case", used: THREE_ITEMS },
        createdBy: "u-1",
      }),
    );
    const table = tableOf(created.fields);
    expect(table.rev).toBe(1);
    expect(table.rowCount).toBe(3);
    expect(table.totals).toEqual({ qty: 11, amount: 31100 });
    expect(table.rows.map((r) => r["amount"])).toEqual([18500, 9600, 3000]);
    expect(table.rows.every((r) => typeof r["id"] === "string")).toBe(true);
    expect(created.fields).not.toHaveProperty("__rev");

    const [stored] = await db
      .select({ fields: entityInstances.fields })
      .from(entityInstances)
      .where(eq(entityInstances.id, created.id));
    const raw = stored?.fields as Record<string, unknown>;
    expect(raw["__rev"]).toEqual({ used: 1 });
    expect((raw["used"] as unknown[]).length).toBe(3);
    // Computed cells are never stored.
    expect(JSON.stringify(raw["used"])).not.toContain("amount");
  });

  it("refuses a bad row, naming the row and column, and stores nothing", async () => {
    await expect(
      as((tx) =>
        createEntity(tx, TENANT, {
          entityTypeId: typeId,
          fields: { title: "x", used: [{ code: "A", qty: "many" }] },
          createdBy: "u-1",
        }),
      ),
    ).rejects.toMatchObject({
      fields: [expect.objectContaining({ field: "used[0].qty" })],
    });
  });

  it("stores an empty table as null, and the record reads it as no rows at revision 1", async () => {
    const created = await as((tx) =>
      createEntity(tx, TENANT, {
        entityTypeId: typeId,
        fields: { title: "x", used: [] },
        createdBy: "u-1",
      }),
    );
    expect(tableOf(created.fields)).toMatchObject({
      rev: 1,
      rowCount: 0,
      rows: [],
    });
    const [stored] = await db
      .select({ fields: entityInstances.fields })
      .from(entityInstances)
      .where(eq(entityInstances.id, created.id));
    expect((stored?.fields as Record<string, unknown>)["used"]).toBeNull();
  });

  it("a required table needs at least one row", async () => {
    for (const fields of [{ title: "x" }, { title: "x", used: [] }]) {
      await expect(
        as((tx) =>
          createEntity(tx, TENANT, {
            entityTypeId: requiredTypeId,
            fields,
            createdBy: "u-1",
          }),
        ),
      ).rejects.toMatchObject({
        fields: [expect.objectContaining({ field: "used", code: "REQUIRED" })],
      });
    }
    await expect(
      as((tx) =>
        createEntity(tx, TENANT, {
          entityTypeId: requiredTypeId,
          fields: { title: "x", used: [{ code: "A" }] },
          createdBy: "u-1",
        }),
      ),
    ).resolves.toBeDefined();
  });

  it("a client cannot send the revision key", async () => {
    await expect(
      as((tx) =>
        createEntity(tx, TENANT, {
          entityTypeId: typeId,
          fields: { title: "x", __rev: { used: 99 } },
          createdBy: "u-1",
        }),
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("the audit entry and the outbox event carry a summary, never the rows (R15)", async () => {
    const id = await make({ used: THREE_ITEMS });
    const after = audit.find((a) => a.resourceId === id)?.afterSnapshot as
      | Record<string, unknown>
      | undefined;
    expect(after?.["used"]).toMatchObject({
      rev: 1,
      rowCount: 3,
      totals: { qty: 11, amount: 31100 },
    });
    expect(after).not.toHaveProperty("__rev");
    expect(JSON.stringify(after)).not.toContain("PL-1");

    const outbox = await db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.tenantId, TENANT));
    const created = outbox.filter((e) =>
      JSON.stringify(e.payload).includes(id),
    );
    expect(created.length).toBeGreaterThan(0);
    for (const e of created) {
      const text = JSON.stringify(e.payload);
      expect(text).not.toContain("PL-1");
      expect(text).not.toContain("__rev");
    }
  });
});

describe("get and list (#1259)", () => {
  it("get returns the rows and computed cells with the revision; the revision key is never in a read", async () => {
    const id = await make({ used: THREE_ITEMS });
    const got = await as((tx) => getEntity(tx, TENANT, id));
    expect(tableOf(got.fields).rows).toHaveLength(3);
    expect(tableOf(got.fields).rev).toBe(1);
    expect(got.fields).not.toHaveProperty("__rev");
  });

  it("list returns the count and totals and no rows, and no revision key", async () => {
    await make({ used: THREE_ITEMS });
    const page = await as((tx) =>
      listEntities(tx, TENANT, { entityTypeId: typeId, limit: 50 }),
    );
    expect(page.data.length).toBeGreaterThan(0);
    for (const item of page.data) {
      expect(item.fields).not.toHaveProperty("__rev");
      const t = item.fields["used"] as Record<string, unknown> | undefined;
      if (t !== undefined) {
        expect(t).not.toHaveProperty("rows");
        expect(t).toHaveProperty("rowCount");
        expect(t).toHaveProperty("totals");
      }
    }
  });

  it("a record that never had a table reports it empty at revision 0", async () => {
    const id = await make({});
    const got = await as((tx) => getEntity(tx, TENANT, id));
    expect(tableOf(got.fields)).toEqual({
      rev: 0,
      rows: [],
      rowCount: 0,
      totals: { qty: 0, amount: 0 },
    });
  });

  it("a list entry for a record that never had a table shows it empty at revision 0 and carries no revision key", async () => {
    const id = await make({});
    const page = await as((tx) =>
      listEntities(tx, TENANT, { entityTypeId: typeId, limit: 200 }),
    );
    const item = page.data.find((i) => i.id === id);
    expect(item?.fields["used"]).toEqual({
      rev: 0,
      rowCount: 0,
      totals: { qty: 0, amount: 0 },
    });
    expect(item?.fields).not.toHaveProperty("__rev");
  });
});

describe("a field edit and a concurrent writer (#1338, ADR-002)", () => {
  it("an edit that starts while another writer holds the row waits for it, and keeps what that writer stored", async () => {
    const id = await make({});
    let edit: Promise<unknown> | undefined;
    await as(async (holderTx) => {
      await holderTx.execute(
        sql`UPDATE entity_instances SET fields = fields || '{"note": "from the holder"}'::jsonb WHERE id = ${id}::uuid`,
      );
      // Started while the holder's change is uncommitted: with the row locked before the read, the edit
      // reads after the holder commits and merges onto it; without the lock it would read the old row and
      // write that back over the holder's change.
      edit = as((editTx) =>
        updateEntity(editTx, TENANT, id, { fields: { title: "edited" } }),
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    await edit;
    const got = await as((tx) => getEntity(tx, TENANT, id));
    expect(got.fields["title"]).toBe("edited");
    expect(got.fields["note"]).toBe("from the holder");
  });

  it("documents the outcome for a caller: a transition started while a PATCH of a non-table field holds the row fails with TRANSITION_LOCKED, and the edit still commits", async () => {
    // Not a test of the lock itself: the edit has already written when the transition starts, so its
    // UPDATE holds the row whether or not the earlier read locked it (the test above covers that).
    const id = await make({});
    let overlap: unknown;
    await as(async (editTx) => {
      await updateEntity(editTx, TENANT, id, {
        fields: { title: "edited while locked" },
      });
      overlap = await as((transitionTx) =>
        executeTransition(transitionTx, TENANT, {
          instanceId: id,
          transitionId: "00000000-0000-4000-8000-000000000000",
          actorId: "u-1",
        }),
      ).catch((err: unknown) => err);
    });
    expect(overlap).toBeInstanceOf(WorkflowError);
    expect((overlap as WorkflowError).code).toBe("TRANSITION_LOCKED");
    const got = await as((tx) => getEntity(tx, TENANT, id));
    expect(got.fields["title"]).toBe("edited while locked");
  });
});

describe("update (#1259, R13)", () => {
  it("refuses a write with no revision, and stores nothing", async () => {
    const id = await make({ used: THREE_ITEMS });
    await expect(
      as((tx) =>
        updateEntity(tx, TENANT, id, { fields: { used: [{ code: "X" }] } }),
      ),
    ).rejects.toMatchObject({ code: "EXPECTED_REV_REQUIRED" });
    expect(
      tableOf((await as((tx) => getEntity(tx, TENANT, id))).fields).rowCount,
    ).toBe(3);
  });

  it("refuses a stale revision, naming the current one, and stores nothing", async () => {
    const id = await make({ used: THREE_ITEMS });
    await expect(
      as((tx) =>
        updateEntity(tx, TENANT, id, {
          fields: { used: [{ code: "X" }] },
          expectedRevs: { used: 7 },
        }),
      ),
    ).rejects.toMatchObject({
      code: "STALE_WRITE",
      meta: { field: "used", currentRev: 1 },
    });
    expect(
      tableOf((await as((tx) => getEntity(tx, TENANT, id))).fields).rowCount,
    ).toBe(3);
  });

  it("accepts the current revision, keeps row ids, and raises the revision by exactly one", async () => {
    const id = await make({ used: THREE_ITEMS });
    const before = tableOf(
      (await as((tx) => getEntity(tx, TENANT, id))).fields,
    );
    const first = before.rows[0] as Record<string, unknown>;
    const updated = await as((tx) =>
      updateEntity(tx, TENANT, id, {
        fields: {
          used: [{ id: first["id"], code: "PL-1", qty: 2, unit_price: 18500 }],
        },
        expectedRevs: { used: 1 },
      }),
    );
    const t = tableOf(updated.fields);
    expect(t.rev).toBe(2);
    expect(t.rowCount).toBe(1);
    expect(t.rows[0]?.["id"]).toBe(first["id"]);
    expect(t.totals).toEqual({ qty: 2, amount: 37000 });
  });

  it("refuses a row id the table does not have", async () => {
    const id = await make({ used: THREE_ITEMS });
    await expect(
      as((tx) =>
        updateEntity(tx, TENANT, id, {
          fields: {
            used: [{ id: "00000000-0000-4000-8000-000000000000", code: "X" }],
          },
          expectedRevs: { used: 1 },
        }),
      ),
    ).rejects.toMatchObject({
      fields: [expect.objectContaining({ code: "UNKNOWN_ROW_ID" })],
    });
  });

  it("an edit to another field needs no revision and cannot conflict, and leaves the table and its revision alone", async () => {
    const id = await make({ used: THREE_ITEMS });
    const updated = await as((tx) =>
      updateEntity(tx, TENANT, id, { fields: { title: "renamed" } }),
    );
    expect(updated.fields["title"]).toBe("renamed");
    expect(tableOf(updated.fields).rev).toBe(1);
    expect(tableOf(updated.fields).rowCount).toBe(3);
  });

  it("two simultaneous writes at the same revision: exactly one gets through", async () => {
    const id = await make({ used: THREE_ITEMS });
    const write = (code: string) =>
      as((tx) =>
        updateEntity(tx, TENANT, id, {
          fields: { used: [{ code }] },
          expectedRevs: { used: 1 },
        }),
      );
    const results = await Promise.allSettled([write("A"), write("B")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected",
    );
    expect(rejected[0]?.reason).toMatchObject({ code: "STALE_WRITE" });
    expect(
      tableOf((await as((tx) => getEntity(tx, TENANT, id))).fields).rev,
    ).toBe(2);
  });

  it("a write elsewhere while a table is edited does not make the table save conflict (no false conflict)", async () => {
    const id = await make({ used: THREE_ITEMS });
    await as((tx) =>
      updateEntity(tx, TENANT, id, { fields: { title: "edited elsewhere" } }),
    );
    await expect(
      as((tx) =>
        updateEntity(tx, TENANT, id, {
          fields: { used: [{ code: "ONE" }] },
          expectedRevs: { used: 1 },
        }),
      ),
    ).resolves.toBeDefined();
  });

  it("clearing the table with null stores null, raises the revision, and refuses it for a required table", async () => {
    const id = await make({ used: THREE_ITEMS });
    const cleared = await as((tx) =>
      updateEntity(tx, TENANT, id, {
        fields: { used: null },
        expectedRevs: { used: 1 },
      }),
    );
    expect(tableOf(cleared.fields)).toMatchObject({ rev: 2, rowCount: 0 });

    const reqId = await make({ used: [{ code: "A" }] }, requiredTypeId);
    await expect(
      as((tx) =>
        updateEntity(tx, TENANT, reqId, {
          fields: { used: [] },
          expectedRevs: { used: 1 },
        }),
      ),
    ).rejects.toMatchObject({
      fields: [expect.objectContaining({ code: "REQUIRED" })],
    });
  });

  it("the audit entry shows count, totals and a row-level diff, and a rotated-away row is named by id", async () => {
    const id = await make({ used: THREE_ITEMS });
    const [r1, r2] = tableOf(
      (await as((tx) => getEntity(tx, TENANT, id))).fields,
    ).rows;
    audit.length = 0;
    await as((tx) =>
      updateEntity(tx, TENANT, id, {
        fields: {
          used: [
            { id: r1?.["id"], code: "PL-1", qty: 1, unit_price: 18500 },
            { id: r2?.["id"], code: "SC-2", qty: 6, unit_price: 1200 },
          ],
        },
        expectedRevs: { used: 1 },
      }),
    );
    const entry = audit.find(
      (a) => a.resourceId === id && a.action === "updated",
    );
    const after = entry?.afterSnapshot?.["used"] as Record<string, unknown>;
    expect(after).toMatchObject({ rev: 2, rowCount: 2 });
    expect(after["diff"]).toMatchObject({
      removed: [expect.any(String)],
      changed: [{ id: r2?.["id"], qty: { old: 8, new: 6 } }],
    });
    expect(JSON.stringify(entry?.afterSnapshot)).not.toContain("SC-2");
    expect(JSON.stringify(entry?.beforeSnapshot)).not.toContain("SC-2");
  });
});

describe("bulk operations do not write tables (#1259)", () => {
  it("bulk create refuses a record that names a table, and one for a type whose table is required", async () => {
    const result = await as((tx) =>
      bulkCreateEntities(tx, TENANT, [
        {
          entityTypeId: typeId,
          fields: { title: "a", used: [{ code: "X" }] },
          createdBy: "u-1",
        },
        { entityTypeId: typeId, fields: { title: "b" }, createdBy: "u-1" },
        {
          entityTypeId: requiredTypeId,
          fields: { title: "c" },
          createdBy: "u-1",
        },
      ]),
    );
    expect(result.errors.map((e) => e.index).sort()).toEqual([0, 2]);
    // Record 0 names a table (refused as not supported in bulk); record 2 omits a required one
    // (the type's own schema refuses it before the bulk check is reached).
    expect(result.errors.find((e) => e.index === 0)?.fields).toEqual([
      expect.objectContaining({ field: "used", code: "NOT_SUPPORTED_IN_BULK" }),
    ]);
    expect(result.errors.find((e) => e.index === 2)?.fields).toEqual([
      expect.objectContaining({ field: "used" }),
    ]);
    expect(result.created).toHaveLength(1);
  });

  it("bulk update refuses a record that names a table and still updates the others", async () => {
    const withTable = await make({ used: [{ code: "A" }] });
    const plain = await make({});
    const result = await as((tx) =>
      bulkUpdateEntities(tx, TENANT, [
        { id: withTable, input: { fields: { used: [{ code: "B" }] } } },
        { id: plain, input: { fields: { title: "renamed" } } },
      ]),
    );
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({ id: withTable });
    expect(result.updated.map((u) => u.id)).toEqual([plain]);
    expect(
      tableOf((await as((tx) => getEntity(tx, TENANT, withTable))).fields)
        .rows[0]?.["code"],
    ).toBe("A");
  });
});

describe("review findings of the write path (#1259)", () => {
  it("a write that sets no table cannot undo a table write or roll its revision back", async () => {
    // Without the row lock on every fields write, the title edit reads the record before the table
    // write commits and then writes the whole column back from that stale read.
    for (let i = 0; i < 8; i++) {
      const id = await make({ used: THREE_ITEMS });
      const [stale] = await Promise.allSettled([
        as((tx) =>
          updateEntity(tx, TENANT, id, { fields: { title: `edited ${i}` } }),
        ),
        as((tx) =>
          updateEntity(tx, TENANT, id, {
            fields: { used: [{ code: `NEW-${i}` }] },
            expectedRevs: { used: 1 },
          }),
        ),
      ]);
      expect(stale.status).toBe("fulfilled");
      const got = await as((tx) => getEntity(tx, TENANT, id));
      expect(tableOf(got.fields).rev).toBe(2);
      expect(tableOf(got.fields).rows.map((r) => r["code"])).toEqual([
        `NEW-${i}`,
      ]);
      expect(got.fields["title"]).toBe(`edited ${i}`);
    }
  });

  it("an update that changes nothing returns the shaped record, not the stored rows and revision key", async () => {
    const id = await make({ used: THREE_ITEMS });
    const same = await as((tx) => updateEntity(tx, TENANT, id, {}));
    expect(same.fields).not.toHaveProperty("__rev");
    expect(tableOf(same.fields).rows[0]).toHaveProperty("amount");
  });

  it("a bulk update of an unrelated field keeps the table, returns it shaped, and the audit entry carries no rows", async () => {
    const id = await make({ used: THREE_ITEMS });
    audit.length = 0;
    const result = await as((tx) =>
      bulkUpdateEntities(tx, TENANT, [
        { id, input: { fields: { title: "bulk edited" } } },
      ]),
    );
    expect(result.updated).toHaveLength(1);
    expect(result.updated[0]?.fields).not.toHaveProperty("__rev");
    expect(tableOf(result.updated[0]?.fields ?? {}).rowCount).toBe(3);
    const entry = audit.find(
      (a) => a.resourceId === id && a.action === "updated",
    );
    expect(JSON.stringify(entry?.beforeSnapshot)).not.toContain("PL-1");
    expect(JSON.stringify(entry?.afterSnapshot)).not.toContain("PL-1");
    expect(JSON.stringify(entry?.afterSnapshot)).not.toContain("__rev");
  });

  it("deleting a record audits a summary of its table, not the rows", async () => {
    const id = await make({ used: THREE_ITEMS });
    audit.length = 0;
    await as((tx) => deleteEntity(tx, TENANT, id, "u-1"));
    const entry = audit.find(
      (a) => a.resourceId === id && a.action === "deleted",
    );
    expect(entry?.beforeSnapshot?.["used"]).toMatchObject({ rowCount: 3 });
    expect(JSON.stringify(entry?.beforeSnapshot)).not.toContain("PL-1");
  });

  it("a list filter cannot probe the cells of a table or an engine key", async () => {
    await make({ used: THREE_ITEMS });
    for (const fieldFilters of [
      { used: [{ code: "PL-1" }] },
      { __rev: { used: 1 } },
    ]) {
      await expect(
        as((tx) =>
          listEntities(tx, TENANT, {
            entityTypeId: typeId,
            limit: 10,
            fieldFilters,
          }),
        ),
      ).rejects.toMatchObject({
        fields: [expect.objectContaining({ code: "NOT_FILTERABLE" })],
      });
    }
    await expect(
      as((tx) =>
        listEntities(tx, TENANT, {
          entityTypeId: typeId,
          limit: 10,
          fieldFilters: { title: "t" },
        }),
      ),
    ).resolves.toBeDefined();
  });

  it("a stored line-items definition that is invalid fails only a write of that table, not every create", async () => {
    const [bad] = await db
      .insert(entityTypes)
      .values({
        tenantId: TENANT,
        name: `line_items_bad_${Date.now()}`,
        plural: "line_items_bads",
      })
      .returning({ id: entityTypes.id });
    if (!bad) throw new Error("type insert failed");
    await db.insert(entityFields).values({
      entityTypeId: bad.id,
      tenantId: TENANT,
      name: "used",
      label: "Used",
      fieldType: "line_items",
      config: { columns: "not a list" },
    });
    try {
      await expect(
        as((tx) =>
          createEntity(tx, TENANT, {
            entityTypeId: bad.id,
            fields: {},
            createdBy: "u-1",
          }),
        ),
      ).resolves.toBeDefined();
      await expect(
        as((tx) =>
          createEntity(tx, TENANT, {
            entityTypeId: bad.id,
            fields: { used: [{ code: "x" }] },
            createdBy: "u-1",
          }),
        ),
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    } finally {
      await db
        .delete(entityInstances)
        .where(eq(entityInstances.entityTypeId, bad.id));
      await db
        .delete(entityFields)
        .where(eq(entityFields.entityTypeId, bad.id));
      await db.delete(entityTypes).where(eq(entityTypes.id, bad.id));
    }
  });

  it("editing a line-items definition is checked: a column with data cannot be removed or made required, a label can change", async () => {
    const [field] = await db
      .select({ id: entityFields.id })
      .from(entityFields)
      .where(eq(entityFields.entityTypeId, typeId));
    const fields = await db
      .select({ id: entityFields.id, name: entityFields.name })
      .from(entityFields)
      .where(eq(entityFields.entityTypeId, typeId));
    const used = fields.find((f) => f.name === "used");
    expect(field).toBeDefined();
    await make({ used: THREE_ITEMS }); // there are records with rows now
    const edit = (config: unknown) =>
      as((tx) =>
        updateEntityField(tx, TENANT, typeId, used?.id ?? "", {
          config: config as Record<string, unknown>,
        }),
      );
    await expect(
      edit({
        ...CONFIG,
        columns: CONFIG.columns.filter((c) => c.key !== "code"),
      }),
    ).rejects.toMatchObject({
      fields: expect.arrayContaining([
        expect.objectContaining({ code: "COLUMN_HAS_DATA" }),
      ]),
    });
    await expect(
      edit({
        ...CONFIG,
        columns: CONFIG.columns.map((c) =>
          c.key === "qty" ? { ...c, required: true } : c,
        ),
      }),
    ).rejects.toMatchObject({
      fields: [expect.objectContaining({ code: "COLUMN_MADE_REQUIRED" })],
    });
    await expect(
      edit({ ...CONFIG, columns: "nonsense" }),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
    await expect(
      edit({
        ...CONFIG,
        columns: CONFIG.columns.map((c) =>
          c.key === "qty" ? { ...c, label: "Quantity" } : c,
        ),
      }),
    ).resolves.toBeDefined();
  });
});

describe("the gate (#1259)", () => {
  it("an admin cannot create a line-items field yet", async () => {
    await expect(
      as((tx) =>
        addEntityField(tx, TENANT, typeId, {
          entityTypeId: typeId,
          name: "another_table",
          label: "Another",
          fieldType: "line_items",
          config: CONFIG,
          isRequired: false,
          isIndexed: false,
          isSystem: false,
          sortOrder: 0,
          sensitivity: "internal",
          createdAt: new Date(),
        }),
      ),
    ).rejects.toMatchObject({
      fields: [expect.objectContaining({ code: "NOT_AVAILABLE" })],
    });
  });
});
