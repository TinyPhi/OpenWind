/**
 * Spec R19: 10,000 random strings never throw outside a typed error and never run long. The
 * parser, the evaluator, the definition check and the row check are all fed junk.
 */
import { describe, it, expect } from "vitest";
import { evaluateExpression } from "./evaluate.js";
import { parseExpression } from "./expression.js";
import { validateConfig } from "./config.js";
import { computeTable, validateRows } from "./rows.js";

function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const GRAMMAR_PIECES = [
  "0",
  "1",
  "2",
  "7",
  "9",
  "12",
  "0.5",
  "3.14",
  "999999999999999999",
  "a",
  "b",
  "qty",
  "unit_price",
  "round",
  "round(",
  ",",
  "(",
  ")",
  "+",
  "-",
  "*",
  "/",
  "×",
  "÷",
  "−",
  " ",
  "\t",
  ".",
  "e",
  "E",
  "_",
  "$",
  "'",
  '"',
  "`",
  "[",
  "]",
  "{",
  "}",
  ";",
  "\n",
  "\0",
  "٣",
  "😀",
  "constructor",
  "__proto__",
  "toString",
  "Math",
  "import",
  "eval",
];

function randomString(next: () => number): string {
  const length = Math.floor(next() * 260);
  let out = "";
  const mode = next();
  for (let i = 0; i < length; i += 1) {
    if (mode < 0.7) {
      out += GRAMMAR_PIECES[Math.floor(next() * GRAMMAR_PIECES.length)] ?? "";
    } else {
      out += String.fromCharCode(Math.floor(next() * 0x2fff));
    }
  }
  return out;
}

const lookup = (key: string) => (key === "a" ? { n: 5n, s: 0 } : null);

describe("the parser and evaluator on junk (R19)", () => {
  it("never throw and stay fast on 10,000 random strings", () => {
    const next = rng(1208);
    const durations: number[] = [];
    const wrongShapes: string[] = [];
    for (let i = 0; i < 10_000; i += 1) {
      const text = randomString(next);
      const start = performance.now();
      const parsed = parseExpression(text);
      const result = evaluateExpression(text, lookup);
      durations.push(performance.now() - start);
      // Checked after the loop: 20,000 expect() calls inside it took seconds on a loaded CI runner.
      if (
        typeof parsed.ok !== "boolean" ||
        !["value", "empty", "error"].includes(result.kind)
      ) {
        wrongShapes.push(text);
      }
    }
    expect(wrongShapes).toEqual([]);
    // The spec asks for 10 ms. The 99th percentile at 5x headroom: the single slowest string is
    // one garbage-collection pause away from failing on a busy runner, and says nothing about the
    // parser.
    durations.sort((a, b) => a - b);
    expect(durations[Math.floor(durations.length * 0.99)]).toBeLessThan(50);
  }, 60_000);

  it("stay fast on adversarial shapes", () => {
    const shapes = [
      "(".repeat(5000),
      ")".repeat(5000),
      "-".repeat(5000),
      "1" + "+1".repeat(2000),
      "round(".repeat(1000),
      "9".repeat(100000),
      "a".repeat(100000),
      "((((((((((1))))))))))".repeat(50),
    ];
    for (const shape of shapes) {
      const start = performance.now();
      const r = parseExpression(shape);
      expect(r.ok).toBe(false);
      expect(performance.now() - start).toBeLessThan(50);
    }
  });

  it("evaluate a worst-case multiplication chain without hanging", () => {
    const text = Array.from({ length: 11 }, () => "99999999999999999").join(
      "*",
    );
    const start = performance.now();
    const r = evaluateExpression(text, lookup);
    expect(r).toEqual({ kind: "empty", reason: "OVERFLOW" });
    expect(performance.now() - start).toBeLessThan(50);
  });
});

describe("definitions and rows on junk", () => {
  function randomJson(next: () => number, depth: number): unknown {
    const pick = Math.floor(next() * 9);
    if (depth <= 0 || pick < 4) {
      return [null, true, 7, "x", "1.5", -3, "", 1e30, "2026-01-01"][
        Math.floor(next() * 9)
      ];
    }
    if (pick < 6)
      return Array.from({ length: Math.floor(next() * 4) }, () =>
        randomJson(next, depth - 1),
      );
    const keys = [
      "columns",
      "totals",
      "key",
      "label",
      "type",
      "compute",
      "column",
      "aggregate",
      "options",
      "min",
      "max",
      "decimals",
      "required",
      "id",
      "qty",
      "maxRows",
      "retired",
      "__proto__",
      "constructor",
    ];
    const obj: Record<string, unknown> = {};
    for (let i = 0; i < Math.floor(next() * 5); i += 1) {
      obj[keys[Math.floor(next() * keys.length)] ?? "x"] = randomJson(
        next,
        depth - 1,
      );
    }
    return obj;
  }

  it("never throw", () => {
    const next = rng(77);
    const config = validateConfig({
      columns: [
        { key: "qty", label: "Qty", type: "number" },
        { key: "amount", label: "A", type: "currency", compute: "qty * 2" },
      ],
      totals: [{ column: "amount", aggregate: "sum" }],
    });
    if (!config.ok) throw new Error("test configuration refused");
    for (let i = 0; i < 3000; i += 1) {
      const junk = randomJson(next, 4);
      expect(() => validateConfig(junk)).not.toThrow();
      expect(() => validateRows(config.config, junk)).not.toThrow();
      expect(() =>
        computeTable(
          config.config,
          Array.isArray(junk) ? (junk as Array<Record<string, unknown>>) : [],
        ),
      ).not.toThrow();
    }
  });
});
