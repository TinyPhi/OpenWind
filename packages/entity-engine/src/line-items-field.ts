/**
 * The rules of a `line_items` field (ADR-026, docs/specs/line-items-field.md): what a definition
 * must satisfy, what may change once rows exist, how a submitted table becomes stored rows, what a
 * get and a list return, how the per-table revision works, and what an audit entry records.
 *
 * Pure functions over plain data, so they are tested without a database. The expression grammar,
 * the exact-decimal arithmetic and the cell checks live in `@platform/line-items`, the one
 * evaluator the browser and the server share; this module adds only what belongs to the engine:
 * row identity, retired columns, the revision and the error shapes.
 */
import { randomUUID } from "node:crypto";
import {
  computeTable,
  redactedColumnKeys,
  validateConfig,
  validateRows,
  type ColumnDef,
  type ConfigError,
  type LineItemsConfig,
  type RowError,
  type Sensitivity,
  type StoredRow,
} from "@platform/line-items";
import { EntityError, ValidationError, type FieldError } from "./errors.js";

export type { LineItemsConfig, StoredRow };

/** The reserved key in a record's `fields` that holds each table's revision. Clients cannot write it. */
export const REVISION_KEY = "__rev";

/** An audit or event entry for one table change stays under this many UTF-8 bytes, whatever the table size (R10). */
export const MAX_AUDIT_BYTES = 3500;

/** The most tables one write can name in `expectedRevs`; a type has far fewer fields than this. */
export const MAX_EXPECTED_REVS = 50;

