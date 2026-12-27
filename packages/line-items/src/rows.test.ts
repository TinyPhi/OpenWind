import { describe, it, expect } from "vitest";
import { validateConfig, type LineItemsConfig } from "./config.js";
import {
  computeTable,
  formatCell,
  MAX_ROW_ERRORS,
  validateRows,
  type RowErrorCode,
} from "./rows.js";

function configOf(input: unknown): LineItemsConfig {
  const r = validateConfig(input);
  if (!r.ok)
    throw new Error(`test configuration refused: ${JSON.stringify(r.errors)}`);
  return r.config;
}

const items = configOf({
  columns: [
    { key: "code", label: "Code", type: "text" },
    {
      key: "qty",
      label: "Qty",
      type: "number",
      required: true,
      min: 1,
      max: 1000,
    },
    { key: "unit_price", label: "Unit price", type: "currency", min: "0" },
    { key: "kind", label: "Kind", type: "enum", options: ["new", "used"] },
    { key: "used_on", label: "Used on", type: "date" },
    {
      key: "amount",
      label: "Amount",
      type: "currency",
      compute: "qty * unit_price",
    },
    { key: "old", label: "Old", type: "text", retired: true },
  ],
  totals: [{ column: "amount", aggregate: "sum" }],
  maxRows: 5,
});

function codes(rows: unknown): RowErrorCode[] {
  return validateRows(items, rows).map((e) => e.code);
}

describe("validateRows accepts good rows", () => {
  it("accepts rows with every kind of cell, numbers or decimal strings, and an id", () => {
    expect(
      validateRows(items, [
        {
          id: "r1",
          code: "A-1",
          qty: 3,
          unit_price: "10.50",
          kind: "used",
          used_on: "2026-02-28",
        },
        { qty: "2.0000".slice(0, 1), unit_price: 5 },
      ]),
    ).toEqual([]);
  });
  it("accepts an empty list (the engine stores it as absent)", () => {
    expect(validateRows(items, [])).toEqual([]);
  });
  it("treats null, undefined and an empty string as no value", () => {
    expect(
      validateRows(items, [
        { qty: 1, code: null, kind: "", used_on: undefined },
      ]),
    ).toEqual([]);
  });
});

describe("validateRows names the row and the column", () => {
  it("reports the row and column of each problem", () => {
    const errors = validateRows(items, [
      { qty: 1 },
      { qty: 0 },
      { qty: 1, kind: "broken" },
    ]);
    expect(errors.map((e) => [e.row, e.column, e.code])).toEqual([
      [1, "qty", "OUT_OF_RANGE"],
      [2, "kind", "NOT_AN_OPTION"],
    ]);
  });
  it.each([
    ["a missing required cell", [{ code: "x" }], "REQUIRED"],
    ["a value below min", [{ qty: 0 }], "OUT_OF_RANGE"],
    ["a value above max", [{ qty: 1001 }], "OUT_OF_RANGE"],
    ["a value that is not a number", [{ qty: "lots" }], "WRONG_TYPE"],
    ["a number written in exponent form", [{ qty: "1e2" }], "WRONG_TYPE"],
    [
      "too many decimals",
      [{ qty: 1, unit_price: "1.234" }],
      "TOO_MANY_DECIMALS",
    ],
    ["a text cell that is a number", [{ qty: 1, code: 5 }], "WRONG_TYPE"],
    [
      "a text cell over 500 characters",
      [{ qty: 1, code: "x".repeat(501) }],
      "TEXT_TOO_LONG",
    ],
    [
      "a value not among the options",
      [{ qty: 1, kind: "other" }],
      "NOT_AN_OPTION",
    ],
    ["an impossible date", [{ qty: 1, used_on: "2026-02-30" }], "BAD_DATE"],
    [
      "a date in the wrong format",
      [{ qty: 1, used_on: "28/02/2026" }],
      "BAD_DATE",
    ],
    [
      "a column that does not exist",
      [{ qty: 1, colour: "red" }],
      "UNKNOWN_COLUMN",
    ],
    [
      "a value for a computed column",
      [{ qty: 1, amount: 10 }],
      "COMPUTED_VALUE_SENT",
    ],
    ["a value for a retired column", [{ qty: 1, old: "x" }], "RETIRED_COLUMN"],
    ["a row that is not an object", [7], "ROW_NOT_AN_OBJECT"],
    ["a row that is a list", [[1]], "ROW_NOT_AN_OBJECT"],
  ])("refuses %s", (_what, rows, code) => {
    expect(codes(rows)).toContain(code);
  });
  it("accepts a text cell of exactly 500 characters and the last day of a leap year", () => {
    expect(
      validateRows(items, [
        { qty: 1, code: "x".repeat(500), used_on: "2028-02-29" },
      ]),
    ).toEqual([]);
  });
  it("refuses a 29 February that is not a leap day", () => {
    expect(codes([{ qty: 1, used_on: "2027-02-29" }])).toEqual(["BAD_DATE"]);
  });
});

