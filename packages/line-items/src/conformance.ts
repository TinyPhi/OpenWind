/**
 * The shared conformance set (ADR-026 Decision 5, spec R17). The server and the browser must give
 * the same answer for every case here: a total shown while a user types has to equal the total the
 * server returns after the save. The admin UI runs `runConformance()` in its own test suite
 * against this same data, so the two can never drift apart unnoticed.
 *
 * Values are decimal strings so a case never depends on how a language prints a float. Expected
 * values are written in canonical form (no trailing zeros).
 */
import { formatDecimal, parseDecimal, type Decimal } from "./decimal.js";
import { evaluateExpression, type EmptyReason } from "./evaluate.js";
import { MAX_EXPRESSION_LENGTH, type ParseErrorCode } from "./expression.js";
import type { LineItemsConfig } from "./config.js";
import { computeTable, validateRows, type RowErrorCode } from "./rows.js";

export type ExpressionExpectation =
  | { kind: "value"; value: string }
  | { kind: "empty"; reason: EmptyReason }
  | { kind: "error"; code: ParseErrorCode };

export interface ExpressionCase {
  name: string;
  expression: string;
  /** Key to decimal text; null or a missing key means the operand has no value. */
  values?: Record<string, string | null>;
  expect: ExpressionExpectation;
}

const v = (value: string): ExpressionExpectation => ({ kind: "value", value });
const empty = (reason: EmptyReason): ExpressionExpectation => ({
  kind: "empty",
  reason,
});
const bad = (code: ParseErrorCode): ExpressionExpectation => ({
  kind: "error",
  code,
});

const longSum = (terms: number): string => `1${"+1".repeat(terms - 1)}`;
const nestedParens = (depth: number): string =>
  `${"(".repeat(depth)}1${")".repeat(depth)}`;
const nestedRound = (depth: number): string => {
  let out = "1";
  for (let i = 0; i < depth; i += 1) out = `round(${out},0)`;
  return out;
};

