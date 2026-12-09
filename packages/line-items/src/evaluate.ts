/**
 * Evaluates a parsed expression with exact decimals (ADR-026 Decision 4).
 *
 * It never throws. A missing or non-numeric operand, a division by zero and a result that has grown
 * past MAX_RESULT_DIGITS each leave the result empty, so a bad row can never block a record. A
 * caller can tell "no value" from "failed" (ADR-003 EV-03): an unparseable expression is an `error`
 * with the parse code, an expression that cannot produce a number for these inputs is `empty` with
 * the reason.
 */
import {
  add,
  digitCount,
  div,
  MAX_RESULT_DIGITS,
  mul,
  neg,
  roundTo,
  sub,
  type Decimal,
} from "./decimal.js";
import {
  parseExpression,
  type ExprNode,
  type ParseErrorCode,
} from "./expression.js";

export type EmptyReason = "MISSING_OPERAND" | "DIVIDE_BY_ZERO" | "OVERFLOW";

export type EvalResult =
  | { kind: "value"; value: Decimal }
  | { kind: "empty"; reason: EmptyReason }
  | { kind: "error"; code: ParseErrorCode };

/** Supplies the value of a key, or null or undefined when it has none. */
export type Lookup = (key: string) => Decimal | null | undefined;

type Evaluated =
  | { kind: "value"; value: Decimal }
  | { kind: "empty"; reason: EmptyReason };

function checked(value: Decimal): Evaluated {
  return digitCount(value) > MAX_RESULT_DIGITS
    ? { kind: "empty", reason: "OVERFLOW" }
    : { kind: "value", value };
}

function walk(node: ExprNode, lookup: Lookup): Evaluated {
  switch (node.t) {
    case "num":
      return { kind: "value", value: node.v };
    case "ref": {
      const v = lookup(node.key);
      return v === null || v === undefined
        ? { kind: "empty", reason: "MISSING_OPERAND" }
        : { kind: "value", value: v };
    }
    case "neg": {
      const a = walk(node.a, lookup);
      return a.kind === "value" ? checked(neg(a.value)) : a;
    }
    case "round": {
      const a = walk(node.a, lookup);
      return a.kind === "value" ? checked(roundTo(a.value, node.places)) : a;
    }
    case "bin": {
      const a = walk(node.a, lookup);
      if (a.kind === "empty") return a;
      const b = walk(node.b, lookup);
      if (b.kind === "empty") return b;
      switch (node.op) {
        case "+":
          return checked(add(a.value, b.value));
        case "-":
          return checked(sub(a.value, b.value));
        case "*":
          return checked(mul(a.value, b.value));
        case "/": {
          const q = div(a.value, b.value);
          return q === null
            ? { kind: "empty", reason: "DIVIDE_BY_ZERO" }
            : checked(q);
        }
      }
    }
  }
}

export function evaluateAst(ast: ExprNode, lookup: Lookup): Evaluated {
  return walk(ast, lookup);
}

/** Parses and evaluates. Never throws. */
export function evaluateExpression(src: unknown, lookup: Lookup): EvalResult {
  const parsed = parseExpression(src);
  if (!parsed.ok) return { kind: "error", code: parsed.code };
  return walk(parsed.ast, lookup);
}
