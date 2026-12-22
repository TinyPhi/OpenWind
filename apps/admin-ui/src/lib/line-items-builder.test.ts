import { describe, it, expect } from "vitest";
import { MAX_COLUMNS, shown, validateConfig } from "@platform/line-items";
import {
  addColumn,
  addTotal,
  baseKeyFromLabel,
  computeText,
  configFromDraft,
  draftFromConfig,
  emptyDraft,
  hasErrors,
  moveColumn,
  placeServerErrors,
  ref,
  refTarget,
  removeColumn,
  removeTotal,
  setColumn,
  setCompute,
  setKey,
  setLabel,
  setMaxRows,
  setRetired,
  setTotal,
  setType,
  storedConfigErrors,
  uniqueKey,
  validateDraft,
  type Draft,
} from "./line-items-builder.js";

const STORED = {
  columns: [
    { key: "code", label: "Code", type: "text", required: true },
    { key: "qty", label: "Qty", type: "number", decimals: 0, min: 0 },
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
    { key: "grade", label: "Grade", type: "enum", options: ["A", "B"] },
  ],
  totals: [
    { column: "qty", aggregate: "sum" },
    { column: "amount", aggregate: "sum", label: "Billed" },
  ],
  maxRows: 50,
};

function labelled(draft: Draft, ...labels: string[]): Draft {
  let d = draft;
  labels.forEach((label, i) => {
    if (i > 0) d = addColumn(d);
    const column = d.columns[i];
    if (column === undefined) throw new Error("no column");
    d = setLabel(d, column.uid, label);
  });
  return d;
}

const keys = (d: Draft): string[] => d.columns.map((c) => c.key);

/** What each total points at, as the key the column has now. */
const totalKeys = (d: Draft): string[] =>
  d.totals.map(
    (t) => d.columns.find((c) => ref(c.uid) === t.column)?.key ?? t.column,
  );

describe("keys from labels (A2)", () => {
  it("makes a valid key out of ordinary labels", () => {
    expect(baseKeyFromLabel("Unit price")).toBe("unit_price");
    expect(baseKeyFromLabel("  Qty  ")).toBe("qty");
    expect(baseKeyFromLabel("Item #2 (new)")).toBe("item_2_new");
    expect(baseKeyFromLabel("Prix unitaire é")).toBe("prix_unitaire_e");
    expect(baseKeyFromLabel("Größe")).toBe("gro_e");
  });

  it("never starts with a digit or an underscore", () => {
    expect(baseKeyFromLabel("2nd lot")).toBe("nd_lot");
    expect(baseKeyFromLabel("123")).toBe("c_123");
    expect(baseKeyFromLabel("__x")).toBe("x");
  });

  it("gives a usable key for a label with no Latin letters", () => {
    for (const label of ["मात्रा", "விலை", "", "   ", "!!!", "数量"]) {
      expect(baseKeyFromLabel(label)).toBe("column");
    }
  });

  it("avoids the reserved keys", () => {
    for (const reserved of ["id", "round", "constructor", "prototype"]) {
      const key = baseKeyFromLabel(reserved);
      expect(key).toBe(`${reserved}_col`);
    }
  });

  it("keeps a long label inside the key limit", () => {
    const key = baseKeyFromLabel("a".repeat(200));
    expect(key.length).toBeLessThanOrEqual(64);
    expect(uniqueKey(key, new Set([key])).length).toBeLessThanOrEqual(64);
  });

  it("makes a key unique with a numeric suffix", () => {
    expect(uniqueKey("qty", new Set())).toBe("qty");
    expect(uniqueKey("qty", new Set(["qty"]))).toBe("qty_2");
    expect(uniqueKey("qty", new Set(["qty", "qty_2", "qty_3"]))).toBe("qty_4");
  });

  it("every key it makes passes the shared validator, for many odd labels", () => {
    const labels = [
      "Unit price",
      "मात्रा",
      "id",
      "ROUND",
      "9 lives",
      "A/B",
      "x".repeat(300),
      "ünïcödé",
      "a-b-c",
      "_",
      "💥",
    ];
    let d = emptyDraft();
    labels.forEach((label, i) => {
      if (i > 0) d = addColumn(d);
      d = setLabel(d, d.columns[i]?.uid ?? "", label);
    });
    expect(new Set(keys(d)).size).toBe(keys(d).length);
    const errors = validateDraft(d);
    const bad = errors.columns
      .flat()
      .filter((e) =>
        ["BAD_KEY", "RESERVED_KEY", "DUPLICATE_KEY"].includes(e.code),
      );
    expect(bad).toEqual([]);
  });
});