export const EXPRESSION_CASES: readonly ExpressionCase[] = [
  // precedence and associativity
  { name: "addition", expression: "1 + 2", expect: v("3") },
  {
    name: "multiplication binds tighter than addition",
    expression: "2 + 3 * 4",
    expect: v("14"),
  },
  {
    name: "parentheses override precedence",
    expression: "(2 + 3) * 4",
    expect: v("20"),
  },
  {
    name: "subtraction is left associative",
    expression: "10 - 4 - 3",
    expect: v("3"),
  },
  {
    name: "division is left associative",
    expression: "100 / 10 / 5",
    expect: v("2"),
  },
  {
    name: "multiplication then division, left to right",
    expression: "2 * 3 / 4",
    expect: v("1.5"),
  },
  {
    name: "division then multiplication, left to right",
    expression: "8 / 2 * 4",
    expect: v("16"),
  },
  { name: "result of zero", expression: "1 - 1", expect: v("0") },
  {
    name: "a long sum at the length limit",
    expression: longSum(100),
    expect: v("100"),
  },
  {
    name: "whitespace may be spaces or tabs",
    expression: "1\t+\t2",
    expect: v("3"),
  },
  // unary minus
  { name: "unary minus on a number", expression: "-3 + 5", expect: v("2") },
  { name: "unary minus on a group", expression: "-(2 + 3)", expect: v("-5") },
  { name: "two minus signs cancel", expression: "--4", expect: v("4") },
  {
    name: "minus after a minus operator",
    expression: "3 - -2",
    expect: v("5"),
  },
  { name: "multiply by a negative", expression: "2 * -3", expect: v("-6") },
  { name: "negative times negative", expression: "-2 * -3", expect: v("6") },
  {
    name: "unary minus on a key",
    expression: "-a",
    values: { a: "-5" },
    expect: v("5"),
  },
  // typographic operators
  { name: "the multiplication sign", expression: "6 × 7", expect: v("42") },
  { name: "the division sign", expression: "10 ÷ 4", expect: v("2.5") },
  { name: "the minus sign", expression: "5 − 2", expect: v("3") },
  // exact decimals
  {
    name: "0.1 + 0.2 is exactly 0.3",
    expression: "0.1 + 0.2",
    expect: v("0.3"),
  },
  { name: "0.1 * 3 is exactly 0.3", expression: "0.1 * 3", expect: v("0.3") },
  {
    name: "trailing zeros do not matter",
    expression: "1.10 + 2.20",
    expect: v("3.3"),
  },
  {
    name: "0.3 - 0.1 is exactly 0.2",
    expression: "0.3 - 0.1",
    expect: v("0.2"),
  },
  { name: "19.99 times 3", expression: "19.99 * 3", expect: v("59.97") },
  { name: "0.07 times 100", expression: "0.07 * 100", expect: v("7") },
  {
    name: "sums that drift in floating point stay exact",
    expression: "0.1 + 0.2 + 0.3 - 0.6",
    expect: v("0"),
  },
  {
    name: "the consignment line: 8 at 1200.00",
    expression: "qty * unit_price",
    values: { qty: "8", unit_price: "1200.00" },
    expect: v("9600"),
  },
  {
    name: "two keys added",
    expression: "a + b",
    values: { a: "1.5", b: "2.5" },
    expect: v("4"),
  },
  {
    name: "three keys with a group",
    expression: "(a + b) * c",
    values: { a: "1", b: "2", c: "3" },
    expect: v("9"),
  },
  {
    name: "a negative difference",
    expression: "a - b",
    values: { a: "1", b: "1.50" },
    expect: v("-0.5"),
  },
  {
    name: "a key that is zero",
    expression: "a",
    values: { a: "0" },
    expect: v("0"),
  },
  {
    name: "a number with 18 digits",
    expression: "999999999999999999 + 1",
    expect: v("1000000000000000000"),
  },
  // division keeps 12 digits, half away from zero
  { name: "one third", expression: "1 / 3", expect: v("0.333333333333") },
  {
    name: "two thirds rounds up at the 12th digit",
    expression: "2 / 3",
    expect: v("0.666666666667"),
  },
  { name: "an exact quotient", expression: "10 / 4", expect: v("2.5") },
  { name: "one eighth", expression: "1 / 8", expect: v("0.125") },
  {
    name: "a negative quotient",
    expression: "-1 / 3",
    expect: v("-0.333333333333"),
  },
  { name: "zero divided by something", expression: "0 / 5", expect: v("0") },
  { name: "a number divided by itself", expression: "7 / 7", expect: v("1") },
  // rounding: half away from zero
  { name: "2.5 rounds up", expression: "round(2.5, 0)", expect: v("3") },
  {
    name: "-2.5 rounds away from zero",
    expression: "round(-2.5, 0)",
    expect: v("-3"),
  },
  { name: "2.4 rounds down", expression: "round(2.4, 0)", expect: v("2") },
  {
    name: "-2.4 rounds toward zero",
    expression: "round(-2.4, 0)",
    expect: v("-2"),
  },
  { name: "0.5 rounds to 1", expression: "round(0.5, 0)", expect: v("1") },
  {
    name: "0.49999 rounds to 0",
    expression: "round(0.49999, 0)",
    expect: v("0"),
  },
  {
    name: "1.005 to 2 places is 1.01, not the float 1.00",
    expression: "round(1.005, 2)",
    expect: v("1.01"),
  },
  { name: "1.004 to 2 places", expression: "round(1.004, 2)", expect: v("1") },
  {
    name: "1.235 to 2 places",
    expression: "round(1.235, 2)",
    expect: v("1.24"),
  },
  {
    name: "-1.235 to 2 places",
    expression: "round(-1.235, 2)",
    expect: v("-1.24"),
  },
  {
    name: "123.456 to 1 place",
    expression: "round(123.456, 1)",
    expect: v("123.5"),
  },
  {
    name: "round a third to 2 places",
    expression: "round(1 / 3, 2)",
    expect: v("0.33"),
  },
  {
    name: "round two thirds to 2 places",
    expression: "round(2 / 3, 2)",
    expect: v("0.67"),
  },
  {
    name: "rounding an integer changes nothing",
    expression: "round(5, 2)",
    expect: v("5"),
  },
  {
    name: "round a product",
    expression: "round(price * qty, 2)",
    values: { price: "0.333", qty: "3" },
    expect: v("1"),
  },
  {
    name: "rounding twice rounds twice",
    expression: "round(round(1.2345, 3), 2)",
    expect: v("1.24"),
  },
  {
    name: "a tiny negative rounds to zero, not minus zero",
    expression: "round(-0.004, 2)",
    expect: v("0"),
  },
  {
    name: "ten thirds to 8 places",
    expression: "round(10 / 3, 8)",
    expect: v("3.33333333"),
  },
  // missing operands leave the result empty
  {
    name: "a missing key",
    expression: "a + b",
    values: { a: "1.5", b: null },
    expect: empty("MISSING_OPERAND"),
  },
  {
    name: "a key that was never given",
    expression: "x + y",
    expect: empty("MISSING_OPERAND"),
  },
  {
    name: "a missing key times zero is still empty",
    expression: "a * 0",
    values: { a: null },
    expect: empty("MISSING_OPERAND"),
  },
  {
    name: "a missing key inside round",
    expression: "round(a, 2)",
    values: { a: null },
    expect: empty("MISSING_OPERAND"),
  },
  {
    name: "a value that is not a number is missing",
    expression: "a + 1",
    values: { a: "abc" },
    expect: empty("MISSING_OPERAND"),
  },
  // division by zero leaves the result empty and never throws
  {
    name: "dividing by zero",
    expression: "a / b",
    values: { a: "5", b: "0" },
    expect: empty("DIVIDE_BY_ZERO"),
  },
  {
    name: "dividing by 0.00",
    expression: "a / b",
    values: { a: "5", b: "0.00" },
    expect: empty("DIVIDE_BY_ZERO"),
  },
  {
    name: "dividing by a group that is zero",
    expression: "1 / (a - a)",
    values: { a: "3" },
    expect: empty("DIVIDE_BY_ZERO"),
  },
  {
    name: "a missing left operand is reported before a zero divisor",
    expression: "a / b",
    values: { a: null, b: "0" },
    expect: empty("MISSING_OPERAND"),
  },
  // a result that grows too large is empty, not an error
  {
    name: "three 17-digit factors overflow",
    expression: "99999999999999999 * 99999999999999999 * 99999999999999999",
    expect: empty("OVERFLOW"),
  },
  // syntax errors are typed, never thrown
  { name: "nothing", expression: "", expect: bad("EMPTY") },
  { name: "only spaces", expression: "   ", expect: bad("EMPTY") },
  {
    name: "ends after an operator",
    expression: "1 +",
    expect: bad("UNEXPECTED_END"),
  },
  {
    name: "operator after operator",
    expression: "1 + * 2",
    expect: bad("UNEXPECTED_TOKEN"),
  },
  {
    name: "an unclosed group",
    expression: "(1 + 2",
    expect: bad("UNEXPECTED_END"),
  },
  {
    name: "an unopened group",
    expression: "1 + 2)",
    expect: bad("UNEXPECTED_TOKEN"),
  },
  {
    name: "two numbers in a row",
    expression: "1 2",
    expect: bad("UNEXPECTED_TOKEN"),
  },
  {
    name: "there is no power operator",
    expression: "2 ** 3",
    expect: bad("UNEXPECTED_TOKEN"),
  },
  {
    name: "a comma outside round",
    expression: "1,5",
    expect: bad("UNEXPECTED_TOKEN"),
  },
  {
    name: "exponent notation is not a number",
    expression: "1e5",
    expect: bad("UNEXPECTED_TOKEN"),
  },
  {
    name: "an underscore after a digit starts a second token",
    expression: "1_000",
    expect: bad("UNEXPECTED_TOKEN"),
  },
  {
    name: "a number with a dangling point",
    expression: "1.",
    expect: bad("BAD_NUMBER"),
  },
  {
    name: "a number longer than 18 digits",
    expression: "1234567890123456789",
    expect: bad("BAD_NUMBER"),
  },
  {
    name: "a number starting with a point",
    expression: ".5",
    expect: bad("BAD_CHARACTER"),
  },
  { name: "a second point", expression: "1.5.2", expect: bad("BAD_CHARACTER") },
  { name: "property access", expression: "a.b", expect: bad("BAD_CHARACTER") },
  { name: "index access", expression: "a['b']", expect: bad("BAD_CHARACTER") },
  {
    name: "a statement separator",
    expression: "1; 2",
    expect: bad("BAD_CHARACTER"),
  },
  { name: "a string", expression: "'x'", expect: bad("BAD_CHARACTER") },
  {
    name: "an upper-case name",
    expression: "Math.max(1, 2)",
    expect: bad("BAD_CHARACTER"),
  },
  {
    name: "a digit that is not 0 to 9",
    expression: "٣",
    expect: bad("BAD_CHARACTER"),
  },
  {
    name: "a name longer than 64 characters",
    expression: "a".repeat(65),
    expect: bad("BAD_NAME"),
  },
  {
    name: "only round exists as a function",
    expression: "sqrt(4)",
    expect: bad("UNKNOWN_FUNCTION"),
  },
  {
    name: "round needs its places",
    expression: "round(1)",
    expect: bad("BAD_ROUND_ARGUMENT"),
  },
  {
    name: "round places must be whole",
    expression: "round(1, 2.5)",
    expect: bad("BAD_ROUND_ARGUMENT"),
  },
  {
    name: "round places are at most 8",
    expression: "round(1, 9)",
    expect: bad("BAD_ROUND_ARGUMENT"),
  },
  {
    name: "round places are a number, not a key",
    expression: "round(1, a)",
    expect: bad("BAD_ROUND_ARGUMENT"),
  },
  {
    name: "round takes two arguments, not three",
    expression: "round(1, 2, 3)",
    expect: bad("UNEXPECTED_TOKEN"),
  },
  {
    name: "round with nothing in it",
    expression: "round()",
    expect: bad("UNEXPECTED_TOKEN"),
  },
  // limits
  {
    name: "nesting 8 deep is allowed",
    expression: nestedParens(8),
    expect: v("1"),
  },
  {
    name: "nesting 9 deep is too deep",
    expression: nestedParens(9),
    expect: bad("TOO_DEEP"),
  },
  {
    name: "round nested 8 deep is allowed",
    expression: nestedRound(8),
    expect: v("1"),
  },
  {
    name: "round nested 9 deep is too deep",
    expression: nestedRound(9),
    expect: bad("TOO_DEEP"),
  },
  {
    name: "200 characters is allowed",
    expression:
      longSum(100) + " ".repeat(MAX_EXPRESSION_LENGTH - longSum(100).length),
    expect: v("100"),
  },
  {
    name: "201 characters is too long",
    expression:
      longSum(100) +
      " ".repeat(MAX_EXPRESSION_LENGTH - longSum(100).length + 1),
    expect: bad("TOO_LONG"),
  },
];

