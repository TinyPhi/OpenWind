/**
 * Exact decimal arithmetic on scaled BigInts (ADR-026 Decision 4). A value is `n / 10^s`.
 * No floating point is used anywhere, so 0.1 + 0.2 is exactly 0.3 and a printed total always equals
 * the sum of the printed lines. Rounding is half away from zero.
 *
 * This file, like the whole package, imports nothing: the browser and the server run the same code.
 */

export interface Decimal {
  readonly n: bigint;
  readonly s: number;
}

/** Most digits accepted in one typed or stored number (integer and fraction together). */
export const MAX_INPUT_DIGITS = 18;
/** Most digits an intermediate result may reach before it is treated as an overflow. */
export const MAX_RESULT_DIGITS = 40;
/** Digits after the point kept by a division, before the caller rounds to its own decimals. */
export const DIVISION_SCALE = 12;

const TEN = 10n;
const DECIMAL_TEXT = /^-?\d+(\.\d+)?$/;

function pow10(k: number): bigint {
  return TEN ** BigInt(k);
}

function abs(n: bigint): bigint {
  return n < 0n ? -n : n;
}

/** Integer division of `num` by `den`, rounded half away from zero. `den` must not be zero. */
function divideRounded(num: bigint, den: bigint): bigint {
  const negative = num < 0n !== den < 0n;
  const top = abs(num);
  const bottom = abs(den);
  let q = top / bottom;
  if ((top % bottom) * 2n >= bottom) q += 1n;
  return negative ? -q : q;
}

/**
 * Reads a decimal from a typed or stored value: a plain decimal string, or a JSON number whose
 * shortest text is plain (no exponent). Anything else, including NaN, an exponent form, more than
 * 18 digits, or a thousands separator, is null. A total may have more digits than one cell: pass a
 * larger `maxDigits` to read one back.
 */
export function parseDecimal(
  input: unknown,
  maxDigits: number = MAX_INPUT_DIGITS,
): Decimal | null {
  let text: string;
  if (typeof input === "number") {
    if (!Number.isFinite(input)) return null;
    text = String(input);
  } else if (typeof input === "string") {
    text = input.trim();
  } else {
    return null;
  }
  if (!DECIMAL_TEXT.test(text)) return null;
  const negative = text.startsWith("-");
  const body = negative ? text.slice(1) : text;
  const [whole = "", fraction = ""] = body.split(".");
  if (whole.length + fraction.length > maxDigits) return null;
  const n = BigInt(whole + fraction);
  return { n: negative ? -n : n, s: fraction.length };
}

export function fromInteger(value: number): Decimal {
  return { n: BigInt(value), s: 0 };
}

function align(a: Decimal, b: Decimal): [bigint, bigint, number] {
  if (a.s === b.s) return [a.n, b.n, a.s];
  if (a.s < b.s) return [a.n * pow10(b.s - a.s), b.n, b.s];
  return [a.n, b.n * pow10(a.s - b.s), a.s];
}

export function add(a: Decimal, b: Decimal): Decimal {
  const [x, y, s] = align(a, b);
  return { n: x + y, s };
}

export function sub(a: Decimal, b: Decimal): Decimal {
  const [x, y, s] = align(a, b);
  return { n: x - y, s };
}

export function mul(a: Decimal, b: Decimal): Decimal {
  return { n: a.n * b.n, s: a.s + b.s };
}

export function neg(a: Decimal): Decimal {
  return { n: -a.n, s: a.s };
}

/** a / b to DIVISION_SCALE digits, or null when b is zero. */
export function div(a: Decimal, b: Decimal): Decimal | null {
  if (b.n === 0n) return null;
  const num = a.n * pow10(b.s + DIVISION_SCALE);
  const den = b.n * pow10(a.s);
  return { n: divideRounded(num, den), s: DIVISION_SCALE };
}

/** Rounds to `places` digits after the point (half away from zero). Never adds digits. */
export function roundTo(a: Decimal, places: number): Decimal {
  if (a.s <= places) return a;
  return { n: divideRounded(a.n, pow10(a.s - places)), s: places };
}

export function compare(a: Decimal, b: Decimal): -1 | 0 | 1 {
  const [x, y] = align(a, b);
  if (x === y) return 0;
  return x < y ? -1 : 1;
}

export function isZero(a: Decimal): boolean {
  return a.n === 0n;
}

/** Digits in the value, counting the fraction: how large an intermediate result has grown. */
export function digitCount(a: Decimal): number {
  return abs(a.n).toString().length;
}

/** How many digits it takes after the point to write the value exactly, without trailing zeros. */
export function fractionDigits(a: Decimal): number {
  let { n, s } = a;
  while (s > 0 && n % TEN === 0n) {
    n /= TEN;
    s -= 1;
  }
  return s;
}

function plain(n: bigint, s: number): string {
  const sign = n < 0n ? "-" : "";
  const digits = abs(n)
    .toString()
    .padStart(s + 1, "0");
  if (s === 0) return sign + digits;
  return `${sign}${digits.slice(0, digits.length - s)}.${digits.slice(digits.length - s)}`;
}

/**
 * The canonical text of a value. With `places`, rounded and padded to exactly that many digits
 * ("9600.00"); without, written exactly with no trailing zeros ("0.3", "-2", "9600").
 */
export function formatDecimal(a: Decimal, places?: number): string {
  if (places !== undefined) {
    const rounded = roundTo(a, places);
    const padded =
      rounded.s < places
        ? { n: rounded.n * pow10(places - rounded.s), s: places }
        : rounded;
    return plain(padded.n, padded.s);
  }
  let { n, s } = a;
  while (s > 0 && n % TEN === 0n) {
    n /= TEN;
    s -= 1;
  }
  return plain(n, s);
}

/** The nearest double, for JSON. Exact whenever the value has at most 15 significant digits. */
export function toNumber(a: Decimal): number {
  return Number(formatDecimal(a));
}
