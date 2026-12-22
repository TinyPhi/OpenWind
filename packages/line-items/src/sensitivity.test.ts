import { describe, it, expect } from "vitest";
import { validateConfig, type LineItemsConfig } from "./config.js";
import { isRedacting, redactedColumnKeys } from "./sensitivity.js";

function config(columns: unknown[]): LineItemsConfig {
  const r = validateConfig({ columns, totals: [] });
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.config;
}

const text = { type: "text" } as const;
const money = { type: "currency" } as const;

describe("a column's sensitivity in a definition (R1)", () => {
  it("accepts each of the four levels", () => {
    for (const sensitivity of ["public", "internal", "pii", "financial"]) {
      const r = validateConfig({
        columns: [{ key: "a", label: "A", ...text, sensitivity }],
      });
      expect(r.ok).toBe(true);
    }
  });

  it("refuses an unknown level and names the column", () => {
    const r = validateConfig({
      columns: [{ key: "a", label: "A", ...text, sensitivity: "secret" }],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.map((e) => e.code)).toEqual(["BAD_SENSITIVITY"]);
      expect(r.errors[0]?.column).toBe("a");
    }
  });

  it("refuses a level that is not a string, and an empty one", () => {
    for (const sensitivity of [1, true, null, "", ["pii"], { level: "pii" }]) {
      const r = validateConfig({
        columns: [{ key: "a", label: "A", ...text, sensitivity }],
      });
      expect(r.ok, JSON.stringify(sensitivity)).toBe(false);
    }
  });

  it("is case sensitive, like a field's level", () => {
    const r = validateConfig({
      columns: [{ key: "a", label: "A", ...text, sensitivity: "PII" }],
    });
    expect(r.ok).toBe(false);
  });

  it("accepts a definition without the key and keeps it as it was", () => {
    const c = config([{ key: "a", label: "A", ...text }]);
    expect(c.columns[0]).not.toHaveProperty("sensitivity");
  });

  it("keeps the level on the validated column", () => {
    const c = config([
      { key: "a", label: "A", ...text, sensitivity: "financial" },
    ]);
    expect(c.columns[0]?.sensitivity).toBe("financial");
  });
});

describe("isRedacting", () => {
  it("is true for pii and financial only", () => {
    expect(isRedacting("pii")).toBe(true);
    expect(isRedacting("financial")).toBe(true);
    expect(isRedacting("public")).toBe(false);
    expect(isRedacting("internal")).toBe(false);
    expect(isRedacting(undefined)).toBe(false);
  });
});