function lookupFrom(values: Record<string, string | null> | undefined) {
  return (key: string): Decimal | null => {
    const raw = values?.[key];
    return raw === null || raw === undefined ? null : parseDecimal(raw);
  };
}

export interface TableCase {
  name: string;
  config: LineItemsConfig;
  rows: Array<Record<string, unknown>>;
  /** Computed cells expected per row (only the keys listed are compared). */
  expectRows: Array<Record<string, number | null>>;
  expectTotals: Record<string, number | null>;
  /** Exact text per row and per total, for values a JS number cannot hold (#1338). */
  expectExact?: {
    rows: Array<Record<string, string | null>>;
    totals: Record<string, string | null>;
  };
}

const consignment: LineItemsConfig = {
  columns: [
    { key: "code", label: "Code", type: "text" },
    { key: "qty", label: "Qty", type: "number", required: true },
    { key: "unit_price", label: "Unit price", type: "currency" },
    {
      key: "amount",
      label: "Amount",
      type: "currency",
      compute: "qty * unit_price",
    },
  ],
  totals: [
    { column: "qty", aggregate: "sum" },
    { column: "amount", aggregate: "sum" },
  ],
};

export const TABLE_CASES: readonly TableCase[] = [
  {
    name: "the consignment example: 11 pieces and 31,100",
    config: consignment,
    rows: [
      { code: "A", qty: 4, unit_price: "2500.00" },
      { code: "B", qty: 5, unit_price: "3100.00" },
      { code: "C", qty: 2, unit_price: 2800 },
    ],
    expectRows: [{ amount: 10000 }, { amount: 15500 }, { amount: 5600 }],
    expectTotals: { qty: 11, amount: 31100 },
  },
  {
    name: "each computed cell is rounded, and the total sums the rounded cells",
    config: {
      columns: [
        { key: "qty", label: "Qty", type: "number" },
        { key: "rate", label: "Rate", type: "number", decimals: 3 },
        {
          key: "amount",
          label: "Amount",
          type: "currency",
          compute: "qty * rate",
        },
      ],
      totals: [{ column: "amount", aggregate: "sum" }],
    },
    rows: [
      { qty: 3, rate: "0.335" },
      { qty: 3, rate: "0.335" },
    ],
    // 3 x 0.335 = 1.005 -> 1.01 per line; the lines add up to 2.02, not round(2.01)
    expectRows: [{ amount: 1.01 }, { amount: 1.01 }],
    expectTotals: { amount: 2.02 },
  },
  {
    name: "a cell that cannot be computed is empty and left out of the total",
    config: {
      columns: [
        { key: "a", label: "A", type: "number", decimals: 2 },
        { key: "b", label: "B", type: "number", decimals: 2 },
        {
          key: "ratio",
          label: "Ratio",
          type: "number",
          decimals: 2,
          compute: "a / b",
        },
      ],
      totals: [{ column: "ratio", aggregate: "sum" }],
    },
    rows: [{ a: "9", b: "3" }, { a: "5", b: "0" }, { a: "7" }],
    expectRows: [{ ratio: 3 }, { ratio: null }, { ratio: null }],
    expectTotals: { ratio: 3 },
  },
  {
    name: "a computed column may use another computed column",
    config: {
      columns: [
        { key: "qty", label: "Qty", type: "number" },
        { key: "price", label: "Price", type: "currency" },
        {
          key: "gross",
          label: "Gross",
          type: "currency",
          compute: "qty * price",
        },
        {
          key: "tax",
          label: "Tax",
          type: "currency",
          compute: "round(gross * 0.18, 2)",
        },
        { key: "net", label: "Net", type: "currency", compute: "gross + tax" },
      ],
      totals: [{ column: "net", aggregate: "sum" }],
    },
    rows: [{ qty: 3, price: "99.99" }],
    // 299.97 x 0.18 = 53.9946, rounded to 53.99
    expectRows: [{ gross: 299.97, tax: 53.99, net: 353.96 }],
    expectTotals: { net: 353.96 },
  },
  {
    name: "min, max and count totals",
    config: {
      columns: [
        { key: "item", label: "Item", type: "text" },
        { key: "weight", label: "Weight", type: "number", decimals: 1 },
        { key: "cost", label: "Cost", type: "currency" },
      ],
      totals: [
        { column: "item", aggregate: "count" },
        { column: "weight", aggregate: "max" },
        { column: "cost", aggregate: "min" },
      ],
    },
    rows: [
      { item: "x", weight: "2.5", cost: "10.00" },
      { item: "y", weight: "7.1", cost: "4.50" },
      { weight: "3.0" },
    ],
    expectRows: [{}, {}, {}],
    expectTotals: { item: 2, weight: 7.1, cost: 4.5 },
  },
  {
    name: "a stored decimal string and a stored number give the same total",
    config: consignment,
    rows: [
      { qty: "1.00", unit_price: "10.50" },
      { qty: 1, unit_price: 10.5 },
    ],
    expectRows: [{ amount: 10.5 }, { amount: 10.5 }],
    expectTotals: { qty: 2, amount: 21 },
  },
  {
    name: "a stored value that is not a number is treated as empty",
    config: consignment,
    rows: [{ qty: "lots", unit_price: "10.00" }],
    expectRows: [{ amount: null }],
    expectTotals: { qty: 0, amount: 0 },
  },
  {
    name: "a total past 15 digits still equals the sum of its lines",
    config: consignment,
    rows: [
      { qty: 1, unit_price: "1234567890123456.78" },
      { qty: 1, unit_price: "0.01" },
      { qty: 1, unit_price: "-0.02" },
    ],
    expectRows: [
      { amount: Number("1234567890123456.78") },
      { amount: 0.01 },
      { amount: -0.02 },
    ],
    expectTotals: { qty: 3, amount: Number("1234567890123456.77") },
    expectExact: {
      rows: [
        { amount: "1234567890123456.78" },
        { amount: "0.01" },
        { amount: "-0.02" },
      ],
      totals: { qty: "3", amount: "1234567890123456.77" },
    },
  },
];