describe("a new column's key follows its label (A2)", () => {
  it("derives the key from the label and keeps it unique", () => {
    const d = labelled(emptyDraft(), "Qty", "Qty", "Qty");
    expect(keys(d)).toEqual(["qty", "qty_2", "qty_3"]);
  });

  it("stops following the label once the user has typed the key", () => {
    let d = labelled(emptyDraft(), "Quantity");
    const uid = d.columns[0]?.uid ?? "";
    d = setKey(d, uid, "q");
    d = setLabel(d, uid, "Quantity shipped");
    expect(d.columns[0]?.key).toBe("q");
  });

  it("moves references to a key when the key changes", () => {
    let d = labelled(emptyDraft(), "Qty", "Price", "Amount");
    const [qty, price, amount] = d.columns.map((c) => c.uid);
    d = setType(d, qty ?? "", "number");
    d = setType(d, price ?? "", "currency");
    d = setType(d, amount ?? "", "currency");
    d = setCompute(d, amount ?? "", "qty * price + qty");
    d = {
      ...d,
      totals: [{ column: ref(qty ?? ""), aggregate: "sum", label: "" }],
    };
    d = setLabel(d, qty ?? "", "Quantity");
    expect(d.columns[0]?.key).toBe("quantity");
    expect(computeText(d, amount ?? "")).toBe("quantity * price + quantity");
    expect(totalKeys(d)).toEqual(["quantity"]);
  });

  it("does not touch a longer key that contains the old one", () => {
    let d = labelled(emptyDraft(), "Qty", "Qty shipped", "Total");
    const [qty, , total] = d.columns.map((c) => c.uid);
    d = setCompute(d, total ?? "", "qty + qty_shipped");
    d = setLabel(d, qty ?? "", "Count");
    expect(computeText(d, total ?? "")).toBe("count + qty_shipped");
  });

  it("moves references when the user types a new key", () => {
    let d = labelled(emptyDraft(), "Qty", "Total");
    const [qty, total] = d.columns.map((c) => c.uid);
    d = setCompute(d, total ?? "", "qty * 2");
    d = setKey(d, qty ?? "", "quantity");
    expect(computeText(d, total ?? "")).toBe("quantity * 2");
  });

  it("never rewrites a saved column's key from its label", () => {
    let d = draftFromConfig(STORED);
    const uid = d.columns[1]?.uid ?? "";
    d = setLabel(d, uid, "Quantity");
    expect(d.columns[1]?.label).toBe("Quantity");
    expect(d.columns[1]?.key).toBe("qty");
  });
});

describe("saved columns are protected (A3)", () => {
  it("refuses to change the key or the type of a saved column", () => {
    const d = draftFromConfig(STORED);
    const uid = d.columns[1]?.uid ?? "";
    expect(setKey(d, uid, "other")).toBe(d);
    expect(setType(d, uid, "text")).toBe(d);
  });

  it("refuses to remove a saved column and removes an unsaved one with its total", () => {
    let d = draftFromConfig(STORED);
    const saved = d.columns[0]?.uid ?? "";
    expect(removeColumn(d, saved)).toBe(d);
    d = addColumn(d);
    const added = d.columns[d.columns.length - 1];
    if (added === undefined) throw new Error("no column");
    d = setType(setLabel(d, added.uid, "Extra"), added.uid, "number");
    d = {
      ...d,
      totals: [
        ...d.totals,
        { column: ref(added.uid), aggregate: "sum", label: "" },
      ],
    };
    expect(totalKeys(d)).toContain("extra");
    d = removeColumn(d, added.uid);
    expect(keys(d)).not.toContain("extra");
    expect(totalKeys(d)).toEqual(["qty", "amount"]);
  });

  it("retires and restores a saved column only, and drops its total when retired", () => {
    let d = draftFromConfig(STORED);
    const qty = d.columns[1]?.uid ?? "";
    d = setRetired(d, qty, true);
    expect(d.columns[1]?.retired).toBe(true);
    expect(totalKeys(d)).toEqual(["amount"]);
    d = setRetired(d, qty, false);
    expect(d.columns[1]?.retired).toBe(false);

    const added = addColumn(d);
    const fresh = added.columns[added.columns.length - 1]?.uid ?? "";
    expect(setRetired(added, fresh, true)).toBe(added);
    expect(removeColumn(added, fresh).columns).toHaveLength(d.columns.length);
    expect(setRetired(d, "no-such-uid", true)).toBe(d);
  });

  it("clears what a new type cannot carry", () => {
    let d = labelled(emptyDraft(), "Grade");
    const uid = d.columns[0]?.uid ?? "";
    d = setType(d, uid, "enum");
    d = setColumn(d, uid, { options: ["A"] });
    d = setType(d, uid, "number");
    d = setColumn(d, uid, { min: "1", max: "9", decimals: "2" });
    d = setCompute(d, uid, "1 + 1");
    d = setType(d, uid, "text");
    expect(d.columns[0]).toMatchObject({
      options: [],
      min: "",
      max: "",
      decimals: "",
      compute: "",
    });
  });

  it("stops adding at the column limit", () => {
    let d = emptyDraft();
    for (let i = 0; i < 30; i++) d = addColumn(d);
    expect(d.columns).toHaveLength(MAX_COLUMNS);
    expect(addColumn(d)).toBe(d);
    expect(new Set(keys(d)).size).toBe(MAX_COLUMNS);
  });

  it("moves a column and stops at the ends, keeping every column", () => {
    const d = labelled(emptyDraft(), "A", "B", "C");
    const [a, b, c] = d.columns.map((x) => x.uid);
    expect(keys(moveColumn(d, b ?? "", -1))).toEqual(["b", "a", "c"]);
    expect(keys(moveColumn(d, b ?? "", 1))).toEqual(["a", "c", "b"]);
    expect(moveColumn(d, a ?? "", -1)).toBe(d);
    expect(moveColumn(d, c ?? "", 1)).toBe(d);
    expect(moveColumn(d, "no-such-uid", 1)).toBe(d);
  });
});

