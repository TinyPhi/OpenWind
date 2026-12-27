import { describe, expect, it } from "vitest";
import type { ColumnDef } from "@platform/line-items";
import { formatCellValue, sameAmount } from "./line-items-format.js";

const price: ColumnDef = {
  key: "price",
  label: "Price",
  type: "currency",
  decimals: 2,
};
const show = (value: unknown, column = price): string =>
  formatCellValue(column, value, "en");

describe("formatCellValue (#1338)", () => {
  // A cell may hold up to 18 digits as text; a JS number is exact only to about 15.
  it.each([
    ["99999999999999.99", "99,999,999,999,999.99"],
    ["1234567890123456.78", "1,234,567,890,123,456.78"],
    ["-1234567890123456.78", "-1,234,567,890,123,456.78"],
    ["123456789012345678", "123,456,789,012,345,678.00"],
  ])("shows every digit of %s", (stored, shown) => {
    expect(show(stored)).toBe(shown);
  });

  it("shows text and a number the same way, with the column's decimals", () => {
    expect(show("1234.5")).toBe("1,234.50");
    expect(show(1234.5)).toBe("1,234.50");
    expect(show("0")).toBe("0.00");
  });

  it("uses the viewer's locale for a long value too", () => {
    expect(formatCellValue(price, "1234567890123456.78", "de")).toBe(
      "1.234.567.890.123.456,78",
    );
  });

  it("rounds the stored text itself, not a JS number near it", () => {
    expect(show("1.005")).toBe("1.01");
    expect(show("12345678901234.565")).toBe("12,345,678,901,234.57");
  });

  it.each([null, undefined, "", "  ", "abc", NaN])(
    "shows a dash for %j",
    (value) => {
      expect(show(value)).toBe("—");
    },
  );
});

describe("sameAmount (#1338)", () => {
  it.each<[number | string, number | string, boolean]>([
    ["1234567890123456.78", "1234567890123456.79", false],
    ["99999999999999999999.98", "99999999999999999999.99", false],
    ["-5.50", "-5.5", true],
    [9600, "9600.00", true],
    ["-0.00", 0, true],
    [1e21, 1e21, true],
    // A currency field stores a number, which cannot hold these digits: not a difference.
    ["99999999999999.99", Number("99999999999999.99"), true],
    [Number("99999999999999.99"), "99999999999999.99", true],
    ["99999999999999.99", 99999999999998, false],
  ])("%s and %s: %s", (a, b, same) => {
    expect(sameAmount(a, b)).toBe(same);
  });
});