describe("redactedColumnKeys", () => {
  const stockist = config([
    { key: "item", label: "Item", ...text },
    { key: "qty", label: "Qty", type: "number" },
    {
      key: "unit_price",
      label: "Unit price",
      ...money,
      sensitivity: "financial",
    },
    {
      key: "line_total",
      label: "Line total",
      ...money,
      compute: "qty * unit_price",
    },
    { key: "patient", label: "Patient", ...text, sensitivity: "pii" },
  ]);

  it("returns nothing when no column has a level and the table is ordinary", () => {
    const plain = config([
      { key: "a", label: "A", ...text },
      { key: "b", label: "B", type: "number" },
    ]);
    expect(redactedColumnKeys(plain).size).toBe(0);
    expect(redactedColumnKeys(plain, "public").size).toBe(0);
    expect(redactedColumnKeys(plain, "internal").size).toBe(0);
  });

  it("redacts a column tagged pii or financial and no other", () => {
    const c = config([
      { key: "a", label: "A", ...text, sensitivity: "pii" },
      { key: "b", label: "B", ...text, sensitivity: "financial" },
      { key: "c", label: "C", ...text, sensitivity: "internal" },
      { key: "d", label: "D", ...text, sensitivity: "public" },
      { key: "e", label: "E", ...text },
    ]);
    expect([...redactedColumnKeys(c)].sort()).toEqual(["a", "b"]);
  });

  it("redacts a computed column that uses a redacted column (R2)", () => {
    const keys = redactedColumnKeys(stockist);
    expect(keys.has("unit_price")).toBe(true);
    expect(keys.has("line_total")).toBe(true);
    expect(keys.has("qty")).toBe(false);
    expect(keys.has("item")).toBe(false);
    expect(keys.has("patient")).toBe(true);
  });

  it("carries the level through a chain of computed columns, in any order", () => {
    const columns = [
      { key: "c3", label: "C3", ...money, compute: "c2 + 1" },
      { key: "c2", label: "C2", ...money, compute: "c1 * 2" },
      { key: "c1", label: "C1", ...money, compute: "base" },
      { key: "base", label: "Base", ...money, sensitivity: "financial" },
      { key: "other", label: "Other", ...money },
    ];
    expect([...redactedColumnKeys(config(columns))].sort()).toEqual([
      "base",
      "c1",
      "c2",
      "c3",
    ]);
    expect(
      [...redactedColumnKeys(config([...columns].reverse()))].sort(),
    ).toEqual(["base", "c1", "c2", "c3"]);
  });

  it("redacts a computed column that mixes a redacted and an open input", () => {
    const c = config([
      { key: "open", label: "Open", ...money },
      { key: "hidden", label: "Hidden", ...money, sensitivity: "pii" },
      { key: "mix", label: "Mix", ...money, compute: "open + hidden" },
    ]);
    expect(redactedColumnKeys(c).has("mix")).toBe(true);
  });

  it("does not redact a computed column whose inputs are all open", () => {
    const c = config([
      { key: "qty", label: "Qty", type: "number" },
      { key: "rate", label: "Rate", ...money },
      { key: "amount", label: "Amount", ...money, compute: "qty * rate" },
      { key: "secret", label: "Secret", ...text, sensitivity: "pii" },
    ]);
    expect([...redactedColumnKeys(c)]).toEqual(["secret"]);
  });

  it("redacts a computed column that is itself tagged, whatever its inputs", () => {
    const c = config([
      { key: "qty", label: "Qty", type: "number" },
      {
        key: "amount",
        label: "Amount",
        ...money,
        compute: "qty * 2",
        sensitivity: "financial",
      },
    ]);
    expect([...redactedColumnKeys(c)]).toEqual(["amount"]);
  });

  it("never lowers a computed column to its own public level (R2)", () => {
    const c = config([
      { key: "price", label: "Price", ...money, sensitivity: "financial" },
      {
        key: "amount",
        label: "Amount",
        ...money,
        compute: "price * 2",
        sensitivity: "public",
      },
    ]);
    expect(redactedColumnKeys(c).has("amount")).toBe(true);
  });

  it("redacts every column, retired ones too, when the table is pii or financial", () => {
    const c = config([
      { key: "a", label: "A", ...text },
      { key: "b", label: "B", ...text, retired: true },
      { key: "c", label: "C", ...text, sensitivity: "public" },
    ]);
    for (const level of ["pii", "financial"] as const) {
      expect([...redactedColumnKeys(c, level)].sort()).toEqual(["a", "b", "c"]);
    }
  });

  it("does not let a column weaken a pii table with its own public level", () => {
    const c = config([
      { key: "a", label: "A", ...text, sensitivity: "public" },
    ]);
    expect(redactedColumnKeys(c, "pii").has("a")).toBe(true);
  });

  it("keeps a retired column's own level and the compute rule", () => {
    const c = config([
      { key: "old", label: "Old", ...money, retired: true, sensitivity: "pii" },
      { key: "new", label: "New", ...money },
    ]);
    expect([...redactedColumnKeys(c)]).toEqual(["old"]);
  });

  it("does not change the definition it is given", () => {
    const before = JSON.stringify(stockist);
    redactedColumnKeys(stockist);
    redactedColumnKeys(stockist, "pii");
    expect(JSON.stringify(stockist)).toBe(before);
  });
});

describe("redactedColumnKeys on a definition that was never validated", () => {
  const raw = (columns: unknown): LineItemsConfig =>
    ({ columns, totals: [] }) as unknown as LineItemsConfig;

  it("ends on a cycle between computed columns", () => {
    const c = raw([
      {
        key: "a",
        label: "A",
        type: "number",
        compute: "b",
        sensitivity: "pii",
      },
      { key: "b", label: "B", type: "number", compute: "a" },
    ]);
    expect([...redactedColumnKeys(c)].sort()).toEqual(["a", "b"]);
  });

  it("ignores a reference to a column that is not there", () => {
    const c = raw([
      { key: "a", label: "A", type: "number", compute: "ghost * 2" },
    ]);
    expect(redactedColumnKeys(c).size).toBe(0);
  });

  it("ignores an expression that does not parse", () => {
    const c = raw([
      { key: "p", label: "P", type: "number", sensitivity: "pii" },
      { key: "a", label: "A", type: "number", compute: "p +* (" },
    ]);
    expect([...redactedColumnKeys(c)]).toEqual(["p"]);
  });

  it("returns an empty set for junk instead of throwing", () => {
    for (const columns of [
      undefined,
      null,
      "columns",
      42,
      {},
      [],
      [null, 1, "x", [], {}],
      [{ key: 5 }],
    ]) {
      expect(redactedColumnKeys(raw(columns)).size).toBe(0);
    }
    expect(
      redactedColumnKeys(undefined as unknown as LineItemsConfig).size,
    ).toBe(0);
  });

  it("still finds a tagged column among junk entries", () => {
    const c = raw([null, { key: "a", sensitivity: "financial" }, 3]);
    expect([...redactedColumnKeys(c)]).toEqual(["a"]);
  });

  it("follows a chain longer than the usual maximum of columns", () => {
    const columns: unknown[] = [
      { key: "k0", label: "K0", type: "number", sensitivity: "pii" },
    ];
    for (let i = 1; i <= 30; i += 1) {
      columns.unshift({
        key: `k${i}`,
        label: `K${i}`,
        type: "number",
        compute: `k${i - 1}`,
      });
    }
    expect(redactedColumnKeys(raw(columns)).size).toBe(31);
  });
});