describe("totals", () => {
  it("adds a total over the first unused numeric column and removes it", () => {
    let d = draftFromConfig(STORED);
    d = { ...d, totals: [] };
    d = addTotal(d);
    expect(totalKeys(d)).toEqual(["qty"]);
    expect(d.totals[0]?.aggregate).toBe("sum");
    d = addTotal(d);
    d = addTotal(d);
    expect(totalKeys(d)).toEqual(["qty", "unit_price", "amount"]);
    d = addTotal(d);
    d = addTotal(d);
    expect(totalKeys(d)).toEqual([
      "qty",
      "unit_price",
      "amount",
      "code",
      "grade",
    ]);
    expect(d.totals.slice(3).map((t) => t.aggregate)).toEqual([
      "count",
      "count",
    ]);
    expect(addTotal(d)).toBe(d);
    d = removeTotal(d, 0);
    expect(totalKeys(d)[0]).toBe("unit_price");
    d = setTotal(d, 0, { aggregate: "max", label: "Top" });
    expect(d.totals[0]).toMatchObject({ aggregate: "max", label: "Top" });
    expect(totalKeys(d)[0]).toBe("unit_price");
  });
});

describe("a draft back to a definition (A1)", () => {
  it("round-trips a stored definition exactly", () => {
    expect(configFromDraft(draftFromConfig(STORED))).toEqual(STORED);
  });

  it("leaves out empty inputs and false flags", () => {
    const d = labelled(emptyDraft(), "Code");
    expect(configFromDraft(d)).toEqual({
      columns: [{ key: "code", label: "Code", type: "text" }],
    });
  });

  it("sends a bound as a number when it reads back the same, else as the text typed", () => {
    let d = labelled(emptyDraft(), "Qty");
    const uid = d.columns[0]?.uid ?? "";
    d = setType(d, uid, "number");
    d = setColumn(d, uid, { min: "0", max: "10.50", decimals: "2" });
    expect(configFromDraft(d)["columns"]).toEqual([
      {
        key: "qty",
        label: "Qty",
        type: "number",
        min: 0,
        max: "10.50",
        decimals: 2,
      },
    ]);
    d = setColumn(d, uid, { min: "1e3", max: "x", decimals: "1.5" });
    const [column] = configFromDraft(d)["columns"] as Array<
      Record<string, unknown>
    >;
    expect(column).toMatchObject({ min: "1e3", max: "x", decimals: "1.5" });
  });

  it("keeps a bound stored as text as text and one stored as a number as a number", () => {
    const stored = {
      columns: [
        { key: "a", label: "A", type: "number", min: 0, max: "999.99" },
        { key: "b", label: "B", type: "currency", min: "0", max: 10 },
      ],
      totals: [],
    };
    expect(configFromDraft(draftFromConfig(stored))).toEqual(stored);
  });

  it("passes a maxRows that is not a whole number on as typed, for the validator to name", () => {
    let d = labelled(emptyDraft(), "Code");
    d = setMaxRows(d, "50");
    expect(configFromDraft(d)["maxRows"]).toBe(50);
    d = setMaxRows(d, "abc");
    expect(configFromDraft(d)["maxRows"]).toBe("abc");
    expect(validateDraft(d).table.map((e) => e.code)).toEqual(["BAD_MAX_ROWS"]);
    d = setMaxRows(d, "  ");
    expect("maxRows" in configFromDraft(d)).toBe(false);
  });

  it("opens a damaged definition without throwing", () => {
    for (const odd of [
      null,
      undefined,
      5,
      "x",
      [],
      {},
      { columns: "no" },
      { columns: [1, null, "a"] },
    ]) {
      expect(() => draftFromConfig(odd)).not.toThrow();
    }
    const d = draftFromConfig({
      columns: [
        {
          key: 5,
          label: [],
          type: "weird",
          options: [1, "a"],
          sensitivity: "nope",
        },
      ],
      totals: [null, { column: 3, aggregate: "avg" }],
    });
    expect(d.columns[0]).toMatchObject({
      key: "",
      label: "",
      type: "text",
      options: ["a"],
      sensitivity: undefined,
      saved: true,
    });
    expect(d.totals).toEqual([{ column: "", aggregate: "sum", label: "" }]);
  });
});