export interface ValidationCase {
  name: string;
  config: LineItemsConfig;
  rows: unknown;
  /** The error codes expected, in order; an empty list means the rows are valid. */
  expectCodes: RowErrorCode[];
}

export const VALIDATION_CASES: readonly ValidationCase[] = [
  {
    name: "valid rows pass",
    config: consignment,
    rows: [{ code: "A", qty: 4, unit_price: "10.00" }],
    expectCodes: [],
  },
  {
    name: "a required cell is missing",
    config: consignment,
    rows: [{ code: "A" }],
    expectCodes: ["REQUIRED"],
  },
  {
    name: "an empty string counts as missing",
    config: consignment,
    rows: [{ qty: "" }],
    expectCodes: ["REQUIRED"],
  },
  {
    name: "an unknown column",
    config: consignment,
    rows: [{ qty: 1, colour: "red" }],
    expectCodes: ["UNKNOWN_COLUMN"],
  },
  {
    name: "a value for a computed column",
    config: consignment,
    rows: [{ qty: 1, amount: 5 }],
    expectCodes: ["COMPUTED_VALUE_SENT"],
  },
  {
    name: "a number with too many decimals",
    config: consignment,
    rows: [{ qty: "1.5" }],
    expectCodes: ["TOO_MANY_DECIMALS"],
  },
  {
    name: "a number that is not a number",
    config: consignment,
    rows: [{ qty: "lots" }],
    expectCodes: ["WRONG_TYPE"],
  },
  {
    name: "the rows are not a list",
    config: consignment,
    rows: { qty: 1 },
    expectCodes: ["NOT_A_LIST"],
  },
  {
    name: "a row that is not an object",
    config: consignment,
    rows: [5],
    expectCodes: ["ROW_NOT_AN_OBJECT"],
  },
];

