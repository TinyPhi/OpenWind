/**
 * The closed expression grammar (ADR-026 Decision 4, ADR-003 Amendment 1):
 *
 *   expression := term (("+" | "-") term)*
 *   term       := unary (("*" | "/") unary)*
 *   unary      := "-" unary | primary
 *   primary    := number | key | "round" "(" expression "," digits ")" | "(" expression ")"
 *
 * Numbers are plain decimals. A key is a column key (or, for a record formula, a field name).
 * "−", "×" and "÷" are accepted for "-", "*" and "/". Nothing else exists: no other function, no
 * property access, no strings, no exponent. The parser is a hand-written recursive descent over a
 * string of at most 200 characters, so its work and recursion are bounded by that length, and it
 * returns a typed error instead of throwing.
 */
import { MAX_INPUT_DIGITS, parseDecimal, type Decimal } from "./decimal.js";

export const MAX_EXPRESSION_LENGTH = 200;
/** How deep parentheses and `round(...)` may nest. */
export const MAX_NESTING_DEPTH = 8;
export const MAX_ROUND_PLACES = 8;
export const MAX_KEY_LENGTH = 64;

export type ExprNode =
  | { t: "num"; v: Decimal }
  | { t: "ref"; key: string }
  | { t: "neg"; a: ExprNode }
  | { t: "bin"; op: "+" | "-" | "*" | "/"; a: ExprNode; b: ExprNode }
  | { t: "round"; a: ExprNode; places: number };

export type ParseErrorCode =
  | "EMPTY"
  | "TOO_LONG"
  | "BAD_CHARACTER"
  | "BAD_NUMBER"
  | "BAD_NAME"
  | "UNEXPECTED_TOKEN"
  | "UNEXPECTED_END"
  | "TOO_DEEP"
  | "UNKNOWN_FUNCTION"
  | "BAD_ROUND_ARGUMENT";

export type ParseResult =
  | { ok: true; ast: ExprNode; refs: string[] }
  | { ok: false; code: ParseErrorCode; position: number };

type Token =
  | { k: "num"; text: string; pos: number }
  | { k: "name"; text: string; pos: number }
  | { k: "op"; text: "+" | "-" | "*" | "/"; pos: number }
  | { k: "("; pos: number }
  | { k: ")"; pos: number }
  | { k: ","; pos: number };

class Failure {
  constructor(
    readonly code: ParseErrorCode,
    readonly position: number,
  ) {}
}

const OPERATORS: Readonly<Record<string, "+" | "-" | "*" | "/">> = {
  "+": "+",
  "-": "-",
  "−": "-",
  "*": "*",
  "×": "*",
  "/": "/",
  "÷": "/",
};

function isDigit(c: string): boolean {
  return c >= "0" && c <= "9";
}
function isNameStart(c: string): boolean {
  return (c >= "a" && c <= "z") || c === "_";
}
function isNameChar(c: string): boolean {
  return isNameStart(c) || isDigit(c);
}

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src.charAt(i);
    if (c === " " || c === "\t") {
      i += 1;
    } else if (isDigit(c)) {
      let j = i;
      while (j < src.length && isDigit(src.charAt(j))) j += 1;
      if (src.charAt(j) === ".") {
        j += 1;
        const fractionStart = j;
        while (j < src.length && isDigit(src.charAt(j))) j += 1;
        if (j === fractionStart) throw new Failure("BAD_NUMBER", i);
      }
      const text = src.slice(i, j);
      if (text.replace(".", "").length > MAX_INPUT_DIGITS) {
        throw new Failure("BAD_NUMBER", i);
      }
      tokens.push({ k: "num", text, pos: i });
      i = j;
    } else if (isNameStart(c)) {
      let j = i;
      while (j < src.length && isNameChar(src.charAt(j))) j += 1;
      if (j - i > MAX_KEY_LENGTH) throw new Failure("BAD_NAME", i);
      tokens.push({ k: "name", text: src.slice(i, j), pos: i });
      i = j;
    } else if (c in OPERATORS) {
      const op = OPERATORS[c];
      if (op === undefined) throw new Failure("BAD_CHARACTER", i);
      tokens.push({ k: "op", text: op, pos: i });
      i += 1;
    } else if (c === "(") {
      tokens.push({ k: "(", pos: i });
      i += 1;
    } else if (c === ")") {
      tokens.push({ k: ")", pos: i });
      i += 1;
    } else if (c === ",") {
      tokens.push({ k: ",", pos: i });
      i += 1;
    } else {
      // A "." not preceded by a digit, a letter outside a-z, a digit-led name, an exponent...
      throw new Failure("BAD_CHARACTER", i);
    }
  }
  return tokens;
}