// A small seeded generator, so a failure can be replayed.
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomConfig(seed: number): Record<string, unknown> {
  const r = rng(seed);
  const pick = <T>(list: readonly T[]): T =>
    list[Math.floor(r() * list.length)] as T;
  const count = 1 + Math.floor(r() * MAX_COLUMNS);
  const columns: Array<Record<string, unknown>> = [];
  const plainNumeric: string[] = [];
  const referenced = new Set<string>();
  for (let i = 0; i < count; i++) {
    const key = `c${i}_${pick(["a", "b", "qty", "price"])}`;
    const type = pick(["text", "number", "currency", "date", "enum"] as const);
    const column: Record<string, unknown> = { key, label: `Label ${i}`, type };
    const numeric = type === "number" || type === "currency";
    if (type === "enum")
      column["options"] = ["A", "B", "C"].slice(0, 1 + Math.floor(r() * 3));
    if (numeric) {
      if (r() < 0.4) column["decimals"] = Math.floor(r() * 5);
      if (r() < 0.4) {
        column["min"] = r() < 0.5 ? 0 : "0.50";
        column["max"] = r() < 0.5 ? 1000 : "999.99";
      }
    }
    if (numeric && plainNumeric.length >= 2 && r() < 0.4) {
      const a = pick(plainNumeric);
      const b = pick(plainNumeric);
      column["compute"] = r() < 0.3 ? `  ${a} * ${b} ` : `${a} * ${b}`;
      referenced.add(a);
      referenced.add(b);
    } else {
      if (r() < 0.3) column["required"] = true;
      if (numeric) plainNumeric.push(key);
    }
    if (r() < 0.3)
      column["sensitivity"] = pick([
        "public",
        "internal",
        "pii",
        "financial",
      ] as const);
    columns.push(column);
  }
  for (const column of columns) {
    if (!referenced.has(String(column["key"])) && r() < 0.2)
      column["retired"] = true;
  }
  const totals: Array<Record<string, unknown>> = [];
  for (const column of columns) {
    if (column["retired"] === true || r() < 0.5) continue;
    const numeric =
      column["type"] === "number" || column["type"] === "currency";
    const total: Record<string, unknown> = {
      column: column["key"],
      aggregate: numeric
        ? pick(["sum", "count", "min", "max"] as const)
        : "count",
    };
    if (r() < 0.3) total["label"] = `Total ${String(column["key"])}`;
    totals.push(total);
  }
  const config: Record<string, unknown> = { columns };
  if (totals.length > 0 || r() < 0.5) config["totals"] = totals;
  if (r() < 0.5) config["maxRows"] = 1 + Math.floor(r() * 200);
  return config;
}

describe("round trip over random definitions (A1)", () => {
  it("returns an equal definition that still validates, for 1,500 seeded definitions", () => {
    let valid = 0;
    for (let seed = 1; seed <= 1500; seed++) {
      const config = randomConfig(seed);
      const result = validateConfig(config);
      if (!result.ok) {
        throw new Error(
          `generator made an invalid definition at seed ${seed}: ${result.errors.map((e) => e.message).join("; ")}`,
        );
      }
      valid++;
      const back = configFromDraft(draftFromConfig(config));
      expect(back, `seed ${seed}`).toEqual(config);
      expect(validateConfig(back).ok, `seed ${seed}`).toBe(true);
      expect(
        hasErrors(validateDraft(draftFromConfig(config))),
        `seed ${seed}`,
      ).toBe(false);
    }
    expect(valid).toBe(1500);
  });

  it("treats a flag stored as false like an absent one, and says so", () => {
    const stored = {
      columns: [
        { key: "a", label: "A", type: "text", required: false, retired: false },
      ],
      totals: [],
    };
    expect(configFromDraft(draftFromConfig(stored))).toEqual({
      columns: [{ key: "a", label: "A", type: "text" }],
      totals: [],
    });
  });
});