describe("validateRows bounds the table", () => {
  it("refuses anything that is not a list", () => {
    for (const bad of [null, "x", 5, { qty: 1 }])
      expect(codes(bad)).toEqual(["NOT_A_LIST"]);
  });
  it("refuses more rows than the column's maxRows, and only that", () => {
    const six = Array.from({ length: 6 }, () => ({ qty: 1 }));
    expect(codes(six)).toEqual(["TOO_MANY_ROWS"]);
    expect(codes(six.slice(0, 5))).toEqual([]);
  });
  it("never allows more than 200 rows", () => {
    const wide = configOf({
      columns: [{ key: "a", label: "A", type: "text" }],
      totals: [],
    });
    const rows = Array.from({ length: 201 }, () => ({ a: "x" }));
    expect(validateRows(wide, rows).map((e) => e.code)).toEqual([
      "TOO_MANY_ROWS",
    ]);
    expect(validateRows(wide, rows.slice(0, 200))).toEqual([]);
  });
  it("refuses a payload over 256 KB before looking at the rows", () => {
    const wide = configOf({
      columns: [{ key: "a", label: "A", type: "text" }],
      totals: [],
    });
    const rows = Array.from({ length: 200 }, () => ({
      a: "x".repeat(500),
      pad: "y".repeat(1000),
    }));
    expect(validateRows(wide, rows).map((e) => e.code)).toEqual([
      "PAYLOAD_TOO_LARGE",
    ]);
  });
  it("caps the number of errors it returns", () => {
    const cfg = configOf({
      columns: [{ key: "a", label: "A", type: "number", required: true }],
      totals: [],
    });
    const rows = Array.from({ length: 200 }, () => ({}));
    expect(validateRows(cfg, rows)).toHaveLength(MAX_ROW_ERRORS);
  });
});

describe("computeTable", () => {
  it("adds the computed cells and the totals, and never changes the stored rows", () => {
    const stored = [
      { id: "r1", code: "A", qty: 4, unit_price: "2500.00" },
      { id: "r2", code: "B", qty: 5, unit_price: "3100.00" },
    ];
    const snapshot = JSON.stringify(stored);
    const t = computeTable(items, stored);
    expect(t.rows).toEqual([
      { id: "r1", code: "A", qty: 4, unit_price: "2500.00", amount: 10000 },
      { id: "r2", code: "B", qty: 5, unit_price: "3100.00", amount: 15500 },
    ]);
    expect(t.rowCount).toBe(2);
    expect(t.totals).toEqual({ amount: 25500 });
    expect(JSON.stringify(stored)).toBe(snapshot);
  });

  it("keeps values stored under a retired column", () => {
    const t = computeTable(items, [{ qty: 1, unit_price: "1", old: "kept" }]);
    expect(t.rows[0]?.["old"]).toBe("kept");
  });

  it("is the same every time", () => {
    const rows = [{ qty: 3, unit_price: "0.335" }];
    expect(computeTable(items, rows)).toEqual(computeTable(items, rows));
  });

  it("handles an empty table", () => {
    expect(computeTable(items, [])).toEqual({
      exact: { rows: [], totals: { amount: "0" } },
      rows: [],
      rowCount: 0,
      totals: { amount: 0 },
    });
  });

  it("returns a null total for min and max when there is nothing to compare", () => {
    const cfg = configOf({
      columns: [{ key: "n", label: "N", type: "number" }],
      totals: [{ column: "n", aggregate: "max" }],
    });
    expect(computeTable(cfg, [{}, { n: null }]).totals).toEqual({ n: null });
  });

  it("does not throw on junk stored values", () => {
    const t = computeTable(items, [
      { qty: { x: 1 }, unit_price: [1], code: 5 },
      {},
    ]);
    expect(t.rows.map((r) => r["amount"])).toEqual([null, null]);
  });
});