class Parser {
  private index = 0;
  private depth = 0;
  readonly refs = new Set<string>();

  constructor(
    private readonly tokens: Token[],
    private readonly endPosition: number,
  ) {}

  private peek(): Token | undefined {
    return this.tokens[this.index];
  }

  private take(): Token {
    const t = this.tokens[this.index];
    if (t === undefined) throw new Failure("UNEXPECTED_END", this.endPosition);
    this.index += 1;
    return t;
  }

  parseAll(): ExprNode {
    const node = this.expression();
    const extra = this.peek();
    if (extra !== undefined) throw new Failure("UNEXPECTED_TOKEN", extra.pos);
    return node;
  }

  private expression(): ExprNode {
    let left = this.term();
    for (;;) {
      const t = this.peek();
      if (t?.k === "op" && (t.text === "+" || t.text === "-")) {
        this.index += 1;
        left = { t: "bin", op: t.text, a: left, b: this.term() };
      } else {
        return left;
      }
    }
  }

  private term(): ExprNode {
    let left = this.unary();
    for (;;) {
      const t = this.peek();
      if (t?.k === "op" && (t.text === "*" || t.text === "/")) {
        this.index += 1;
        left = { t: "bin", op: t.text, a: left, b: this.unary() };
      } else {
        return left;
      }
    }
  }

  private unary(): ExprNode {
    const t = this.peek();
    if (t?.k === "op" && t.text === "-") {
      this.index += 1;
      return { t: "neg", a: this.unary() };
    }
    return this.primary();
  }

  private enter(position: number): void {
    this.depth += 1;
    if (this.depth > MAX_NESTING_DEPTH) throw new Failure("TOO_DEEP", position);
  }

  private primary(): ExprNode {
    const t = this.take();
    switch (t.k) {
      case "num": {
        const v = parseDecimal(t.text);
        if (v === null) throw new Failure("BAD_NUMBER", t.pos);
        return { t: "num", v };
      }
      case "name": {
        if (this.peek()?.k === "(") return this.call(t);
        this.refs.add(t.text);
        return { t: "ref", key: t.text };
      }
      case "(": {
        this.enter(t.pos);
        const inner = this.expression();
        this.close();
        this.depth -= 1;
        return inner;
      }
      default:
        throw new Failure("UNEXPECTED_TOKEN", t.pos);
    }
  }

  private call(name: Extract<Token, { k: "name" }>): ExprNode {
    if (name.text !== "round") throw new Failure("UNKNOWN_FUNCTION", name.pos);
    this.take(); // "("
    this.enter(name.pos);
    const value = this.expression();
    const comma = this.take();
    if (comma.k !== ",") throw new Failure("BAD_ROUND_ARGUMENT", comma.pos);
    const places = this.take();
    if (places.k !== "num" || places.text.includes(".")) {
      throw new Failure("BAD_ROUND_ARGUMENT", places.pos);
    }
    const n = Number(places.text);
    if (!Number.isInteger(n) || n < 0 || n > MAX_ROUND_PLACES) {
      throw new Failure("BAD_ROUND_ARGUMENT", places.pos);
    }
    this.close();
    this.depth -= 1;
    return { t: "round", a: value, places: n };
  }

  private close(): void {
    const t = this.take();
    if (t.k !== ")") throw new Failure("UNEXPECTED_TOKEN", t.pos);
  }
}

/** Parses an expression. Never throws. */
export function parseExpression(src: unknown): ParseResult {
  if (typeof src !== "string" || src.trim() === "") {
    return { ok: false, code: "EMPTY", position: 0 };
  }
  if (src.length > MAX_EXPRESSION_LENGTH) {
    return { ok: false, code: "TOO_LONG", position: MAX_EXPRESSION_LENGTH };
  }
  try {
    const parser = new Parser(tokenize(src), src.length);
    const ast = parser.parseAll();
    return { ok: true, ast, refs: [...parser.refs].sort() };
  } catch (err) {
    if (err instanceof Failure) {
      return { ok: false, code: err.code, position: err.position };
    }
    // Not reachable by design (every failure above is a Failure). Kept so that "never throws" holds
    // even if a future change adds a path that does.
    return { ok: false, code: "UNEXPECTED_TOKEN", position: 0 };
  }
}
