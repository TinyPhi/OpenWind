import { describe, it, expect } from "vitest";
import {
  MAX_EXPRESSION_LENGTH,
  MAX_NESTING_DEPTH,
  parseExpression,
} from "./expression.js";

function refs(src: string): string[] {
  const r = parseExpression(src);
  if (!r.ok) throw new Error(`expected ${src} to parse, got ${r.code}`);
  return r.refs;
}

describe("parseExpression", () => {
  it("lists the keys an expression uses, once each, sorted", () => {
    expect(refs("qty * unit_price + qty - tax")).toEqual([
      "qty",
      "tax",
      "unit_price",
    ]);
    expect(refs("1 + 2")).toEqual([]);
  });

  it("builds the tree with the usual precedence", () => {
    const r = parseExpression("1 + 2 * 3");
    expect(r.ok && r.ast.t === "bin" && r.ast.op).toBe("+");
    const g = parseExpression("(1 + 2) * 3");
    expect(g.ok && g.ast.t === "bin" && g.ast.op).toBe("*");
  });

  it("reports where a syntax error is", () => {
    expect(parseExpression("1 + * 2")).toEqual({
      ok: false,
      code: "UNEXPECTED_TOKEN",
      position: 4,
    });
    expect(parseExpression("1 + 2 $")).toEqual({
      ok: false,
      code: "BAD_CHARACTER",
      position: 6,
    });
    expect(parseExpression("1 +")).toEqual({
      ok: false,
      code: "UNEXPECTED_END",
      position: 3,
    });
  });

  it("allows exactly 200 characters and 8 levels of nesting", () => {
    expect(MAX_EXPRESSION_LENGTH).toBe(200);
    expect(MAX_NESTING_DEPTH).toBe(8);
    expect(parseExpression(`${"(".repeat(8)}1${")".repeat(8)}`).ok).toBe(true);
    const nine = parseExpression(`${"(".repeat(9)}1${")".repeat(9)}`);
    expect(nine.ok).toBe(false);
    expect(parseExpression("1".repeat(201))).toMatchObject({
      ok: false,
      code: "TOO_LONG",
    });
  });

  it("parses a flat chain of operands however long, since nesting means parentheses", () => {
    const chain = Array.from({ length: 60 }, () => "a").join("+");
    expect(parseExpression(chain).ok).toBe(true);
  });

  it("refuses non-strings", () => {
    for (const v of [undefined, null, 5, {}, []]) {
      expect(parseExpression(v)).toMatchObject({ ok: false, code: "EMPTY" });
    }
  });

  it("has no identifiers beyond keys, and no property or call syntax", () => {
    for (const src of [
      "a.b",
      "a['b']",
      "a(1)",
      "constructor",
      "this.x",
      "a ? b : c",
      "a, b",
      "`x`",
    ]) {
      const r = parseExpression(src);
      // either rejected, or a bare key such as `constructor`, which is just a column name
      if (r.ok) expect(r.ast.t).toBe("ref");
    }
  });
});
