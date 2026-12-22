import { describe, expect, it } from "vitest";
import type { LineItemsConfig } from "@platform/line-items";
import { EntityError, ValidationError } from "./errors.js";
import {
  MAX_AUDIT_BYTES,
  MAX_EXPECTED_REVS,
  assertColumnChange,
  assertExpectedRevs,
  columnChangeProblems,
  currentRev,
  lineItemsChange,
  parseLineItemsConfig,
  prepareLineItemsWrite,
  readLineItems,
  summarizeLineItems,
  withBumpedRevs,
} from "./line-items-field.js";

const config: LineItemsConfig = {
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
    { key: "lot", label: "Lot", type: "text" },
  ],
  totals: [
    { column: "qty", aggregate: "sum" },
    { column: "amount", aggregate: "sum" },
  ],
};

function counter(): () => string {
  let n = 0;
  return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
}

function validationFields(fn: () => unknown): Array<Record<string, unknown>> {
  try {
    fn();
  } catch (err) {
    if (err instanceof ValidationError) return err.fields;
    throw err;
  }
  throw new Error("expected a ValidationError");
}

function entityError(fn: () => unknown): EntityError {
  try {
    fn();
  } catch (err) {
    if (err instanceof EntityError) return err;
    throw err;
  }
  throw new Error("expected an EntityError");
}

describe("parseLineItemsConfig", () => {
  it("returns a valid definition", () => {
    expect(parseLineItemsConfig(config).columns).toHaveLength(5);
  });

  it("names the offending column", () => {
    const fields = validationFields(() =>
      parseLineItemsConfig({
        columns: [
          { key: "qty", label: "Qty", type: "number" },
          {
            key: "amount",
            label: "Amount",
            type: "number",
            compute: "qty * nope",
          },
        ],
        totals: [],
      }),
    );
    expect(fields.map((f) => f["field"])).toContain("config.columns.amount");
    expect(fields[0]).toMatchObject({ code: "UNKNOWN_REFERENCE" });
  });

  it("refuses something that is not a definition", () => {
    expect(
      validationFields(() => parseLineItemsConfig("nope"))[0],
    ).toMatchObject({
      field: "config",
      code: "NOT_AN_OBJECT",
    });
  });
});

describe("column changes once the field exists (R16)", () => {
  const next = (edit: (c: LineItemsConfig) => void): LineItemsConfig => {
    const copy = structuredClone(config);
    edit(copy);
    return copy;
  };
  const codes = (after: LineItemsConfig, hasData: boolean): string[] =>
    columnChangeProblems(config, after, hasData).map((p) => p.code);

  it("allows a label, a retired flag, compute, decimals, options, totals and a new optional column", () => {
    const after = next((c) => {
      c.columns[0]!.label = "Item code";
      c.columns[4]!.retired = true;
      c.columns[3]!.compute = "qty * unit_price * 2";
      c.columns[2]!.decimals = 3;
      c.totals = [{ column: "qty", aggregate: "max" }];
      c.columns.push({ key: "note", label: "Note", type: "text" });
    });
    expect(codes(after, true)).toEqual([]);
    expect(codes(after, false)).toEqual([]);
  });

  it("never allows a column's type to change, with or without data", () => {
    const after = next((c) => {
      c.columns[1]!.type = "text";
    });
    expect(codes(after, true)).toEqual(["COLUMN_TYPE_CHANGED"]);
    expect(codes(after, false)).toEqual(["COLUMN_TYPE_CHANGED"]);
  });

  it("refuses removing a column while rows may exist, and says to retire it", () => {
    const after = next((c) => {
      c.columns = c.columns.filter((col) => col.key !== "lot");
    });
    const problems = columnChangeProblems(config, after, true);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({
      field: "config.columns.lot",
      code: "COLUMN_HAS_DATA",
    });
    expect(problems[0]!.message).toContain("retire");
    expect(codes(after, false)).toEqual([]);
  });

  it("refuses a required new column, and making a column required, while rows exist", () => {
    const required = next((c) => {
      c.columns.push({
        key: "serial",
        label: "Serial",
        type: "text",
        required: true,
      });
      c.columns[4]!.required = true;
    });
    expect(codes(required, true).sort()).toEqual([
      "COLUMN_MADE_REQUIRED",
      "NEW_COLUMN_REQUIRED",
    ]);
    expect(codes(required, false)).toEqual([]);
  });

  it("assertColumnChange throws one ValidationError carrying every problem", () => {
    const after = next((c) => {
      c.columns[1]!.type = "text";
      c.columns = c.columns.filter((col) => col.key !== "lot");
    });
    expect(
      validationFields(() => assertColumnChange(config, after, true)),
    ).toHaveLength(2);
  });
});