// What the column editing must never change: the saved columns and their totals, whatever is done to
// the columns around them (PrabhuVijit's B-1 and B-2 on #1436).
const BASE = {
  columns: [
    { key: "qty", label: "Qty", type: "number", sensitivity: "financial" },
    { key: "price", label: "Price", type: "currency" },
    {
      key: "amount",
      label: "Amount",
      type: "currency",
      compute: "round(qty * price, 2)",
    },
  ],
  totals: [{ column: "qty", aggregate: "sum" }],
};

function savedPart(d: Draft): Record<string, unknown> {
  const config = configFromDraft(d);
  const columns = (config["columns"] as unknown[]).slice(0, 3);
  return { columns, totals: config["totals"] };
}

function withNewColumn(): { d: Draft; uid: string } {
  const d = addColumn(draftFromConfig(BASE));
  const added = d.columns[d.columns.length - 1];
  if (added === undefined) throw new Error("no column");
  return { d: setType(d, added.uid, "number"), uid: added.uid };
}

/** Types a key one character at a time, as an input does, and checks the saved columns after each. */
function typeKey(d: Draft, uidOf: string, text: string): Draft {
  let now = d;
  for (let i = 0; i <= text.length; i++) {
    now = setKey(now, uidOf, text.slice(0, i));
    expect(savedPart(now), `after typing "${text.slice(0, i)}"`).toEqual(BASE);
  }
  return now;
}

describe("editing one column's key never changes another column's formula or total (B-1)", () => {
  it("typing a key through another column's key", () => {
    const { d, uid } = withNewColumn();
    const typed = typeKey(d, uid, "qty_free");
    expect(typed.columns[3]?.key).toBe("qty_free");
  });

  it("typing a key through the name of a function, and through every saved key", () => {
    const { d, uid } = withNewColumn();
    typeKey(d, uid, "rounded");
    typeKey(d, uid, "amount_due");
    typeKey(d, uid, "price_list");
  });

  it("clearing the key and typing another, in upper case and in digits, and over the limit", () => {
    const { d, uid } = withNewColumn();
    typeKey(d, uid, "Gratis");
    typeKey(d, uid, "gratis");
    typeKey(d, uid, "123");
    typeKey(d, uid, "q".repeat(70));
    const typed = typeKey(setKey(d, uid, ""), uid, "free");
    expect(typed.columns[3]?.key).toBe("free");
  });

  it("entering a duplicate key and then correcting it", () => {
    const { d: unlabelled, uid } = withNewColumn();
    const d = setLabel(unlabelled, uid, "Free");
    let now = setKey(d, uid, "qty");
    expect(
      validateDraft(now)
        .columns.flat()
        .map((e) => e.code),
    ).toContain("DUPLICATE_KEY");
    expect(savedPart(now)).toEqual(BASE);
    now = setKey(now, uid, "qty_free");
    expect(savedPart(now)).toEqual(BASE);
    expect(hasErrors(validateDraft(now))).toBe(false);
  });

  it("a new label that derives a key never changes a saved column either", () => {
    const { d, uid } = withNewColumn();
    for (const label of ["Qty", "Round", "Price", "Amount", "Qty free", ""]) {
      expect(savedPart(setLabel(d, uid, label)), label).toEqual(BASE);
    }
  });

  it("a new column's own formula keeps naming the same columns whatever its key does", () => {
    const { d, uid } = withNewColumn();
    let now = setCompute(d, uid, "qty * price");
    now = typeKey(now, uid, "qty_free");
    expect(configFromDraft(now)["columns"]).toContainEqual(
      expect.objectContaining({ key: "qty_free", compute: "qty * price" }),
    );
  });

  it("holds for 300 seeded sequences of 25 random edits", () => {
    const fragments = [
      "qty",
      "price",
      "amount",
      "round",
      "id",
      "Q",
      "q",
      "_",
      "1",
      "x",
      "free",
      "Gratis",
      "",
      "a".repeat(65),
    ];
    const labels = ["Qty", "Price", "Round", "Extra", "", "मात्रा", "Id"];
    for (let seed = 1; seed <= 300; seed++) {
      const r = rng(seed);
      const pick = <T>(list: readonly T[]): T =>
        list[Math.floor(r() * list.length)] as T;
      let d = draftFromConfig(BASE);
      for (let step = 0; step < 25; step++) {
        const added = d.columns.filter((c) => !c.saved);
        const target = added.length > 0 ? pick(added).uid : "";
        const op = Math.floor(r() * 6);
        if (op === 0) d = addColumn(d);
        else if (op === 1)
          d = setKey(d, target, pick(fragments) + pick(fragments));
        else if (op === 2) d = setLabel(d, target, pick(labels));
        else if (op === 3) d = setType(d, target, pick(["number", "text"]));
        else if (op === 4)
          d = setCompute(
            d,
            target,
            pick(["qty * price", "round(x, 2)", "amount + qty_free", ""]),
          );
        else d = removeColumn(d, target);
        expect(savedPart(d), `seed ${seed} step ${step} op ${op}`).toEqual(
          BASE,
        );
      }
    }
  });
});

