/**
 * The evaluator against an independent implementation (exact fractions of BigInts) on random
 * expressions made only of + - * and parentheses. A bug in the scaled-integer code that the
 * hand-written cases miss shows up as a disagreement here.
 */
import { describe, it, expect } from "vitest";
import { formatDecimal } from "./decimal.js";
import { evaluateExpression } from "./evaluate.js";

interface Fraction {
  n: bigint;
  d: bigint;
}

function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) [x, y] = [y, x % y];
  return x;
}

function norm(f: Fraction): Fraction {
  const g = gcd(f.n, f.d) || 1n;
  const sign = f.d < 0n ? -1n : 1n;
  return { n: (sign * f.n) / g, d: (sign * f.d) / g };
}

function frac(text: string): Fraction {
  const negative = text.startsWith("-");
  const body = negative ? text.slice(1) : text;
  const [whole = "0", fraction = ""] = body.split(".");
  const n = BigInt(whole + fraction);
  return norm({ n: negative ? -n : n, d: 10n ** BigInt(fraction.length) });
}

/** The fraction written as a decimal; every result here has a power of ten for a denominator. */
function show(f: Fraction): string {
  const r = norm(f);
  let places = 0;
  let scale = 1n;
  while (scale % r.d !== 0n) {
    scale *= 10n;
    places += 1;
    if (places > 60) throw new Error("not a decimal");
  }
  const scaled = (r.n * scale) / r.d;
  const negative = scaled < 0n;
  const digits = (negative ? -scaled : scaled)
    .toString()
    .padStart(places + 1, "0");
  const text =
    places === 0
      ? digits
      : `${digits.slice(0, digits.length - places)}.${digits.slice(digits.length - places)}`;
  const trimmed = text.includes(".")
    ? text.replace(/0+$/, "").replace(/\.$/, "")
    : text;
  return negative && trimmed !== "0" ? `-${trimmed}` : trimmed;
}

// small deterministic generator
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generate(
  next: () => number,
  depth: number,
): { text: string; value: Fraction } {
  if (depth === 0 || next() < 0.25) {
    const places = Math.floor(next() * 4);
    const whole = Math.floor(next() * 1000);
    const fraction =
      places === 0
        ? ""
        : String(Math.floor(next() * 10 ** places)).padStart(places, "0");
    const literal = fraction === "" ? String(whole) : `${whole}.${fraction}`;
    return { text: literal, value: frac(literal) };
  }
  const left = generate(next, depth - 1);
  const right = generate(next, depth - 1);
  const pick = Math.floor(next() * 3);
  const op = (["+", "-", "*"] as const)[pick] ?? "+";
  const value: Fraction =
    op === "+"
      ? norm({
          n: left.value.n * right.value.d + right.value.n * left.value.d,
          d: left.value.d * right.value.d,
        })
      : op === "-"
        ? norm({
            n: left.value.n * right.value.d - right.value.n * left.value.d,
            d: left.value.d * right.value.d,
          })
        : norm({
            n: left.value.n * right.value.n,
            d: left.value.d * right.value.d,
          });
  return { text: `(${left.text} ${op} ${right.text})`, value };
}

describe("the evaluator agrees with exact fractions", () => {
  it("on 3,000 random + - * expressions", () => {
    const next = rng(20261208);
    for (let i = 0; i < 3000; i += 1) {
      const g = generate(next, 3);
      // the outer parentheses cost one level of nesting each; depth 3 stays well inside 8
      const got = evaluateExpression(g.text, () => null);
      expect(got.kind, g.text).toBe("value");
      if (got.kind === "value")
        expect(formatDecimal(got.value), g.text).toBe(show(g.value));
    }
  });
});