describe("prepareLineItemsWrite", () => {
  it("gives every new row a server id and keeps the order", () => {
    const rows = prepareLineItemsWrite(
      "used",
      config,
      null,
      [
        { code: "PL-1", qty: 1, unit_price: 18500 },
        { code: "SC-2", qty: 8, unit_price: 1200, lot: "L-77" },
      ],
      counter(),
    );
    expect(rows).toEqual([
      {
        id: "00000000-0000-4000-8000-000000000001",
        code: "PL-1",
        qty: 1,
        unit_price: 18500,
      },
      {
        id: "00000000-0000-4000-8000-000000000002",
        code: "SC-2",
        qty: 8,
        unit_price: 1200,
        lot: "L-77",
      },
    ]);
  });

  it("keeps the id of a row the table already has", () => {
    const existing = [{ id: "row-a", code: "PL-1", qty: 1 }];
    const rows = prepareLineItemsWrite(
      "used",
      config,
      existing,
      [
        { id: "row-a", code: "PL-1", qty: 2 },
        { code: "SC-2", qty: 1 },
      ],
      counter(),
    );
    expect(rows?.[0]).toEqual({ id: "row-a", code: "PL-1", qty: 2 });
    expect(rows?.[1]?.["id"]).toBe("00000000-0000-4000-8000-000000000001");
  });

  it("refuses an id the table does not have, naming the row", () => {
    const fields = validationFields(() =>
      prepareLineItemsWrite(
        "used",
        config,
        [{ id: "row-a", code: "x" }],
        [{ id: "row-zzz", code: "PL-1" }],
      ),
    );
    expect(fields).toEqual([
      expect.objectContaining({ field: "used[0].id", code: "UNKNOWN_ROW_ID" }),
    ]);
  });

  it("refuses an id on a table that has no rows at all, so a client cannot choose ids", () => {
    const fields = validationFields(() =>
      prepareLineItemsWrite("used", config, null, [
        { id: "mine", code: "PL-1" },
      ]),
    );
    expect(fields[0]).toMatchObject({ code: "UNKNOWN_ROW_ID" });
  });

  it("refuses the same id twice", () => {
    const existing = [{ id: "row-a", code: "PL-1" }];
    const fields = validationFields(() =>
      prepareLineItemsWrite("used", config, existing, [
        { id: "row-a", code: "PL-1" },
        { id: "row-a", code: "PL-1" },
      ]),
    );
    expect(fields).toEqual([
      expect.objectContaining({
        field: "used[1].id",
        code: "DUPLICATE_ROW_ID",
      }),
    ]);
  });

  it("never hands out an id the table already used", () => {
    const existing = [
      { id: "00000000-0000-4000-8000-000000000001", code: "PL-1" },
    ];
    const rows = prepareLineItemsWrite(
      "used",
      config,
      existing,
      [{ code: "A" }],
      counter(),
    );
    expect(rows?.[0]?.["id"]).toBe("00000000-0000-4000-8000-000000000002");
  });

  it("names the row and column of a cell error", () => {
    const fields = validationFields(() =>
      prepareLineItemsWrite("used", config, null, [
        { code: "PL-1", qty: 1 },
        { qty: "many" },
      ]),
    );
    const names = fields.map((f) => f["field"]);
    expect(names).toContain("used[1].code");
    expect(names).toContain("used[1].qty");
  });

  it("refuses a value for a computed column", () => {
    const fields = validationFields(() =>
      prepareLineItemsWrite("used", config, null, [
        { code: "PL-1", amount: 5 },
      ]),
    );
    expect(fields[0]).toMatchObject({
      field: "used[0].amount",
      code: "COMPUTED_VALUE_SENT",
    });
  });

  it("stores an empty table as absent, and null clears it", () => {
    expect(
      prepareLineItemsWrite("used", config, [{ id: "a", code: "x" }], []),
    ).toBeNull();
    expect(
      prepareLineItemsWrite("used", config, [{ id: "a", code: "x" }], null),
    ).toBeNull();
  });

  it("does not store empty cells", () => {
    const rows = prepareLineItemsWrite(
      "used",
      config,
      null,
      [{ code: "PL-1", qty: null, lot: "" }],
      counter(),
    );
    expect(rows).toEqual([
      { id: "00000000-0000-4000-8000-000000000001", code: "PL-1" },
    ]);
  });

  it("carries the value of a retired column over when a row is rewritten", () => {
    const retired: LineItemsConfig = {
      ...config,
      columns: config.columns.map((c) =>
        c.key === "lot" ? { ...c, retired: true } : c,
      ),
    };
    const existing = [{ id: "row-a", code: "PL-1", lot: "L-9" }];
    const rows = prepareLineItemsWrite("used", retired, existing, [
      { id: "row-a", code: "PL-1", qty: 3 },
    ]);
    expect(rows).toEqual([{ id: "row-a", code: "PL-1", qty: 3, lot: "L-9" }]);
  });

  it("refuses more rows than the limit before storing anything", () => {
    const many = Array.from({ length: 201 }, () => ({ code: "x" }));
    expect(
      validationFields(() =>
        prepareLineItemsWrite("used", config, null, many),
      )[0],
    ).toMatchObject({
      field: "used",
      code: "TOO_MANY_ROWS",
    });
  });
});