describe("computeTable gives every digit of a long value as text (#1338)", () => {
  const money = (aggregate: string): LineItemsConfig =>
    configOf({
      columns: [
        { key: "qty", label: "Qty", type: "number" },
        { key: "price", label: "Price", type: "currency" },
        {
          key: "amount",
          label: "Amount",
          type: "currency",
          compute: "qty * price",
        },
      ],
      totals: [
        { column: "amount", aggregate },
        { column: "price", aggregate },
      ],
    });
  const rows = [
    { qty: 1, price: "1234567890123456.78" },
    { qty: 3, price: "1234567890123456.79" },
    { qty: 1, price: "-9999999999999999.01" },
  ];

  it("in computed cells, where the JS number has lost the last digits", () => {
    const t = computeTable(money("sum"), rows);
    expect(t.exact.rows).toEqual([
      { amount: "1234567890123456.78" },
      { amount: "3703703670370370.37" },
      { amount: "-9999999999999999.01" },
    ]);
    // The documented numbers stay the nearest double.
    expect(t.rows.map((r) => r["amount"])).toEqual(
      t.exact.rows.map((r) => Number(r["amount"])),
    );
    expect(String(t.rows[0]?.["amount"])).not.toBe("1234567890123456.78");
  });

  it.each([
    ["sum", "-5061728439506171.86", "-7530864219753085.44"],
    ["min", "-9999999999999999.01", "-9999999999999999.01"],
    ["max", "3703703670370370.37", "1234567890123456.79"],
    ["count", "3", "3"],
  ])("in a %s total", (aggregate, amount, price) => {
    const t = computeTable(money(aggregate), rows);
    expect(t.exact.totals).toEqual({ amount, price });
    expect(t.totals).toEqual({ amount: Number(amount), price: Number(price) });
  });

  it("tells two totals apart that are the same JS number", () => {
    const one = computeTable(money("sum"), [
      { qty: 1, price: "1234567890123456.78" },
    ]);
    const other = computeTable(money("sum"), [
      { qty: 1, price: "1234567890123456.79" },
    ]);
    expect(one.totals).toEqual(other.totals);
    expect(one.exact.totals).not.toEqual(other.exact.totals);
  });

  it("writes one text for a value however many trailing zeros it was typed with", () => {
    const t = computeTable(money("sum"), [
      { qty: "2", price: "5.50" },
      { qty: 1, price: "1.00" },
    ]);
    expect(t.exact.rows).toEqual([{ amount: "11" }, { amount: "1" }]);
    expect(t.exact.totals).toEqual({ amount: "12", price: "6.5" });
  });

  it("is null for an empty cell and for min or max of nothing, and 0 for a sum or count of nothing", () => {
    const empty = [{ qty: 1, price: null }, {}];
    const max = computeTable(money("max"), empty);
    expect(max.exact.rows).toEqual([{ amount: null }, { amount: null }]);
    expect(max.exact.totals).toEqual({ amount: null, price: null });
    for (const aggregate of ["sum", "count"])
      expect(computeTable(money(aggregate), empty).exact.totals).toEqual({
        amount: "0",
        price: "0",
      });
  });
});

describe("formatCell", () => {
  it("writes numeric cells in their column's decimals", () => {
    const price = items.columns.find((c) => c.key === "unit_price");
    const qty = items.columns.find((c) => c.key === "qty");
    expect(price && formatCell(price, 5)).toBe("5.00");
    expect(price && formatCell(price, "7.5")).toBe("7.50");
    expect(qty && formatCell(qty, 3)).toBe("3");
    expect(price && formatCell(price, "nope")).toBe("");
  });
});

describe("computeTable on corrupted stored rows", () => {
  it("reads a row that is not an object as an empty row and keeps the count", () => {
    const t = computeTable(items, [
      null,
      5,
      "x",
      [1],
      { qty: 2, unit_price: "3" },
    ] as never);
    expect(t.rowCount).toBe(5);
    expect(t.rows.map((r) => r["amount"])).toEqual([null, null, null, null, 6]);
    expect(t.totals).toEqual({ amount: 6 });
  });
});

describe("validateRows does not echo a huge key back", () => {
  it("caps an oversize unknown column name", () => {
    const huge = "k".repeat(100_000);
    const errors = validateRows(items, [{ qty: 1, [huge]: 1 }]);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message.length).toBeLessThan(300);
    expect((errors[0]?.column ?? "").length).toBeLessThan(100);
  });
});

describe("a cell is the row's own value, never an inherited one (#1311)", () => {
  // A config saved before `constructor` was reserved may still hold such a column; reading an empty
  // cell of it must not return Object.prototype.constructor.
  const legacy: LineItemsConfig = {
    columns: [
      { key: "constructor", label: "Legacy", type: "text", required: true },
      { key: "qty", label: "Qty", type: "number" },
    ],
    totals: [{ column: "qty", aggregate: "sum" }],
  };

  it("treats an empty cell as empty, so a required column is still required", () => {
    const errors = validateRows(legacy, [{ qty: 1 }]);
    expect(errors.map((e) => e.code)).toEqual(["REQUIRED"]);
  });

  it("counts an empty cell as not filled in a count total", () => {
    const counted: LineItemsConfig = {
      columns: [{ key: "constructor", label: "Legacy", type: "text" }],
      totals: [{ column: "constructor", aggregate: "count" }],
    };
    expect(computeTable(counted, [{}, { constructor: "x" }]).totals).toEqual({
      constructor: 1,
    });
  });

  it("reads a numeric cell only from the row itself", () => {
    const numeric: LineItemsConfig = {
      columns: [{ key: "constructor", label: "Legacy", type: "number" }],
      totals: [{ column: "constructor", aggregate: "sum" }],
    };
    expect(computeTable(numeric, [{}, { constructor: 4 }]).totals).toEqual({
      constructor: 4,
    });
  });
});
