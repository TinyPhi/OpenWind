import { describe, it, expect } from "vitest";
import { columnSensitivityChanges } from "./audit-definition-edits.js";

const col = (key: string, sensitivity?: unknown) => ({
  key,
  label: key,
  type: "text",
  ...(sensitivity === undefined ? {} : { sensitivity }),
});

describe("columnSensitivityChanges (#1259 R5)", () => {
  it("lists a column whose level was raised, with the old level null for 'same as the table'", () => {
    expect(
      columnSensitivityChanges(
        { columns: [col("a"), col("b")] },
        { columns: [col("a", "financial"), col("b")] },
      ),
    ).toEqual([{ column: "a", old: null, new: "financial" }]);
  });

  it("lists a lowered level and a cleared one", () => {
    expect(
      columnSensitivityChanges(
        { columns: [col("a", "pii"), col("b", "financial")] },
        { columns: [col("a", "public"), col("b")] },
      ),
    ).toEqual([
      { column: "a", old: "pii", new: "public" },
      { column: "b", old: "financial", new: null },
    ]);
  });

  it("lists nothing when no column level changed", () => {
    const same = { columns: [col("a", "pii"), col("b")] };
    expect(columnSensitivityChanges(same, structuredClone(same))).toEqual([]);
    expect(
      columnSensitivityChanges(
        { columns: [col("a", "pii")] },
        { columns: [{ ...col("a", "pii"), label: "Renamed" }] },
      ),
    ).toEqual([]);
  });

  it("does not count a new or a removed column as a change of level", () => {
    expect(
      columnSensitivityChanges(
        { columns: [col("a"), col("gone", "pii")] },
        { columns: [col("a"), col("new", "financial")] },
      ),
    ).toEqual([]);
  });

  it("follows the order of the new definition", () => {
    expect(
      columnSensitivityChanges(
        { columns: [col("a"), col("b")] },
        { columns: [col("b", "pii"), col("a", "pii")] },
      ).map((c) => c.column),
    ).toEqual(["b", "a"]);
  });

  it("never throws and returns nothing for a config that is not a definition", () => {
    for (const odd of [
      null,
      undefined,
      "x",
      42,
      [],
      {},
      { columns: "nope" },
      { columns: [null, 1, "a", [], { sensitivity: "pii" }] },
    ]) {
      expect(columnSensitivityChanges(odd, odd)).toEqual([]);
      expect(columnSensitivityChanges(odd, { columns: [col("a")] })).toEqual(
        [],
      );
      expect(columnSensitivityChanges({ columns: [col("a")] }, odd)).toEqual(
        [],
      );
    }
  });

  it("reads a level that is not a string as no level", () => {
    expect(
      columnSensitivityChanges(
        { columns: [col("a", 5)] },
        { columns: [col("a", "pii")] },
      ),
    ).toEqual([{ column: "a", old: null, new: "pii" }]);
  });
});