describe("the per-table revision", () => {
  it("is 0 until the first write", () => {
    expect(currentRev({}, "used")).toBe(0);
    expect(currentRev(null, "used")).toBe(0);
    expect(currentRev({ __rev: "junk" }, "used")).toBe(0);
    expect(currentRev({ __rev: { used: -3 } }, "used")).toBe(0);
    expect(currentRev({ __rev: { used: 4 } }, "used")).toBe(4);
  });

  it("goes up by exactly one per written table and touches no other key", () => {
    const fields = { title: "x", __rev: { used: 2, other: 5 } };
    const bumped = withBumpedRevs(fields, ["used"]);
    expect(bumped).toEqual({ title: "x", __rev: { used: 3, other: 5 } });
    expect(fields.__rev.used).toBe(2);
    expect(withBumpedRevs({ title: "x" }, ["used"])).toEqual({
      title: "x",
      __rev: { used: 1 },
    });
    expect(withBumpedRevs(fields, [])).toBe(fields);
  });

  it("refuses a write with no revision as EXPECTED_REV_REQUIRED", () => {
    for (const expected of [
      undefined,
      null,
      {},
      { used: "2" },
      { used: 1.5 },
      { used: -1 },
      [],
    ]) {
      const err = entityError(() =>
        assertExpectedRevs(["used"], expected, { __rev: { used: 2 } }),
      );
      expect(err.code).toBe("EXPECTED_REV_REQUIRED");
      expect(err.meta).toEqual({ fields: ["used"] });
    }
  });

  it("refuses more than MAX_EXPECTED_REVS keys, and accepts exactly that many (#1338)", () => {
    const keys = (n: number): Record<string, number> =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`t${i}`, 0]));
    expect(() =>
      assertExpectedRevs([], keys(MAX_EXPECTED_REVS), {}),
    ).not.toThrow();
    for (const touched of [[], ["t0"]]) {
      expect(() =>
        assertExpectedRevs(touched, keys(MAX_EXPECTED_REVS + 1), {}),
      ).toThrow(ValidationError);
    }
  });

  it("refuses a different revision as STALE_WRITE with the current one", () => {
    const err = entityError(() =>
      assertExpectedRevs(["used"], { used: 1 }, { __rev: { used: 2 } }),
    );
    expect(err.code).toBe("STALE_WRITE");
    expect(err.meta).toEqual({ field: "used", currentRev: 2 });
  });

  it("accepts the current revision, and revision 0 for a table never written", () => {
    expect(() =>
      assertExpectedRevs(["used"], { used: 2 }, { __rev: { used: 2 } }),
    ).not.toThrow();
    expect(() => assertExpectedRevs(["used"], { used: 0 }, {})).not.toThrow();
  });

  it("needs nothing when no table is written", () => {
    expect(() => assertExpectedRevs([], undefined, {})).not.toThrow();
  });

  it("reports a missing revision before a stale one", () => {
    const err = entityError(() =>
      assertExpectedRevs(["a", "b"], { a: 9 }, { __rev: { a: 1, b: 1 } }),
    );
    expect(err.code).toBe("EXPECTED_REV_REQUIRED");
    expect(err.meta).toEqual({ fields: ["b"] });
  });
});

