/**
 * Spec V1 for column sensitivity: for random definitions the redacted set has the properties the
 * spec states, whatever order the columns are in and however the computed columns refer to each other.
 */
import { describe, it, expect } from "vitest";
import type { ColumnDef, LineItemsConfig, Sensitivity } from "./config.js";
import { isRedacting, redactedColumnKeys } from "./sensitivity.js";

function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LEVELS: Array<Sensitivity | undefined> = [
  undefined,
  undefined,
  "public",
  "internal",
  "pii",
  "financial",
];

function randomConfig(next: () => number): LineItemsConfig {
  const count = 1 + Math.floor(next() * 12);
  const keys = Array.from({ length: count }, (_, i) => `c${i}`);
  const columns: ColumnDef[] = keys.map((key) => {
    const column: ColumnDef = { key, label: key, type: "number" };
    const level = LEVELS[Math.floor(next() * LEVELS.length)];
    if (level !== undefined) column.sensitivity = level;
    if (next() < 0.5) {
      // Any other column, itself included: cycles are allowed here, the function must still end.
      const refs = keys.filter(() => next() < 0.25);
      if (refs.length > 0) column.compute = refs.join(" + ");
    }
    if (next() < 0.1) column.retired = true;
    return column;
  });
  return { columns, totals: [] };
}

function shuffled<T>(items: readonly T[], next: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

function sorted(set: Set<string>): string[] {
  return [...set].sort();
}

describe("redactedColumnKeys over random definitions", () => {
  const next = rng(20261222);
  const cases = Array.from({ length: 3000 }, () => randomConfig(next));

  it("always includes the columns tagged pii or financial", () => {
    for (const config of cases) {
      const keys = redactedColumnKeys(config);
      for (const c of config.columns) {
        if (isRedacting(c.sensitivity)) expect(keys.has(c.key)).toBe(true);
      }
    }
  });

  it("is closed under compute references: a column using a redacted column is redacted", () => {
    for (const config of cases) {
      const keys = redactedColumnKeys(config);
      for (const c of config.columns) {
        if (c.compute === undefined) continue;
        const uses = c.compute.split(" + ");
        if (uses.some((ref) => keys.has(ref))) {
          expect(keys.has(c.key), c.compute).toBe(true);
        }
      }
    }
  });

  it("adds nothing it cannot explain: every redacted column is tagged or uses a redacted column", () => {
    for (const config of cases) {
      const keys = redactedColumnKeys(config);
      for (const key of keys) {
        const c = config.columns.find((x) => x.key === key);
        const explained =
          isRedacting(c?.sensitivity) ||
          (c?.compute ?? "").split(" + ").some((ref) => keys.has(ref));
        expect(explained, key).toBe(true);
      }
    }
  });

  it("redacts every column when the table is pii or financial", () => {
    for (const config of cases) {
      for (const level of ["pii", "financial"] as const) {
        expect(sorted(redactedColumnKeys(config, level))).toEqual(
          config.columns.map((c) => c.key).sort(),
        );
      }
    }
  });

  it("does not depend on the order of the columns", () => {
    const shuffle = rng(7);
    for (const config of cases) {
      const a = sorted(redactedColumnKeys(config));
      const b = sorted(
        redactedColumnKeys({
          ...config,
          columns: shuffled(config.columns, shuffle),
        }),
      );
      expect(b).toEqual(a);
    }
  });

  it("only grows when a column's level is raised to pii or financial", () => {
    const pick = rng(11);
    for (const config of cases) {
      const before = redactedColumnKeys(config);
      const index = Math.floor(pick() * config.columns.length);
      const raised: LineItemsConfig = {
        ...config,
        columns: config.columns.map((c, i) =>
          i === index ? { ...c, sensitivity: "pii" as const } : c,
        ),
      };
      const after = redactedColumnKeys(raised);
      for (const key of before) expect(after.has(key)).toBe(true);
    }
  });

  it("returns the same answer when asked twice", () => {
    for (const config of cases.slice(0, 500)) {
      expect(sorted(redactedColumnKeys(config))).toEqual(
        sorted(redactedColumnKeys(config)),
      );
    }
  });
});
