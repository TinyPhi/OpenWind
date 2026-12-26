/**
 * Values a JS number cannot hold (#1338): the wire shape stays numbers and nothing more, and a change
 * that both sides round to the same number is still found.
 */
import { describe, expect, it } from "vitest";
import type { LineItemsConfig } from "@platform/line-items";
import {
  lineItemsChange,
  prepareLineItemsWrite,
  readLineItems,
  summarizeLineItems,
} from "./line-items-field.js";

const config: LineItemsConfig = {
  columns: [
    { key: "price", label: "Price", type: "currency", max: "10" },
    { key: "double", label: "Double", type: "currency", compute: "price * 2" },
  ],
  totals: [{ column: "double", aggregate: "sum" }],
};
const before = [{ id: "r1", price: "1234567890123456.78" }];
const after = [{ id: "r1", price: "1234567890123456.79" }];

describe("line-items values past 15 digits (#1338)", () => {
  it("returns the documented read and list shapes, with numbers and no extra key", () => {
    const double = Number("2469135780246913.56");
    expect(readLineItems(config, before, 1)).toEqual({
      rev: 1,
      rows: [{ ...before[0], double }],
      rowCount: 1,
      totals: { double },
    });
    expect(summarizeLineItems(config, before, 1)).toEqual({
      rev: 1,
      rowCount: 1,
      totals: { double },
    });
  });

  it("lists a cell whose old and new text are the same JS number", () => {
    expect(Number(before[0]?.price)).toBe(Number(after[0]?.price));
    expect(lineItemsChange(config, before, after).diff).toEqual({
      added: [],
      removed: [],
      changed: [
        {
          id: "r1",
          price: { old: "1234567890123456.78", new: "1234567890123456.79" },
        },
      ],
    });
  });

  it("checks a row again when only its last digit changed", () => {
    // Both are over the column's max: only the row that is exactly as stored is let through.
    expect(prepareLineItemsWrite("t", config, before, before)).toEqual(before);
    expect(() => prepareLineItemsWrite("t", config, before, after)).toThrow();
  });
});