describe("removing a column takes only its own totals (B-2)", () => {
  it("removing a new duplicate of qty leaves the saved qty total and its label", () => {
    const stored = {
      ...BASE,
      totals: [{ column: "qty", aggregate: "sum", label: "Units" }],
    };
    let d = addColumn(draftFromConfig(stored));
    const uid = d.columns[d.columns.length - 1]?.uid ?? "";
    d = setKey(d, uid, "qty");
    d = removeColumn(d, uid);
    expect(configFromDraft(d)["totals"]).toEqual(stored.totals);
    expect(hasErrors(validateDraft(d))).toBe(false);
  });

  it("retiring and restoring a saved column does not touch a total over a column with the same key text", () => {
    let d = addColumn(draftFromConfig(BASE));
    const uid = d.columns[d.columns.length - 1]?.uid ?? "";
    d = setKey(d, uid, "qty");
    d = setRetired(d, d.columns[1]?.uid ?? "", true);
    expect(totalKeys(d)).toEqual(["qty"]);
  });

  it("a formula that named a removed column keeps its key, so the validator names it", () => {
    let d = labelled(emptyDraft(), "Qty", "Total");
    const [qty, total] = d.columns.map((c) => c.uid);
    d = setType(setType(d, qty ?? "", "number"), total ?? "", "number");
    d = setCompute(d, total ?? "", "qty * 2");
    d = removeColumn(d, qty ?? "");
    expect(computeText(d, total ?? "")).toBe("qty * 2");
    expect(validateDraft(d).columns[0]?.map((e) => e.code)).toEqual([
      "UNKNOWN_REFERENCE",
    ]);
  });

  it("never lets such a formula quietly point at another column that now has the key", () => {
    let d = labelled(emptyDraft(), "Qty", "Total", "Other");
    const [qty, total, other] = d.columns.map((c) => c.uid);
    d = setType(setType(d, qty ?? "", "number"), total ?? "", "number");
    d = setType(d, other ?? "", "number");
    d = setCompute(d, total ?? "", "qty * 2");
    d = setKey(d, other ?? "", "qty");
    d = removeColumn(d, qty ?? "");
    expect(computeText(d, total ?? "")).toBe("qty? * 2");
    expect(hasErrors(validateDraft(d))).toBe(true);
  });
});

describe("reading a typed formula into columns", () => {
  it("shows the formula with the keys the columns have now", () => {
    let d = labelled(emptyDraft(), "Qty", "Total");
    const [qty, total] = d.columns.map((c) => c.uid);
    d = setCompute(d, total ?? "", "qty * 2 + round(qty, 1)");
    expect(computeText(d, total ?? "")).toBe("qty * 2 + round(qty, 1)");
    d = setKey(d, qty ?? "", "units");
    expect(computeText(d, total ?? "")).toBe("units * 2 + round(units, 1)");
  });

  it("matches whole words only, in any case", () => {
    let d = labelled(emptyDraft(), "Ty", "Total");
    const total = d.columns[1]?.uid ?? "";
    d = setCompute(d, total, "Qty + ty2 + ty_ + ty");
    expect(
      d.columns[1]?.compute.split(ref(d.columns[0]?.uid ?? "")).length,
    ).toBe(2);
    expect(computeText(d, total)).toBe("Qty + ty2 + ty_ + ty");
  });

  it("never reads a function name as a column, even for a column keyed like it", () => {
    let d = labelled(emptyDraft(), "Qty", "Total");
    const [qty, total] = d.columns.map((c) => c.uid);
    d = setKey(d, qty ?? "", "round");
    d = setCompute(d, total ?? "", "round(round, 1)");
    expect(d.columns[1]?.compute).toBe("round(round, 1)");
    d = setKey(d, qty ?? "", "units");
    expect(computeText(d, total ?? "")).toBe("round(round, 1)");
  });

  it("leaves a key two columns share as text, for the validator to name", () => {
    let d = labelled(emptyDraft(), "A", "B", "Total");
    const [a, b, total] = d.columns.map((c) => c.uid);
    d = setKey(d, b ?? "", "a");
    d = setCompute(d, total ?? "", "a * 2");
    expect(d.columns[2]?.compute).toBe("a * 2");
    d = setKey(d, a ?? "", "first");
    expect(computeText(d, total ?? "")).toBe("a * 2");
  });

  it("drops the private marks if they are typed or pasted", () => {
    let d = labelled(emptyDraft(), "Qty", "Total");
    const total = d.columns[1]?.uid ?? "";
    const first = d.columns[0]?.uid ?? "";
    d = setCompute(d, total, `${ref(first)} + ${ref("col-999")}qty`);
    expect(d.columns[1]?.compute).not.toMatch(/[\uE000\uE001]/);
    expect(computeText(d, total)).toBe(`${first} + col-999qty`);
    expect(refTarget(ref("col-3"))).toBe("col-3");
    expect(refTarget("col-3")).toBeUndefined();
  });
});