describe("reads", () => {
  const stored = [
    { id: "r1", code: "PL-1", qty: 1, unit_price: 18500 },
    { id: "r2", code: "SC-2", qty: 8, unit_price: 1200, lot: "L-77" },
    { id: "r3", code: "LS-3", qty: 2, unit_price: 1500 },
  ];

  it("returns rows with computed cells, the count and the totals (the owner's example: 11 pieces, 31,100)", () => {
    const table = readLineItems(config, stored, 3);
    expect(table.rev).toBe(3);
    expect(table.rowCount).toBe(3);
    expect(table.rows.map((r) => r["amount"])).toEqual([18500, 9600, 3000]);
    expect(table.totals).toEqual({ qty: 11, amount: 31100 });
    expect(table.rows[0]!["id"]).toBe("r1");
  });

  it("returns the summary for a list: no rows", () => {
    const summary = summarizeLineItems(config, stored, 3);
    expect(summary).toEqual({
      rev: 3,
      rowCount: 3,
      totals: { qty: 11, amount: 31100 },
    });
    expect(Object.keys(summary)).not.toContain("rows");
  });

  it("reads an absent table as no rows at revision 0", () => {
    expect(readLineItems(config, null, 0)).toMatchObject({
      rev: 0,
      rows: [],
      rowCount: 0,
    });
    expect(summarizeLineItems(config, undefined, 0).rowCount).toBe(0);
  });

  it("does not show a retired column but keeps it stored", () => {
    const retired: LineItemsConfig = {
      ...config,
      columns: config.columns.map((c) =>
        c.key === "lot" ? { ...c, retired: true } : c,
      ),
    };
    const table = readLineItems(retired, stored, 1);
    expect(table.rows[1]).not.toHaveProperty("lot");
    expect(stored[1]).toHaveProperty("lot");
  });

  it("does not throw on a corrupted stored value", () => {
    expect(readLineItems(config, "junk", 1).rowCount).toBe(0);
    expect(readLineItems(config, [1, null, "x"], 1).rowCount).toBe(0);
  });
});

describe("lineItemsChange (audit, events, outbox)", () => {
  const before = [
    { id: "r1", code: "PL-1", qty: 1, unit_price: 18500 },
    { id: "r2", code: "SC-2", qty: 8, unit_price: 1200 },
  ];

  it("lists added and removed ids and only the cells that changed", () => {
    const after = [
      { id: "r1", code: "PL-1", qty: 2, unit_price: 18500 },
      { id: "r3", code: "LS-3", qty: 1, unit_price: 1500 },
    ];
    const change = lineItemsChange(config, before, after);
    expect(change.rowCount).toEqual({ old: 2, new: 2 });
    expect(change.totals.old).toEqual({ qty: 9, amount: 28100 });
    expect(change.totals.new).toEqual({ qty: 3, amount: 38500 });
    expect(change.diff).toEqual({
      added: ["r3"],
      removed: ["r2"],
      changed: [{ id: "r1", qty: { old: 1, new: 2 } }],
    });
  });

  it("answers who changed row r2 from 8 to 6", () => {
    const after = [before[0], { ...before[1], qty: 6 }];
    const change = lineItemsChange(config, before, after);
    expect(change.diff).toEqual({
      added: [],
      removed: [],
      changed: [{ id: "r2", qty: { old: 8, new: 6 } }],
    });
  });

  it("records a new table and an emptied one", () => {
    expect(lineItemsChange(config, null, before).rowCount).toEqual({
      old: 0,
      new: 2,
    });
    const emptied = lineItemsChange(config, before, null);
    expect(emptied.rowCount).toEqual({ old: 2, new: 0 });
    expect(emptied.diff).toMatchObject({ removed: ["r1", "r2"] });
  });

  it("stays under the size cap when 200 rows are replaced, falling back to counts", () => {
    const big = (prefix: string): Array<Record<string, unknown>> =>
      Array.from({ length: 200 }, (_, i) => ({
        id: `${prefix}-${String(i).padStart(4, "0")}-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee`,
        code: `ITEM-${i}`,
        qty: i,
        unit_price: 10,
      }));
    const change = lineItemsChange(config, big("old"), big("new"));
    expect(JSON.stringify(change).length).toBeLessThanOrEqual(MAX_AUDIT_BYTES);
    expect(change.diff).toEqual({
      added: 200,
      removed: 200,
      changed: 0,
      truncated: true,
    });
    expect(change.rowCount).toEqual({ old: 200, new: 200 });
  });

  it("carries no row array", () => {
    const text = JSON.stringify(
      lineItemsChange(config, before, [...before, { id: "r9", code: "N" }]),
    );
    expect(text).not.toContain("unit_price");
  });
});

