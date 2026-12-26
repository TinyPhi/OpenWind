import { describe, it, expect } from "vitest";
import {
  add,
  compare,
  digitCount,
  div,
  formatDecimal,
  fractionDigits,
  fromInteger,
  mul,
  neg,
  parseDecimal,
  roundTo,
  sub,
  toNumber,
  type Decimal,
} from "./decimal.js";

const d = (text: string): Decimal => {
  const parsed = parseDecimal(text);
  if (parsed === null) throw new Error(`bad test value ${text}`);
  return parsed;
};

describe("parseDecimal", () => {
  it("reads plain decimal strings and numbers", () => {
    expect(formatDecimal(d("12.50"), 2)).toBe("12.50");
    expect(formatDecimal(d("-0.007"))).toBe("-0.007");
    expect(formatDecimal(d(" 42 "))).toBe("42");
    expect(formatDecimal(parseDecimal(1.25) as Decimal)).toBe("1.25");
    expect(formatDecimal(parseDecimal(0.1) as Decimal)).toBe("0.1");
  });

  it.each([
    "",
    "abc",
    "1e5",
    "1,000",
    "1.",
    ".5",
    "+5",
    "--5",
    "0x10",
    "1_000",
    "1234567890123456789",
    "NaN",
    "Infinity",
  ])("refuses %j", (text) => {
    expect(parseDecimal(text)).toBeNull();
  });

  it("refuses values that are not text or finite numbers", () => {
    for (const v of [
      null,
      undefined,
      NaN,
      Infinity,
      1e21,
      1e-7,
      {},
      [],
      true,
    ]) {
      expect(parseDecimal(v)).toBeNull();
    }
  });

  it("accepts 18 digits and no more", () => {
    expect(parseDecimal("123456789012345678")).not.toBeNull();
    expect(parseDecimal("1234.56789012345678")).not.toBeNull();
    expect(parseDecimal("1234.567890123456789")).toBeNull();
  });
});

describe("arithmetic is exact", () => {
  it("0.1 + 0.2 is 0.3", () => {
    expect(formatDecimal(add(d("0.1"), d("0.2")))).toBe("0.3");
  });
  it("subtracts, multiplies and negates", () => {
    expect(formatDecimal(sub(d("1"), d("1.5")))).toBe("-0.5");
    expect(formatDecimal(mul(d("1.5"), d("-2.5")))).toBe("-3.75");
    expect(formatDecimal(neg(d("3")))).toBe("-3");
  });
  it("divides to 12 digits, half away from zero, and refuses zero", () => {
    expect(formatDecimal(div(d("1"), d("3")) as Decimal)).toBe(
      "0.333333333333",
    );
    expect(formatDecimal(div(d("2"), d("3")) as Decimal)).toBe(
      "0.666666666667",
    );
    expect(formatDecimal(div(d("-2"), d("3")) as Decimal)).toBe(
      "-0.666666666667",
    );
    expect(div(d("1"), d("0.000"))).toBeNull();
  });
});

describe("roundTo", () => {
  it.each([
    ["2.5", 0, "3"],
    ["-2.5", 0, "-3"],
    ["2.4999", 0, "2"],
    ["1.005", 2, "1.01"],
    ["-1.005", 2, "-1.01"],
    ["0.995", 2, "1"],
    ["999.995", 2, "1000"],
  ])("rounds %s to %i places as %s", (text, places, want) => {
    expect(formatDecimal(roundTo(d(text), places))).toBe(want);
  });
  it("never adds digits", () => {
    expect(roundTo(d("1.5"), 4).s).toBe(1);
  });
});

describe("formatting", () => {
  it("pads to the places asked for", () => {
    expect(formatDecimal(d("9600"), 2)).toBe("9600.00");
    expect(formatDecimal(d("0.5"), 3)).toBe("0.500");
    expect(formatDecimal(d("1.239"), 2)).toBe("1.24");
  });
  it("writes minus zero as zero", () => {
    expect(formatDecimal(d("-0.004"), 2)).toBe("0.00");
    expect(formatDecimal(neg(d("0")))).toBe("0");
  });
  it("counts digits and fraction digits", () => {
    expect(digitCount(d("-12.50"))).toBe(4);
    expect(fractionDigits(d("12.50"))).toBe(1);
    expect(fractionDigits(d("12"))).toBe(0);
  });
  it("turns a value into the nearest number", () => {
    expect(toNumber(d("9600.00"))).toBe(9600);
    expect(toNumber(d("0.3"))).toBe(0.3);
    expect(toNumber(fromInteger(7))).toBe(7);
  });
});

describe("compare", () => {
  it("orders values of different scales", () => {
    expect(compare(d("1.50"), d("1.5"))).toBe(0);
    expect(compare(d("1.4999"), d("1.5"))).toBe(-1);
    expect(compare(d("-1"), d("-2"))).toBe(1);
  });
});

describe("reading back a value longer than one cell may be (#1338)", () => {
  it("refuses more than 18 digits unless the caller allows more", () => {
    const text = "1234567890123456789.01";
    expect(parseDecimal(text)).toBeNull();
    const read = parseDecimal(text, 30);
    expect(read && formatDecimal(read)).toBe(text);
  });
});