export interface ConformanceReport {
  total: number;
  failures: string[];
}

function sameCells(
  actual: Record<string, unknown>,
  expected: Record<string, number | string | null>,
): boolean {
  return Object.entries(expected).every(([k, want]) => actual[k] === want);
}

/** Runs every case. An empty `failures` list means this build agrees with the set. */
export function runConformance(): ConformanceReport {
  const failures: string[] = [];
  let total = 0;

  for (const c of EXPRESSION_CASES) {
    total += 1;
    const got = evaluateExpression(c.expression, lookupFrom(c.values));
    const want = c.expect;
    const ok =
      got.kind === want.kind &&
      (got.kind === "value" && want.kind === "value"
        ? formatDecimal(got.value) === want.value
        : got.kind === "empty" && want.kind === "empty"
          ? got.reason === want.reason
          : got.kind === "error" && want.kind === "error"
            ? got.code === want.code
            : false);
    if (!ok) {
      const shown =
        got.kind === "value"
          ? `value ${formatDecimal(got.value)}`
          : got.kind === "empty"
            ? `empty ${got.reason}`
            : `error ${got.code}`;
      failures.push(`expression: ${c.name}: got ${shown}`);
    }
  }

  for (const c of TABLE_CASES) {
    total += 1;
    const result = computeTable(c.config, c.rows);
    const rowsOk =
      result.rows.length === c.expectRows.length &&
      c.expectRows.every((want, i) => sameCells(result.rows[i] ?? {}, want));
    const totalsOk = Object.entries(c.expectTotals).every(
      ([k, want]) => result.totals[k] === want,
    );
    const exactOk =
      c.expectExact === undefined ||
      (result.exact.rows.length === c.expectExact.rows.length &&
        c.expectExact.rows.every((want, i) =>
          sameCells(result.exact.rows[i] ?? {}, want),
        ) &&
        sameCells(result.exact.totals, c.expectExact.totals));
    if (!rowsOk || !totalsOk || !exactOk) {
      failures.push(
        `table: ${c.name}: got rows ${JSON.stringify(result.rows)} totals ${JSON.stringify(result.totals)} exact ${JSON.stringify(result.exact)}`,
      );
    }
  }

  for (const c of VALIDATION_CASES) {
    total += 1;
    const codes = validateRows(c.config, c.rows).map((e) => e.code);
    if (JSON.stringify(codes) !== JSON.stringify(c.expectCodes)) {
      failures.push(`validation: ${c.name}: got ${JSON.stringify(codes)}`);
    }
  }

  return { total, failures };
}