describe("columns that narrow after rows exist do not lock the record (#1311, #1306 G2)", () => {
  const kinds = (options: string[], extra: Record<string, unknown> = {}) =>
    ({
      columns: [
        { key: "kind", label: "Kind", type: "enum", options, ...extra },
        { key: "qty", label: "Qty", type: "number", decimals: 0 },
      ],
      totals: [],
    }) as LineItemsConfig;

  const stored = [
    { id: "r1", kind: "Loaner", qty: 2 },
    { id: "r2", kind: "New", qty: 1 },
  ];
  // "Loaner" was removed from the options after r1 was stored.
  const narrowed = kinds(["New", "Used"]);

  it("lets a stored row that is no longer valid come back unchanged while another row is edited", () => {
    const rows = prepareLineItemsWrite(
      "used",
      narrowed,
      stored,
      [
        { id: "r1", kind: "Loaner", qty: 2 },
        { id: "r2", kind: "New", qty: 5 },
      ],
      counter(),
    );
    expect(rows).toEqual([
      { id: "r1", kind: "Loaner", qty: 2 },
      { id: "r2", kind: "New", qty: 5 },
    ]);
  });

  it("still refuses that row once someone changes it", () => {
    const fields = validationFields(() =>
      prepareLineItemsWrite("used", narrowed, stored, [
        { id: "r1", kind: "Loaner", qty: 3 },
        { id: "r2", kind: "New", qty: 1 },
      ]),
    );
    expect(fields).toEqual([
      expect.objectContaining({ field: "used[0].kind", code: "NOT_AN_OPTION" }),
    ]);
  });

  it("refuses a new row with the removed option", () => {
    const fields = validationFields(() =>
      prepareLineItemsWrite("used", narrowed, stored, [
        { id: "r1", kind: "Loaner", qty: 2 },
        { id: "r2", kind: "New", qty: 1 },
        { kind: "Loaner", qty: 1 },
      ]),
    );
    expect(fields).toEqual([
      expect.objectContaining({ field: "used[2].kind", code: "NOT_AN_OPTION" }),
    ]);
  });

  it("treats a row sent with the same cells in another order, or with empty cells added, as unchanged", () => {
    const rows = prepareLineItemsWrite(
      "used",
      narrowed,
      stored,
      [
        { qty: 2, kind: "Loaner", id: "r1", note: null },
        { id: "r2", kind: "New", qty: 1 },
      ],
      counter(),
    );
    expect(rows?.[0]).toEqual({ id: "r1", kind: "Loaner", qty: 2 });
  });

  it("works the same for a lower decimals limit and a narrower range", () => {
    const fewer = kinds(["Loaner", "New"], {});
    fewer.columns[1] = {
      key: "qty",
      label: "Qty",
      type: "number",
      decimals: 0,
      max: 3,
    };
    const rows = prepareLineItemsWrite(
      "used",
      fewer,
      [{ id: "r1", kind: "New", qty: 9 }],
      [{ id: "r1", kind: "New", qty: 9 }],
    );
    expect(rows).toEqual([{ id: "r1", kind: "New", qty: 9 }]);
    expect(
      validationFields(() =>
        prepareLineItemsWrite(
          "used",
          fewer,
          [{ id: "r1", kind: "New", qty: 9 }],
          [{ id: "r1", kind: "New", qty: 8 }],
        ),
      )[0],
    ).toMatchObject({ code: "OUT_OF_RANGE" });
  });

  it("still applies the table-wide limits", () => {
    const many = Array.from({ length: 201 }, (_, i) => ({
      id: `r${i}`,
      kind: "New",
      qty: 1,
    }));
    expect(
      validationFields(() =>
        prepareLineItemsWrite("used", narrowed, many, many),
      )[0],
    ).toMatchObject({ code: "TOO_MANY_ROWS" });
  });
});