describe("errors for a key cut at 64 characters (G-1)", () => {
  const long = "a".repeat(65);

  it("goes on its column, not the table", () => {
    let d = labelled(emptyDraft(), "A");
    d = setKey(d, d.columns[0]?.uid ?? "", long);
    const errors = validateDraft(d);
    expect(errors.columns[0]?.map((e) => e.code)).toContain("BAD_KEY");
    expect(errors.table).toEqual([]);
  });

  it("holds for a server error named with the key or with its cut form", () => {
    let d = labelled(emptyDraft(), "A");
    d = setKey(d, d.columns[0]?.uid ?? "", long);
    for (const named of [long, shown(long)]) {
      const { errors } = placeServerErrors(d, [
        { field: `config.columns.${named}`, code: "BAD_KEY", message: "m" },
      ]);
      expect(errors.columns[0]).toEqual([{ code: "BAD_KEY", message: "m" }]);
      expect(errors.table).toEqual([]);
    }
  });
});

describe("an unedited save changes nothing (G-2)", () => {
  it("keeps a definition with no totals property as it is", () => {
    const stored = {
      columns: [{ key: "a", label: "A", type: "number" }],
    };
    expect(configFromDraft(draftFromConfig(stored))).toEqual(stored);
  });

  it("keeps a formula with spaces around it, and trims one that is edited", () => {
    const stored = {
      columns: [
        { key: "a", label: "A", type: "number" },
        { key: "b", label: "B", type: "number", compute: "  a * 2 " },
      ],
    };
    let d = draftFromConfig(stored);
    expect(configFromDraft(d)).toEqual(stored);
    d = setCompute(d, d.columns[1]?.uid ?? "", "a * 2  ");
    expect(configFromDraft(d)).toEqual(stored);
    d = setCompute(d, d.columns[1]?.uid ?? "", "a * 3 ");
    expect(
      (configFromDraft(d)["columns"] as Array<Record<string, unknown>>)[1]?.[
        "compute"
      ],
    ).toBe("a * 3");
  });

  it("writes an empty totals list once a stored one has been emptied", () => {
    let d = draftFromConfig(BASE);
    d = removeTotal(d, 0);
    expect(configFromDraft(d)["totals"]).toEqual([]);
  });
});

describe("what is wrong with a stored definition is shown, not repaired in silence (G-3)", () => {
  it("names an unknown sensitivity on its column", () => {
    const stored = {
      columns: [
        { key: "a", label: "A", type: "text", sensitivity: "secret" },
        { key: "b", label: "B", type: "text" },
      ],
    };
    const d = draftFromConfig(stored);
    expect(d.columns[0]?.sensitivity).toBeUndefined();
    const errors = storedConfigErrors(stored, d);
    expect(errors.columns[0]?.map((e) => e.code)).toEqual(["BAD_SENSITIVITY"]);
    expect(errors.columns[1]).toEqual([]);
  });

  it("names an unknown type, an unknown property and a bad stored key", () => {
    const stored = {
      columns: [
        { key: "a", label: "A", type: "money" },
        { key: "b", label: "B", type: "text", colour: "red" },
        { key: "Bad Key", label: "C", type: "text" },
      ],
    };
    const d = draftFromConfig(stored);
    const errors = storedConfigErrors(stored, d);
    expect(errors.columns[0]?.map((e) => e.code)).toEqual(["BAD_TYPE"]);
    expect(errors.columns[1]?.map((e) => e.code)).toEqual(["UNKNOWN_PROPERTY"]);
    expect(errors.columns[2]?.map((e) => e.code)).toEqual(["BAD_KEY"]);
  });

  it("has nothing to say about a valid definition, or about something that is not a definition", () => {
    expect(hasErrors(storedConfigErrors(BASE, draftFromConfig(BASE)))).toBe(
      false,
    );
    expect(hasErrors(storedConfigErrors(null, draftFromConfig(null)))).toBe(
      true,
    );
  });
});