const encoder = new TextEncoder();
/** Bytes on the wire, not UTF-16 code units: Hindi or Tamil text takes two or three bytes a character. */
function utf8Bytes(value: unknown): number {
  return encoder.encode(JSON.stringify(value)).length;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ── Definition ───────────────────────────────────────────────────────────────

function configErrorToField(error: ConfigError): FieldError {
  return {
    field:
      error.column !== undefined ? `config.columns.${error.column}` : "config",
    code: error.code,
    message: error.message,
  };
}

/** The validated config of a line-items field, or a ValidationError naming each offending column. */
export function parseLineItemsConfig(config: unknown): LineItemsConfig {
  const result = validateConfig(config);
  if (result.ok) return result.config;
  throw new ValidationError(result.errors.map(configErrorToField));
}

export type ColumnChangeCode =
  | "COLUMN_TYPE_CHANGED"
  | "COLUMN_HAS_DATA"
  | "NEW_COLUMN_REQUIRED"
  | "COLUMN_MADE_REQUIRED";

/**
 * What may change in a field's columns once it exists (ADR-026 Decision 9, spec R16).
 *
 * Always allowed: a label, a retired flag, `compute`, `decimals`, `options`, min and max, the
 * totals, `maxRows`, and a new optional column. Never: a column's type. When rows exist, also not:
 * removing a column (retire it instead) and making a column required, new or old, because the
 * rows already stored would no longer be valid. Returns one error per problem, each naming the rule.
 */
export function columnChangeProblems(
  before: LineItemsConfig,
  after: LineItemsConfig,
  hasData: boolean,
): FieldError[] {
  const problems: FieldError[] = [];
  const problem = (
    code: ColumnChangeCode,
    column: string,
    message: string,
  ): void => {
    problems.push({ field: `config.columns.${column}`, code, message });
  };
  const afterByKey = new Map<string, ColumnDef>(
    after.columns.map((c) => [c.key, c]),
  );
  const beforeKeys = new Set(before.columns.map((c) => c.key));

  for (const old of before.columns) {
    const next = afterByKey.get(old.key);
    if (next === undefined) {
      if (hasData) {
        problem(
          "COLUMN_HAS_DATA",
          old.key,
          `'${old.key}' may hold data: retire it instead of removing it.`,
        );
      }
      continue;
    }
    if (next.type !== old.type) {
      problem(
        "COLUMN_TYPE_CHANGED",
        old.key,
        `The type of '${old.key}' cannot change once the field exists.`,
      );
    }
    if (hasData && next.required === true && old.required !== true) {
      problem(
        "COLUMN_MADE_REQUIRED",
        old.key,
        `'${old.key}' cannot become required while rows exist: they may have no value for it.`,
      );
    }
  }
  if (hasData) {
    for (const next of after.columns) {
      if (!beforeKeys.has(next.key) && next.required === true) {
        problem(
          "NEW_COLUMN_REQUIRED",
          next.key,
          `The new column '${next.key}' cannot be required while rows exist: they have no value for it.`,
        );
      }
    }
  }
  return problems;
}

export function assertColumnChange(
  before: LineItemsConfig,
  after: LineItemsConfig,
  hasData: boolean,
): void {
  const problems = columnChangeProblems(before, after, hasData);
  if (problems.length > 0) throw new ValidationError(problems);
}

// ── Writes ───────────────────────────────────────────────────────────────────

function rowErrorToField(fieldName: string, error: RowError): FieldError {
  const at =
    error.row >= 0
      ? `${fieldName}[${error.row}]${error.column !== undefined ? `.${error.column}` : ""}`
      : fieldName;
  const meta: Record<string, unknown> = { row: error.row };
  if (error.column !== undefined) meta["column"] = error.column;
  return { field: at, code: error.code, message: error.message, meta };
}

/** The cells that carry a value, in a fixed order, so two rows compare by what they hold. */
function cellsOf(
  row: Record<string, unknown>,
  skip: ReadonlySet<string>,
): string {
  return JSON.stringify(
    Object.keys(row)
      .filter((k) => k !== "id" && !skip.has(k) && !isAbsentCell(row[k]))
      .sort()
      .map((k) => [k, row[k]]),
  );
}

/**
 * True when the submitted row has the id of a stored row and holds exactly what it holds (the values
 * of retired columns are left out of the comparison: a client cannot send them).
 */
function isUnchangedRow(
  config: LineItemsConfig,
  submittedRow: unknown,
  stored: ReadonlyMap<string, StoredRow>,
): boolean {
  if (!isRecord(submittedRow)) return false;
  const id = submittedRow["id"];
  if (typeof id !== "string") return false;
  const previous = stored.get(id);
  if (previous === undefined) return false;
  const retired = new Set(
    config.columns.filter((c) => c.retired === true).map((c) => c.key),
  );
  return cellsOf(submittedRow, retired) === cellsOf(previous, retired);
}

function isAbsentCell(value: unknown): boolean {
  return value === null || value === undefined || value === "";
}

/**
 * Turns a submitted table into the rows to store, or throws a ValidationError naming the row and
 * column of every problem.
 *
 * - Every row keeps the `id` it came with or is given a new one by the server. A client may send
 *   only ids the stored table already has; an unknown or repeated id is refused, so ids are never
 *   chosen by a client and never reused.
 * - A column that has been retired keeps the value stored under it: the client cannot send it, and
 *   rewriting the table must not lose it (R16).
 * - Empty cells are not stored. An empty table is stored as absent (`null`), so `is_required` and
 *   a transition's `requires_fields` mean "at least one row" with no change to the workflow engine.
 *
 * `submitted === null` clears the table.
 */
export function prepareLineItemsWrite(
  fieldName: string,
  config: LineItemsConfig,
  existing: unknown,
  submitted: unknown,
  newId: () => string = randomUUID,
): StoredRow[] | null {
  if (submitted === null) return null;

  const stored = new Map<string, StoredRow>();
  if (Array.isArray(existing)) {
    for (const row of existing) {
      if (isRecord(row) && typeof row["id"] === "string") {
        stored.set(row["id"], row);
      }
    }
  }

  // A client sends the whole table on every write, so a change to the columns that makes an old row
  // invalid (a removed option, a lower decimals limit, a narrower range) must not lock the record:
  // a row that comes back exactly as it is stored was valid when it was written and is not checked
  // again. Every new row and every changed row is checked against the current rules (#1311).
  const rowErrors = validateRows(config, submitted).filter(
    (e) =>
      e.row < 0 ||
      !isUnchangedRow(config, (submitted as unknown[])[e.row], stored),
  );
  if (rowErrors.length > 0) {
    throw new ValidationError(
      rowErrors.map((e) => rowErrorToField(fieldName, e)),
    );
  }
  // validateRows has established that this is a list of objects.
  const rows = submitted as Array<Record<string, unknown>>;

  const retired = config.columns.filter((c) => c.retired === true);

  const idErrors: FieldError[] = [];
  const used = new Set<string>();
  const out: StoredRow[] = [];
  rows.forEach((row, index) => {
    const sent = row["id"];
    let id: string;
    let previous: StoredRow | undefined;
    if (sent === undefined || sent === null) {
      do {
        id = newId();
      } while (stored.has(id) || used.has(id));
    } else if (typeof sent !== "string" || !stored.has(sent)) {
      idErrors.push({
        field: `${fieldName}[${index}].id`,
        code: "UNKNOWN_ROW_ID",
        message:
          "This row id is not in the table. Send no id for a new row, or an id the table already has.",
        meta: { row: index, column: "id" },
      });
      return;
    } else if (used.has(sent)) {
      idErrors.push({
        field: `${fieldName}[${index}].id`,
        code: "DUPLICATE_ROW_ID",
        message: "The same row id appears twice.",
        meta: { row: index, column: "id" },
      });
      return;
    } else {
      id = sent;
      previous = stored.get(sent);
    }
    used.add(id);

    const next: StoredRow = { id };
    for (const [key, value] of Object.entries(row)) {
      if (key !== "id" && !isAbsentCell(value)) next[key] = value;
    }
    if (previous !== undefined) {
      for (const column of retired) {
        const kept = previous[column.key];
        if (kept !== undefined) next[column.key] = kept;
      }
    }
    out.push(next);
  });
  if (idErrors.length > 0) throw new ValidationError(idErrors);

  return out.length === 0 ? null : out;
}

// ── Revisions ────────────────────────────────────────────────────────────────

/** A table's revision: 0 until its first write, then 1, 2, …, one more for every accepted write. */
export function currentRev(
  fields: Record<string, unknown> | null | undefined,
  fieldName: string,
): number {
  const revs = fields?.[REVISION_KEY];
  if (!isRecord(revs)) return 0;
  const rev = revs[fieldName];
  return typeof rev === "number" && Number.isSafeInteger(rev) && rev >= 0
    ? rev
    : 0;
}

/**
 * Refuses a write that does not carry the current revision of every table it sets. A missing
 * revision is `EXPECTED_REV_REQUIRED` (422); a different one is `STALE_WRITE` (409) with the
 * current revision. Missing is reported before stale. Nothing is written either way.
 */
export function assertExpectedRevs(
  touched: readonly string[],
  expectedRevs: unknown,
  fields: Record<string, unknown> | null | undefined,
): void {
  const expected = isRecord(expectedRevs) ? expectedRevs : {};
  if (Object.keys(expected).length > MAX_EXPECTED_REVS) {
    throw new ValidationError([
      {
        field: "expectedRevs",
        code: "TOO_MANY",
        message: `expectedRevs names ${Object.keys(expected).length} fields; at most ${MAX_EXPECTED_REVS} are accepted`,
      },
    ]);
  }
  if (touched.length === 0) return;
  const missing = touched.filter((name) => {
    const rev = expected[name];
    return !(typeof rev === "number" && Number.isSafeInteger(rev) && rev >= 0);
  });
  if (missing.length > 0) {
    throw new EntityError("EXPECTED_REV_REQUIRED", { fields: missing });
  }
  for (const name of touched) {
    const current = currentRev(fields, name);
    if (expected[name] !== current) {
      throw new EntityError("STALE_WRITE", {
        field: name,
        currentRev: current,
      });
    }
  }
}

/** The record's `fields` with each written table's revision raised by exactly one. */
export function withBumpedRevs(
  fields: Record<string, unknown>,
  written: readonly string[],
): Record<string, unknown> {
  if (written.length === 0) return fields;
  const revs: Record<string, unknown> = isRecord(fields[REVISION_KEY])
    ? { ...(fields[REVISION_KEY] as Record<string, unknown>) }
    : {};
  for (const name of written) revs[name] = currentRev(fields, name) + 1;
  return { ...fields, [REVISION_KEY]: revs };
}

// ── Reads ────────────────────────────────────────────────────────────────────

export interface LineItemsGet {
  rev: number;
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  totals: Record<string, number | null>;
}

export interface LineItemsSummary {
  rev: number;
  rowCount: number;
  totals: Record<string, number | null>;
}

/** The stored rows that are objects: a corrupted entry (null, a number) is skipped, never thrown on. */
function storedRows(stored: unknown): StoredRow[] {
  return Array.isArray(stored) ? stored.filter(isRecord) : [];
}

/** Rows with their computed cells and the totals; retired columns stay stored but are not shown. */
export function readLineItems(
  config: LineItemsConfig,
  stored: unknown,
  rev: number,
): LineItemsGet {
  const table = computeTable(config, storedRows(stored));
  const hidden = config.columns.filter((c) => c.retired === true);
  const rows =
    hidden.length === 0
      ? table.rows
      : table.rows.map((row) => {
          const shown = { ...row };
          for (const column of hidden) delete shown[column.key];
          return shown;
        });
  return { rev, rows, rowCount: table.rowCount, totals: table.totals };
}

/** What a list returns: the count and the totals, never the rows (Decision 6). */
export function summarizeLineItems(
  config: LineItemsConfig,
  stored: unknown,
  rev: number,
): LineItemsSummary {
  const table = computeTable(config, storedRows(stored));
  return { rev, rowCount: table.rowCount, totals: table.totals };
}

// ── Audit and events ─────────────────────────────────────────────────────────

export interface LineItemsChange {
  rowCount: { old: number; new: number };
  totals: {
    old: Record<string, number | null>;
    new: Record<string, number | null>;
  };
  diff:
    | {
        added: string[];
        removed: string[];
        changed: Array<Record<string, unknown>>;
      }
    | { added: number; removed: number; changed: number; truncated: true };
}

/** What replaces the value of a redacted cell in a diff: the cell's key stays, so a reader sees that it changed. */
const REDACTED_CELL = "[REDACTED]";

function sameCell(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * What an audit entry, an event and an outbox row record for a change to a table: the row count and
 * totals before and after, and a row-level diff by id listing only the cells that changed. The size
 * follows the change, not the table; if even the diff would pass `MAX_AUDIT_BYTES` it is replaced by
 * counts and `truncated: true`, so an entry stays small however many rows were replaced.
 *
 * A cell of a redacted column (ADR-026 Amendment 1: `redactedColumnKeys` of the definition and of the
 * field's own level) is recorded as `[REDACTED]` on both sides, found by comparing the real values first,
 * so a change to it still shows as a change. Row ids, the count and the totals are kept. Every audit entry,
 * event and outbox payload takes its table diff from here, so this is the one place the cells are cut.
 */
export function lineItemsChange(
  config: LineItemsConfig,
  before: unknown,
  after: unknown,
  fieldSensitivity?: Sensitivity,
): LineItemsChange {
  const redacted = redactedColumnKeys(config, fieldSensitivity);
  const was = storedRows(before);
  const now = storedRows(after);
  const wasTable = computeTable(config, was);
  const nowTable = computeTable(config, now);

  const wasById = new Map<string, StoredRow>();
  for (const row of was) {
    if (typeof row["id"] === "string") wasById.set(row["id"], row);
  }
  const nowIds = new Set<string>();
  const added: string[] = [];
  const changed: Array<Record<string, unknown>> = [];
  for (const row of now) {
    const id = row["id"];
    if (typeof id !== "string") continue;
    nowIds.add(id);
    const previous = wasById.get(id);
    if (previous === undefined) {
      added.push(id);
      continue;
    }
    const cells: Record<string, unknown> = { id };
    let any = false;
    const keys = new Set([...Object.keys(previous), ...Object.keys(row)]);
    keys.delete("id");
    for (const key of [...keys].sort()) {
      if (!sameCell(previous[key], row[key])) {
        cells[key] = redacted.has(key)
          ? { old: REDACTED_CELL, new: REDACTED_CELL }
          : { old: previous[key] ?? null, new: row[key] ?? null };
        any = true;
      }
    }
    if (any) changed.push(cells);
  }
  const removed = [...wasById.keys()].filter((id) => !nowIds.has(id));

  const change: LineItemsChange = {
    rowCount: { old: wasTable.rowCount, new: nowTable.rowCount },
    totals: { old: wasTable.totals, new: nowTable.totals },
    diff: { added, removed, changed },
  };
  if (utf8Bytes(change) > MAX_AUDIT_BYTES) {
    change.diff = {
      added: added.length,
      removed: removed.length,
      changed: changed.length,
      truncated: true,
    };
  }
  return change;
}