describe("the audit cap counts bytes, not characters (#1311, #1306 G3)", () => {
  it("falls back to counts for Devanagari text that passes a character count but not a byte count", () => {
    const rowsBefore = Array.from({ length: 20 }, (_, i) => ({
      id: `row-${String(i).padStart(2, "0")}`,
      code: "क".repeat(30),
    }));
    const rowsAfter = rowsBefore.map((r) => ({ ...r, code: "ख".repeat(30) }));
    const change = lineItemsChange(config, rowsBefore, rowsAfter);
    // Two bytes or three per character: this would have been about 2,600 characters and about 5,000 bytes.
    expect(change.diff).toEqual({
      added: 0,
      removed: 0,
      changed: 20,
      truncated: true,
    });
    expect(
      new TextEncoder().encode(JSON.stringify(change)).length,
    ).toBeLessThanOrEqual(MAX_AUDIT_BYTES);
  });

  it("keeps the row-level diff when the bytes fit", () => {
    const change = lineItemsChange(
      config,
      [{ id: "a", code: "क" }],
      [{ id: "a", code: "ख" }],
    );
    expect(change.diff).toMatchObject({ changed: [{ id: "a" }] });
  });
});

describe("a corrupted stored table never makes a read or an audit diff throw (#1259)", () => {
  it("skips entries that are not objects", () => {
    expect(
      readLineItems(config, [null, 5, "x", { id: "ok", code: "A" }], 1)
        .rowCount,
    ).toBe(1);
    expect(summarizeLineItems(config, [null, { id: "ok" }], 1).rowCount).toBe(
      1,
    );
  });

  it("diffs a table with a null entry without throwing", () => {
    const change = lineItemsChange(
      config,
      [null, { id: "a", code: "x" }],
      [{ id: "a", code: "y" }],
    );
    expect(change.diff).toMatchObject({
      changed: [{ id: "a", code: { old: "x", new: "y" } }],
    });
  });
});