describe("errors on the column they name (A4)", () => {
  it("has no errors for a valid draft", () => {
    expect(hasErrors(validateDraft(draftFromConfig(STORED)))).toBe(false);
  });

  it("puts a compute error on its column and a total error on the table", () => {
    let d = draftFromConfig(STORED);
    d = setCompute(d, d.columns[3]?.uid ?? "", "qty * nope");
    d = {
      ...d,
      totals: [...d.totals, { column: "ghost", aggregate: "sum", label: "" }],
    };
    const errors = validateDraft(d);
    expect(errors.columns[3]?.map((e) => e.code)).toEqual([
      "UNKNOWN_REFERENCE",
    ]);
    expect(errors.table.map((e) => e.code)).toEqual(["BAD_TOTAL"]);
    expect(errors.columns.flat()).toHaveLength(1);
  });

  it("puts a bad key on its column, and a duplicate key on both columns", () => {
    let d = labelled(emptyDraft(), "A", "B", "C");
    d = setKey(d, d.columns[1]?.uid ?? "", "Bad Key");
    d = setKey(d, d.columns[2]?.uid ?? "", "a");
    const errors = validateDraft(d);
    expect(errors.columns[1]?.map((e) => e.code)).toEqual(["BAD_KEY"]);
    expect(errors.columns[0]?.map((e) => e.code)).toEqual(["DUPLICATE_KEY"]);
    expect(errors.columns[2]?.map((e) => e.code)).toEqual(["DUPLICATE_KEY"]);
  });

  it("puts the column-limit error on the table", () => {
    let d = emptyDraft();
    const base = d.columns[0];
    if (base === undefined) throw new Error("no column");
    d = {
      ...d,
      columns: Array.from({ length: 13 }, (_, i) => ({
        ...base,
        uid: `u${i}`,
        key: `k${i}`,
        label: "x",
      })),
    };
    expect(validateDraft(d).table.map((e) => e.code)).toEqual([
      "TOO_MANY_COLUMNS",
    ]);
  });

  it("names a missing label, an empty enum, a range and a cycle on their columns", () => {
    let d = labelled(emptyDraft(), "A", "B", "C");
    const [a, b, c] = d.columns.map((x) => x.uid);
    d = setColumn(setType(d, a ?? "", "enum"), a ?? "", { options: [] });
    d = setLabel(d, b ?? "", "");
    d = setType(d, b ?? "", "number");
    d = setColumn(d, b ?? "", { min: "9", max: "1" });
    d = setType(d, c ?? "", "number");
    d = setCompute(d, c ?? "", "c * 2");
    const errors = validateDraft(d);
    expect(errors.columns[0]?.map((e) => e.code)).toContain("BAD_OPTIONS");
    expect(errors.columns[1]?.map((e) => e.code)).toEqual(
      expect.arrayContaining(["BAD_LABEL", "BAD_RANGE"]),
    );
    expect(errors.columns[2]?.map((e) => e.code)).toContain("COMPUTE_CYCLE");
  });

  it("names a retired reference", () => {
    let d = draftFromConfig(STORED);
    d = setRetired(d, d.columns[1]?.uid ?? "", true);
    const errors = validateDraft(d);
    expect(errors.columns[3]?.map((e) => e.code)).toContain(
      "RETIRED_REFERENCE",
    );
  });
});

describe("what the server refused (A4)", () => {
  const d = draftFromConfig(STORED);

  it("places config.columns.<key> on that column, config on the table, and the rest apart", () => {
    const { errors, other } = placeServerErrors(d, [
      {
        field: "config.columns.qty",
        code: "COLUMN_TYPE_CHANGED",
        message: "type",
      },
      { field: "config.columns.unit_price", message: "no code" },
      { field: "config", code: "BAD_COLUMNS", message: "table" },
      { field: "name", code: "RESERVED_FIELD", message: "name" },
    ]);
    expect(errors.columns[1]).toEqual([
      { code: "COLUMN_TYPE_CHANGED", message: "type" },
    ]);
    expect(errors.columns[2]).toEqual([{ code: "", message: "no code" }]);
    expect(errors.table).toEqual([{ code: "BAD_COLUMNS", message: "table" }]);
    expect(other).toEqual([{ code: "RESERVED_FIELD", message: "name" }]);
  });

  it("puts an error that names no column of the draft on the table", () => {
    const { errors } = placeServerErrors(d, [
      {
        field: "config.columns.gone",
        code: "COLUMN_HAS_DATA",
        message: "retire it",
      },
    ]);
    expect(errors.table).toEqual([
      { code: "COLUMN_HAS_DATA", message: "retire it" },
    ]);
    expect(errors.columns.flat()).toEqual([]);
  });
});
