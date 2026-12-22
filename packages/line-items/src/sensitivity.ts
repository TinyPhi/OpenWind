/**
 * Which cells of a line-items table must be redacted where the system hands data to a reader who may
 * not see it (the audit diff, a partner read): ADR-026 Amendment 1, decided once here so every place
 * that redacts asks the same question.
 *
 * Pure and dependency-free like the rest of the package. The answer is computed from the stored
 * definition on the server; a client never supplies it.
 */
import type { ColumnDef, LineItemsConfig, Sensitivity } from "./config.js";
import { parseExpression } from "./expression.js";

/** Only `pii` and `financial` redact; `public`, `internal` and no level at all do not. */
export function isRedacting(level: Sensitivity | undefined): boolean {
  return level === "pii" || level === "financial";
}

/**
 * The keys of the columns whose cells are redacted. A column is redacted when
 *  - the table's own level (the field's `sensitivity`) is `pii` or `financial`: every column, retired ones
 *    included, since values already stored stay in the record;
 *  - its own `sensitivity` is `pii` or `financial`; or
 *  - it is computed from a redacted column, directly or through other computed columns, so a total of a
 *    hidden price never leaks the price.
 *
 * A column's own level can add to what is redacted and never lowers the table's level, so a `public`
 * column in a `pii` table is still redacted. A definition with no `sensitivity` on any column under an
 * ordinary table returns an empty set, which is what the system did before columns had a level.
 *
 * Takes any definition that has the shape of one, validated or not, and never throws: a reference to a
 * column that does not exist is ignored and a cycle ends because the set only grows.
 *
 * It does not fail closed. A value that is not a definition at all (no list of columns) gives an empty set,
 * which means "redact nothing". A caller that has to read a stored definition it cannot parse must treat the
 * whole table as redacted itself, and not rely on this function to say so.
 */
export function redactedColumnKeys(
  config: LineItemsConfig,
  fieldSensitivity?: Sensitivity,
): Set<string> {
  // The signature says what a caller should pass; this is for one that hands over unchecked JSON, so the
  // value is read as unknown (the cast only widens it).
  const raw: unknown = (config as Partial<LineItemsConfig> | undefined)
    ?.columns;
  const listed: readonly unknown[] = Array.isArray(raw) ? raw : [];
  const columns = listed.filter(
    (c): c is ColumnDef =>
      typeof c === "object" &&
      c !== null &&
      typeof (c as { key?: unknown }).key === "string",
  );
  const redacted = new Set<string>();
  if (isRedacting(fieldSensitivity)) {
    for (const c of columns) redacted.add(c.key);
    return redacted;
  }
  for (const c of columns) if (isRedacting(c.sensitivity)) redacted.add(c.key);

  const inputs = new Map<string, readonly string[]>();
  for (const c of columns) {
    if (typeof c.compute !== "string") continue;
    const parsed = parseExpression(c.compute);
    if (parsed.ok) inputs.set(c.key, parsed.refs);
  }
  // Repeat until nothing is added. Each pass adds at least one column or stops, so a chain of any length
  // (and a cycle) ends within one pass per column.
  for (let pass = 0; pass <= columns.length; pass += 1) {
    let added = false;
    for (const [key, refs] of inputs) {
      if (!redacted.has(key) && refs.some((ref) => redacted.has(ref))) {
        redacted.add(key);
        added = true;
      }
    }
    if (!added) break;
  }
  return redacted;
}
