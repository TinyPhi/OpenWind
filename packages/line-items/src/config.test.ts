import { describe, it, expect } from "vitest";
import {
  computeOrder,
  RESERVED_KEYS,
  validateConfig,
  type ConfigError,
} from "./config.js";

const base = {
  columns: [
    { key: "qty", label: "Qty", type: "number", required: true },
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

function errorsOf(input: unknown): ConfigError[] {
  const r = validateConfig(input);
  if (r.ok) throw new Error("expected the configuration to be refused");
  return r.errors;
}

function codes(input: unknown): string[] {
  return errorsOf(input).map((e) => e.code);
}

function withColumns(columns: unknown[], totals: unknown[] = []): unknown {
  return { columns, totals };
}

describe("validateConfig accepts a good definition", () => {
  it("returns the configuration", () => {
    const r = validateConfig(base);
    expect(r.ok).toBe(true);
  });

  it("accepts every column type", () => {
    const r = validateConfig(
      withColumns([
        { key: "note", label: "Note", type: "text" },
        {
          key: "n",
          label: "N",
          type: "number",
          min: 0,
          max: "100",
          decimals: 3,
        },
        { key: "c", label: "C", type: "currency" },
        { key: "d", label: "D", type: "date" },
        { key: "e", label: "E", type: "enum", options: ["a", "b"] },
      ]),
    );
    expect(r.ok).toBe(true);
  });
});

describe("validateConfig names the offending column", () => {
  it("refuses a bad shape", () => {
    expect(codes(null)).toEqual(["NOT_AN_OBJECT"]);
    expect(codes({})).toContain("BAD_COLUMNS");
    expect(codes({ columns: [] })).toContain("BAD_COLUMNS");
    expect(codes({ ...base, extra: 1 })).toContain("UNKNOWN_PROPERTY");
  });

  it("allows 12 columns and no more", () => {
    const twelve = Array.from({ length: 12 }, (_, i) => ({
      key: `c${i}`,
      label: "C",
      type: "text",
    }));
    expect(validateConfig(withColumns(twelve)).ok).toBe(true);
    const thirteen = [...twelve, { key: "c12", label: "C", type: "text" }];
    expect(codes(withColumns(thirteen))).toContain("TOO_MANY_COLUMNS");
  });

  it.each([
    ["an upper-case key", { key: "Qty", label: "Q", type: "text" }, "BAD_KEY"],
    [
      "a key starting with a digit",
      { key: "1qty", label: "Q", type: "text" },
      "BAD_KEY",
    ],
    [
      "a key with a dash",
      { key: "unit-price", label: "Q", type: "text" },
      "BAD_KEY",
    ],
    [
      "a key over 64 characters",
      { key: "k".repeat(65), label: "Q", type: "text" },
      "BAD_KEY",
    ],
    [
      "the reserved key id",
      { key: "id", label: "Q", type: "text" },
      "RESERVED_KEY",
    ],
    [
      "the reserved key round",
      { key: "round", label: "Q", type: "text" },
      "RESERVED_KEY",
    ],
    [
      "the inherited member name constructor",
      { key: "constructor", label: "Q", type: "text" },
      "RESERVED_KEY",
    ],
    [
      "the inherited member name prototype",
      { key: "prototype", label: "Q", type: "text" },
      "RESERVED_KEY",
    ],
    ["no label", { key: "q", type: "text" }, "BAD_LABEL"],
    ["an unknown type", { key: "q", label: "Q", type: "blob" }, "BAD_TYPE"],
    [
      "an enum without options",
      { key: "q", label: "Q", type: "enum" },
      "BAD_OPTIONS",
    ],
    [
      "duplicate options",
      { key: "q", label: "Q", type: "enum", options: ["a", "a"] },
      "BAD_OPTIONS",
    ],
    [
      "options on a text column",
      { key: "q", label: "Q", type: "text", options: ["a"] },
      "BAD_OPTIONS",
    ],
    [
      "min on a text column",
      { key: "q", label: "Q", type: "text", min: 1 },
      "BAD_RANGE",
    ],
    [
      "a min that is not a number",
      { key: "q", label: "Q", type: "number", min: "x" },
      "BAD_RANGE",
    ],
    [
      "min above max",
      { key: "q", label: "Q", type: "number", min: 5, max: 1 },
      "BAD_RANGE",
    ],
    [
      "decimals on a date",
      { key: "q", label: "Q", type: "date", decimals: 2 },
      "BAD_DECIMALS",
    ],
    [
      "too many decimals",
      { key: "q", label: "Q", type: "number", decimals: 9 },
      "BAD_DECIMALS",
    ],
    [
      "a fractional decimals setting",
      { key: "q", label: "Q", type: "number", decimals: 1.5 },
      "BAD_DECIMALS",
    ],
    [
      "compute on a text column",
      { key: "q", label: "Q", type: "text", compute: "1" },
      "NOT_NUMERIC",
    ],
    [
      "a required computed column",
      { key: "q", label: "Q", type: "number", compute: "1", required: true },
      "COMPUTED_REQUIRED",
    ],
    [
      "an unknown property",
      { key: "q", label: "Q", type: "text", colour: "red" },
      "UNKNOWN_PROPERTY",
    ],
  ])("refuses %s", (_what, column, code) => {
    const errors = errorsOf(withColumns([column]));
    expect(errors.map((e) => e.code)).toContain(code);
    expect(errors.find((e) => e.code === code)?.column).toBeDefined();
  });

  it("refuses a repeated key", () => {
    expect(
      codes(
        withColumns([
          { key: "q", label: "Q", type: "text" },
          { key: "q", label: "Q2", type: "text" },
        ]),
      ),
    ).toContain("DUPLICATE_KEY");
  });
});

describe("validateConfig checks computed columns when the field is defined", () => {
  const cols = (compute: string): unknown =>
    withColumns([
      { key: "a", label: "A", type: "number" },
      { key: "label", label: "L", type: "text" },
      { key: "gone", label: "G", type: "number", retired: true },
      { key: "x", label: "X", type: "number", compute },
    ]);

  it("refuses an expression that does not parse", () => {
    const e = errorsOf(cols("a +"));
    expect(e.map((x) => x.code)).toEqual(["BAD_EXPRESSION"]);
    expect(e[0]?.column).toBe("x");
  });
  it("refuses a key that is not a column", () => {
    expect(codes(cols("a + nope"))).toEqual(["UNKNOWN_REFERENCE"]);
  });
  it("refuses a key that is not a number or currency column", () => {
    expect(codes(cols("a + label"))).toEqual(["NON_NUMERIC_REFERENCE"]);
  });
  it("refuses a retired column", () => {
    expect(codes(cols("a + gone"))).toEqual(["RETIRED_REFERENCE"]);
  });
  it("refuses a column that uses itself", () => {
    expect(codes(cols("x + 1"))).toEqual(["COMPUTE_CYCLE"]);
  });
  it("refuses a cycle through other computed columns, naming each column on it", () => {
    const e = errorsOf(
      withColumns([
        { key: "a", label: "A", type: "number", compute: "b + 1" },
        { key: "b", label: "B", type: "number", compute: "c + 1" },
        { key: "c", label: "C", type: "number", compute: "a + 1" },
        { key: "d", label: "D", type: "number", compute: "1" },
      ]),
    );
    expect(
      e
        .filter((x) => x.code === "COMPUTE_CYCLE")
        .map((x) => x.column)
        .sort(),
    ).toEqual(["a", "b", "c"]);
  });
  it("refuses an expression over the length or depth limit", () => {
    expect(codes(cols("1".repeat(201)))).toEqual(["BAD_EXPRESSION"]);
    expect(codes(cols(`${"(".repeat(9)}1${")".repeat(9)}`))).toEqual([
      "BAD_EXPRESSION",
    ]);
  });
  it("orders computed columns so each follows the ones it uses", () => {
    const r = validateConfig(
      withColumns([
        { key: "net", label: "N", type: "currency", compute: "gross + tax" },
        { key: "q", label: "Q", type: "number" },
        { key: "gross", label: "G", type: "currency", compute: "q * 2" },
        { key: "tax", label: "T", type: "currency", compute: "gross * 0.1" },
      ]),
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      const order = computeOrder(r.config);
      expect(order.indexOf("gross")).toBeLessThan(order.indexOf("tax"));
      expect(order.indexOf("tax")).toBeLessThan(order.indexOf("net"));
    }
  });
});

describe("validateConfig checks totals", () => {
  const cols = [
    { key: "name", label: "Name", type: "text" },
    { key: "qty", label: "Qty", type: "number" },
    { key: "old", label: "Old", type: "number", retired: true },
  ];

  it("accepts sum, min and max over numbers, and count over anything", () => {
    expect(
      validateConfig(
        withColumns(cols, [
          { column: "qty", aggregate: "sum" },
          { column: "name", aggregate: "count" },
        ]),
      ).ok,
    ).toBe(true);
  });
  it.each([
    [
      "a column that is not there",
      { column: "nope", aggregate: "sum" },
      "BAD_TOTAL",
    ],
    ["an unknown aggregate", { column: "qty", aggregate: "avg" }, "BAD_TOTAL"],
    ["a sum over text", { column: "name", aggregate: "sum" }, "NOT_NUMERIC"],
    [
      "a total over a retired column",
      { column: "old", aggregate: "sum" },
      "RETIRED_REFERENCE",
    ],
    [
      "an unknown property",
      { column: "qty", aggregate: "sum", extra: 1 },
      "UNKNOWN_PROPERTY",
    ],
  ])("refuses %s", (_what, total, code) => {
    expect(codes(withColumns(cols, [total]))).toContain(code);
  });
  it("keeps one total per column", () => {
    expect(
      codes(
        withColumns(cols, [
          { column: "qty", aggregate: "sum" },
          { column: "qty", aggregate: "max" },
        ]),
      ),
    ).toContain("DUPLICATE_TOTAL");
  });
});

describe("validateConfig checks the row cap", () => {
  it("accepts 1 to 200 and refuses the rest", () => {
    expect(validateConfig({ ...base, maxRows: 200 }).ok).toBe(true);
    expect(validateConfig({ ...base, maxRows: 1 }).ok).toBe(true);
    for (const bad of [0, 201, 1.5, "10"]) {
      expect(codes({ ...base, maxRows: bad })).toContain("BAD_MAX_ROWS");
    }
  });
});

describe("validateConfig does not echo a huge string back", () => {
  it("caps an oversize key, property name and type in its messages", () => {
    const huge = "x".repeat(100_000);
    const errors = errorsOf({
      columns: [{ key: huge, label: "L", type: huge, [huge]: 1 }],
      totals: [{ column: huge, aggregate: "sum", [huge]: 1 }],
      [huge]: 1,
    });
    expect(errors.length).toBeGreaterThan(0);
    for (const e of errors) {
      expect(e.message.length).toBeLessThan(300);
      expect((e.column ?? "").length).toBeLessThan(100);
    }
  });
});

describe("the reserved keys", () => {
  it("are exported, and each one is refused as a column key", () => {
    expect([...RESERVED_KEYS].sort()).toEqual([
      "constructor",
      "id",
      "prototype",
      "round",
    ]);
    for (const key of RESERVED_KEYS) {
      const result = validateConfig({
        columns: [{ key, label: "X", type: "text" }],
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.map((e) => e.code)).toContain("RESERVED_KEY");
      }
    }
  });
});
