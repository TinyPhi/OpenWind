# 2026-12-08 — The line-items package (#1259, Phase 1, part 1)

ADR-026 (accepted 2026-12-08) puts one evaluator in a new zero-dependency package, so the admin UI can show a live total while a user types and the server computes the same number on every read. Phase 1 of #1259 is several units; this is the package itself. The field type, the revision guard, the list summary and the audit diff are separate PRs that import it.

## Done

- **`packages/line-items` (`@platform/line-items`).** Imports nothing.
  - **`decimal.ts`:** exact decimals on scaled `BigInt`s: add, subtract, multiply, divide (12 digits, half away from zero), round, compare, format. Input is a plain decimal string or a JSON number whose text is plain; exponent forms, NaN, thousands separators and more than 18 digits are refused. A result over 40 digits is an overflow.
  - **`expression.ts`:** the closed grammar of ADR-026 Decision 4: numbers, column keys, `+ - * /` (and `− × ÷`), parentheses, unary minus and `round(x, 0..8)`. A hand-written recursive-descent parser over at most 200 characters, nesting of at most 8, typed errors with a position, never throws. "Depth" is parenthesis and `round(` nesting: a plain sum of many columns is fine.
  - **`evaluate.ts`:** returns a value, an empty result with a reason (`MISSING_OPERAND`, `DIVIDE_BY_ZERO`, `OVERFLOW`) or an error with the parse code, so a caller can tell "no value" from "failed" (ADR-003 EV-03). Never throws.
  - **`config.ts`:** validates a field definition when it is defined: at most 12 columns, key rules (and `id` and `round` reserved), types, enum options, min and max, decimals, `compute` references (must exist, be number or currency, not retired, no cycle), and totals. Every error names the column.
  - **`rows.ts`:** validates rows on write (type, required, min and max, enum, decimals, 500-character text, real calendar dates, 200 rows, 256 KB, unknown, computed and retired columns), and `computeTable` returns the stored cells plus the computed ones and the totals. Each computed cell is rounded to its column's decimals, and a total sums the rounded cells, so the printed lines add up to the printed total. Nothing computed is stored.
  - **`conformance.ts`:** 103 expression cases, 7 table cases and 9 row-validation cases, with `runConformance()`, so the admin UI can run the same set in the browser (spec R17).
- **Boundary:** an ESLint rule and a dependency-cruiser rule both refuse any import that is not relative (no workspace package, no npm package, no Node built-in). Both were shown to fail on added imports. CLAUDE.md lists the package.
- Decisions I took where the ADR is silent: one total per column (the read shape is keyed by column); `number` columns default to 0 decimals and `currency` to 2; a computed cell may not use a retired column; the package is CommonJS like `entity-engine`, its first consumer, and the admin UI can alias the source in Vite when it wires it in.

## Tests (125)

- Decimal arithmetic, the parser, definition validation (every code), row validation (every code), computation, and the conformance set.
- **A differential test:** 3,000 random `+ - *` expressions checked against an independent exact-fraction implementation.
- **Fuzz (spec R19):** 10,000 random strings never throw and each takes under 50 ms (the spec says 10 ms, asserted at 5x headroom for CI); adversarial shapes (5,000 parentheses, a 100,000-digit number, 1,000 nested `round(`) are refused quickly; junk definitions and rows never throw.
- The fuzz test found one real bug, fixed: `computeTable` threw on a stored row that was not an object (a corrupted record). It now reads such a row as empty and keeps the count.
- Can it fail: with ties rounding toward zero, 7 tests fail; with the nesting limit removed, 3 fail; with imports of `node:fs`, `zod` and `@platform/logger` added, ESLint and `pnpm dep:check` each report all three.

## Security review (inline, the ADR's Phase 1 gate)

- No `eval`, `Function` or dynamic code anywhere; the grammar has no identifiers beyond column keys, no property access, no calls except `round`.
- Work is bounded before it starts: 200 characters, 8 nesting levels, 18-digit inputs, results over 40 digits become empty, so `BigInt` sizes stay small even for a chain of multiplications.
- Prototype keys (`__proto__`, `constructor`) cannot be column keys (keys start with a letter); a stored row carrying one is read as an unknown column; lookups use `Map`s.
- Error messages echo untrusted strings (keys, property names), now capped at 64 characters; the fuzz and size tests confirm a 100,000-character key does not come back.

## Next (separate PRs of #1259)

1. Entity engine: the `line_items` field type and its DB check, `expectedRevs` with `EXPECTED_REV_REQUIRED` and `STALE_WRITE`, ids on rows, the list summary shape, the audit row diff, and `entity-engine → line-items` in the dependency rule.
2. Formula fields moved onto the same evaluator (Decision 13).
3. Admin UI editor (Phase 2) and the consignment consumer (Phase 3).