describe("lineItemsChange redacts the cells of redacted columns (ADR-026 Amendment 1, R2, R3)", () => {
  const rowsBefore = [
    { id: "r1", code: "PL-1", qty: 1, unit_price: 18500, lot: "L-77" },
    { id: "r2", code: "SC-2", qty: 8, unit_price: 1200, lot: "L-78" },
  ];
  const rowsAfter = [
    { id: "r1", code: "PL-1", qty: 2, unit_price: 19999, lot: "L-77" },
    { id: "r2", code: "SC-2", qty: 8, unit_price: 1200, lot: "L-90" },
  ];
  const withLevels = (levels: Record<string, string>): LineItemsConfig => ({
    ...config,
    columns: config.columns.map((c) =>
      levels[c.key] === undefined
        ? c
        : { ...c, sensitivity: levels[c.key] as "pii" },
    ),
  });
  const REDACTED = { old: "[REDACTED]", new: "[REDACTED]" };

  it("gives exactly the old diff when no column has a level and the field is ordinary", () => {
    const plain = lineItemsChange(config, rowsBefore, rowsAfter);
    for (const level of [undefined, "public", "internal"] as const) {
      expect(lineItemsChange(config, rowsBefore, rowsAfter, level)).toEqual(
        plain,
      );
    }
    expect(plain.diff).toEqual({
      added: [],
      removed: [],
      changed: [
        {
          id: "r1",
          qty: { old: 1, new: 2 },
          unit_price: { old: 18500, new: 19999 },
        },
        { id: "r2", lot: { old: "L-78", new: "L-90" } },
      ],
    });
  });

  it("keeps the key and the row, hides both values of a financial column, and shows the other cells", () => {
    const change = lineItemsChange(
      withLevels({ unit_price: "financial" }),
      rowsBefore,
      rowsAfter,
    );
    expect(change.diff).toEqual({
      added: [],
      removed: [],
      changed: [
        { id: "r1", qty: { old: 1, new: 2 }, unit_price: REDACTED },
        { id: "r2", lot: { old: "L-78", new: "L-90" } },
      ],
    });
    const text = JSON.stringify(change);
    expect(text).not.toContain("18500");
    expect(text).not.toContain("19999");
  });

  it("still lists a row whose only change is in a redacted cell, and omits a redacted cell that did not change", () => {
    const change = lineItemsChange(
      withLevels({ unit_price: "financial" }),
      rowsBefore,
      [
        rowsBefore[0] as (typeof rowsBefore)[0],
        { ...rowsBefore[1]!, unit_price: 1300 },
      ],
    );
    expect(change.diff).toEqual({
      added: [],
      removed: [],
      changed: [{ id: "r2", unit_price: REDACTED }],
    });
  });

  it("keeps the count and the totals, including a total of a column that uses a redacted one", () => {
    const hidden = lineItemsChange(
      withLevels({ unit_price: "financial" }),
      rowsBefore,
      rowsAfter,
    );
    const open = lineItemsChange(config, rowsBefore, rowsAfter);
    expect(hidden.rowCount).toEqual(open.rowCount);
    expect(hidden.totals).toEqual(open.totals);
  });

  it("redacts a computed column that uses a redacted column, if a cell is stored under it", () => {
    const stored = (amount: number) => [
      { id: "r1", code: "PL-1", qty: 1, unit_price: 5, amount },
    ];
    const change = lineItemsChange(
      withLevels({ unit_price: "financial" }),
      stored(111),
      stored(222),
    );
    expect(change.diff).toEqual({
      added: [],
      removed: [],
      changed: [{ id: "r1", amount: REDACTED }],
    });
    expect(JSON.stringify(change.diff)).not.toMatch(/111|222/);
  });

  it("carries the level through a chain of computed columns", () => {
    const chained: LineItemsConfig = {
      columns: [
        { key: "base", label: "Base", type: "currency", sensitivity: "pii" },
        { key: "mid", label: "Mid", type: "currency", compute: "base * 2" },
        { key: "top", label: "Top", type: "currency", compute: "mid + 1" },
        { key: "open", label: "Open", type: "text" },
      ],
      totals: [],
    };
    const change = lineItemsChange(
      chained,
      [{ id: "r1", base: 1, mid: 2, top: 3, open: "a" }],
      [{ id: "r1", base: 9, mid: 8, top: 7, open: "b" }],
    );
    expect(change.diff).toEqual({
      added: [],
      removed: [],
      changed: [
        {
          id: "r1",
          base: REDACTED,
          mid: REDACTED,
          open: { old: "a", new: "b" },
          top: REDACTED,
        },
      ],
    });
  });

  it("redacts a text column tagged pii", () => {
    const change = lineItemsChange(
      withLevels({ code: "pii" }),
      [{ id: "r1", code: "Asha Rao", qty: 1 }],
      [{ id: "r1", code: "Meera Nair", qty: 2 }],
    );
    expect(change.diff).toEqual({
      added: [],
      removed: [],
      changed: [{ id: "r1", code: REDACTED, qty: { old: 1, new: 2 } }],
    });
  });

  it("redacts every cell when the field itself is pii or financial, and still keeps ids, count and totals", () => {
    for (const level of ["pii", "financial"] as const) {
      const change = lineItemsChange(config, rowsBefore, rowsAfter, level);
      expect(change.diff).toEqual({
        added: [],
        removed: [],
        changed: [
          { id: "r1", qty: REDACTED, unit_price: REDACTED },
          { id: "r2", lot: REDACTED },
        ],
      });
      expect(change.totals).toEqual(
        lineItemsChange(config, rowsBefore, rowsAfter).totals,
      );
    }
  });

  it("does not let a column's own public level lower the field's", () => {
    const change = lineItemsChange(
      withLevels({ lot: "public" }),
      rowsBefore,
      rowsAfter,
      "pii",
    );
    expect(JSON.stringify(change)).not.toContain("L-90");
  });

  it("still replaces a diff that is too large by counts, and the counts carry no cell", () => {
    const many = (price: number) =>
      Array.from({ length: 200 }, (_, i) => ({
        id: `row-${String(i).padStart(3, "0")}`,
        unit_price: price + i,
      }));
    const change = lineItemsChange(
      withLevels({ unit_price: "financial" }),
      many(1000),
      many(5000),
    );
    expect(change.diff).toEqual({
      added: 0,
      removed: 0,
      changed: 200,
      truncated: true,
    });
  });

  it("names a row added or removed by id only, whatever its cells hold", () => {
    const change = lineItemsChange(
      withLevels({ unit_price: "financial", code: "pii" }),
      [{ id: "r1", code: "Asha Rao", unit_price: 777 }],
      [{ id: "r2", code: "Meera Nair", unit_price: 888 }],
    );
    expect(change.diff).toEqual({
      added: ["r2"],
      removed: ["r1"],
      changed: [],
    });
  });
});
