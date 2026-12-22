import { describe, expect, it } from "vitest";
import type { LineItemsConfig } from "@platform/line-items";
import type { EntityField } from "./types.js";
import { redactLineItemsForThirdParty } from "./line-items-wiring.js";

const R = "[REDACTED]";

const config: LineItemsConfig = {
  columns: [
    { key: "code", label: "Code", type: "text" },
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
  ],
  totals: [{ column: "amount", aggregate: "sum" }],
};

function table(
  overrides: Partial<EntityField> & { config?: Record<string, unknown> } = {},
): EntityField {
  return {
    id: "f-1",
    entityTypeId: "t-1",
    tenantId: "ten-1",
    name: "used",
    label: "Used",
    fieldType: "line_items",
    config: config as unknown as Record<string, unknown>,
    isRequired: false,
    isIndexed: false,
    isSystem: false,
    sortOrder: 0,
    sensitivity: "public",
    createdAt: new Date("2026-12-22T00:00:00Z"),
    ...overrides,
  };
}

const shaped = {
  rev: 3,
  rows: [
    {
      id: "r1",
      code: "A-1",
      qty: 2,
      unit_price: "10.50",
      amount: "21.00",
      note: "left at gate",
    },
    {
      id: "r2",
      code: "B-2",
      qty: 1,
      unit_price: "4.00",
      amount: "4.00",
      note: null,
    },
  ],
  rowCount: 2,
  totals: { amount: "25.00" },
};

describe("redactLineItemsForThirdParty", () => {
  it("replaces the cells of every redacted column and keeps the rest", () => {
    const out = redactLineItemsForThirdParty([table()], {
      title: "Visit",
      used: shaped,
    });
    expect(out["title"]).toBe("Visit");
    expect(out["used"]).toEqual({
      rev: 3,
      rows: [
        {
          id: "r1",
          code: "A-1",
          qty: 2,
          unit_price: R,
          amount: R,
          note: R,
        },
        { id: "r2", code: "B-2", qty: 1, unit_price: R, amount: R, note: R },
      ],
      rowCount: 2,
      totals: { amount: "25.00" },
    });
  });

  it("redacts a cell that is null, so a reader cannot tell empty from filled", () => {
    const out = redactLineItemsForThirdParty([table()], { used: shaped });
    const rows = (out["used"] as { rows: Array<Record<string, unknown>> }).rows;
    expect(rows[1]?.["note"]).toBe(R);
  });

  it("redacts every column of a table tagged pii or financial, and keeps ids, count and totals", () => {
    for (const level of ["pii", "financial"] as const) {
      const out = redactLineItemsForThirdParty(
        [table({ sensitivity: level })],
        { used: shaped },
      );
      expect(out["used"]).toEqual({
        rev: 3,
        rows: [
          { id: "r1", code: R, qty: R, unit_price: R, amount: R, note: R },
          { id: "r2", code: R, qty: R, unit_price: R, amount: R, note: R },
        ],
        rowCount: 2,
        totals: { amount: "25.00" },
      });
    }
  });

  it("does not let a column's own public level lower the table's", () => {
    const cfg = {
      columns: [
        { key: "code", label: "Code", type: "text", sensitivity: "public" },
      ],
    };
    const out = redactLineItemsForThirdParty(
      [table({ config: cfg, sensitivity: "pii" })],
      {
        used: {
          rev: 1,
          rows: [{ id: "r1", code: "A" }],
          rowCount: 1,
          totals: {},
        },
      },
    );
    expect(out["used"]).toMatchObject({ rows: [{ id: "r1", code: R }] });
  });

  it("returns the fields as they are when no column has a level and the table is not tagged", () => {
    const plain: LineItemsConfig = {
      columns: [
        { key: "code", label: "Code", type: "text" },
        { key: "qty", label: "Qty", type: "number" },
      ],
    };
    const value = {
      rev: 1,
      rows: [{ id: "r1", code: "A", qty: 1 }],
      rowCount: 1,
      totals: {},
    };
    const out = redactLineItemsForThirdParty(
      [table({ config: plain as unknown as Record<string, unknown> })],
      { used: value },
    );
    expect(out["used"]).toEqual(value);
  });

  it("redacts a cell under a key the definition does not name, and keeps the row id", () => {
    const out = redactLineItemsForThirdParty([table()], {
      used: {
        rev: 1,
        rows: [{ id: "r1", code: "A-1", legacy: "secret", constructor: "x" }],
        rowCount: 1,
        totals: {},
      },
    });
    expect(out["used"]).toMatchObject({
      rows: [{ id: "r1", code: "A-1", legacy: R, constructor: R }],
    });
  });

  it("leaves the input untouched", () => {
    const input = { used: structuredClone(shaped) };
    redactLineItemsForThirdParty([table()], input);
    expect(input).toEqual({ used: shaped });
  });

  it("returns fields unchanged for a type with no line-items field, and skips a table that is absent", () => {
    const fields = { title: "x" };
    expect(
      redactLineItemsForThirdParty(
        [table({ fieldType: "text", name: "title" })],
        fields,
      ),
    ).toBe(fields);
    expect(redactLineItemsForThirdParty([table()], fields)).toEqual(fields);
  });

  it("only touches line-items fields, and not another field that has the same shape", () => {
    const lookalike = { rev: 1, rows: [{ id: "x", unit_price: "1" }] };
    const out = redactLineItemsForThirdParty([table()], {
      used: shaped,
      notes: lookalike,
    });
    expect(out["notes"]).toEqual(lookalike);
  });

  describe("fails closed", () => {
    it("redacts the whole table when the stored definition cannot be read", () => {
      for (const bad of [
        {},
        { columns: "nope" },
        { columns: [{ key: "Bad Key", label: "x", type: "text" }] },
        {
          columns: [
            { key: "a", label: "a", type: "text", sensitivity: "secret" },
          ],
        },
      ]) {
        const out = redactLineItemsForThirdParty([table({ config: bad })], {
          used: shaped,
        });
        expect(out["used"]).toBe(R);
        expect(JSON.stringify(out)).not.toContain("A-1");
      }
    });

    it("redacts the whole table when the value is not the rows a get returns", () => {
      for (const odd of [
        "text",
        42,
        true,
        [],
        [{ id: "r1", unit_price: "10.50" }],
        { rev: 1 },
        { rev: 1, rows: "nope" },
        { rev: 1, rows: [null] },
        { rev: 1, rows: ["r1"] },
        { rev: 1, rows: [[1, 2]] },
      ]) {
        const out = redactLineItemsForThirdParty([table()], { used: odd });
        expect(out["used"]).toBe(R);
      }
    });

    it("redacts a table whose value is null", () => {
      const out = redactLineItemsForThirdParty([table()], { used: null });
      expect(out["used"]).toBe(R);
    });

    it("is idempotent on a table already replaced as a whole", () => {
      const out = redactLineItemsForThirdParty([table()], { used: R });
      expect(out["used"]).toBe(R);
    });
  });
});
