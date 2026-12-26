/**
 * Rows of a line-items field: validation on write, and computed cells and totals on read
 * (ADR-026 Decisions 2, 4 and 6). Computed values are never stored: `computeTable` derives them
 * from the stored rows every time, so a change to a row or to a `compute` expression shows on the
 * next read and nothing is rewritten.
 */
import {
  add,
  compare,
  formatDecimal,
  fractionDigits,
  fromInteger,
  parseDecimal,
  roundTo,
  toNumber,
  type Decimal,
} from "./decimal.js";
import {
  shown,
  columnDecimals,
  computeOrder,
  isNumeric,
  maxRowsOf,
  MAX_CELL_TEXT,
  MAX_PAYLOAD_BYTES,
  type ColumnDef,
  type LineItemsConfig,
} from "./config.js";
import { evaluateAst } from "./evaluate.js";
import { parseExpression } from "./expression.js";

export type RowErrorCode =
  | "NOT_A_LIST"
  | "TOO_MANY_ROWS"
  | "PAYLOAD_TOO_LARGE"
  | "ROW_NOT_AN_OBJECT"
  | "UNKNOWN_COLUMN"
  | "RETIRED_COLUMN"
  | "COMPUTED_VALUE_SENT"
  | "REQUIRED"
  | "WRONG_TYPE"
  | "OUT_OF_RANGE"
  | "NOT_AN_OPTION"
  | "TOO_MANY_DECIMALS"
  | "TEXT_TOO_LONG"
  | "BAD_DATE";

export interface RowError {
  /** Zero-based position of the row in the submitted list, or -1 for the table as a whole. */
  row: number;
  column?: string;
  code: RowErrorCode;
  message: string;
}

/** Errors returned for one write; the rest are dropped so a hostile payload cannot make a huge reply. */
export const MAX_ROW_ERRORS = 50;

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAbsent(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

function isCalendarDate(text: string): boolean {
  const m = DATE_PATTERN.exec(text);
  if (m === null) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

function payloadBytes(rows: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(rows)).length;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function checkCell(
  column: ColumnDef,
  value: unknown,
  row: number,
  errors: RowError[],
): void {
  const at = { row, column: column.key };
  switch (column.type) {
    case "text": {
      if (typeof value !== "string") {
        errors.push({
          ...at,
          code: "WRONG_TYPE",
          message: `'${column.key}' must be text.`,
        });
      } else if (value.length > MAX_CELL_TEXT) {
        errors.push({
          ...at,
          code: "TEXT_TOO_LONG",
          message: `'${column.key}' is longer than ${MAX_CELL_TEXT} characters.`,
        });
      }
      return;
    }
    case "date": {
      if (typeof value !== "string" || !isCalendarDate(value)) {
        errors.push({
          ...at,
          code: "BAD_DATE",
          message: `'${column.key}' must be a date written YYYY-MM-DD.`,
        });
      }
      return;
    }
    case "enum": {
      if (
        typeof value !== "string" ||
        !(column.options ?? []).includes(value)
      ) {
        errors.push({
          ...at,
          code: "NOT_AN_OPTION",
          message: `'${column.key}' must be one of the column's options.`,
        });
      }
      return;
    }
    case "number":
    case "currency": {
      const d = parseDecimal(value);
      if (d === null) {
        errors.push({
          ...at,
          code: "WRONG_TYPE",
          message: `'${column.key}' must be a plain decimal number.`,
        });
        return;
      }
      if (fractionDigits(d) > columnDecimals(column)) {
        errors.push({
          ...at,
          code: "TOO_MANY_DECIMALS",
          message: `'${column.key}' allows ${columnDecimals(column)} decimal places.`,
        });
        return;
      }
      const lo = parseDecimal(column.min);
      const hi = parseDecimal(column.max);
      if (
        (lo !== null && compare(d, lo) < 0) ||
        (hi !== null && compare(d, hi) > 0)
      ) {
        errors.push({
          ...at,
          code: "OUT_OF_RANGE",
          message: `'${column.key}' is outside the allowed range.`,
        });
      }
    }
  }
}

/**
 * Validates the rows a client submits. A row may carry its own `id`; the engine owns what an id
 * means. Returns every problem (up to MAX_ROW_ERRORS), each naming the row and the column.
 */
export function validateRows(
  config: LineItemsConfig,
  rows: unknown,
): RowError[] {
  if (!Array.isArray(rows)) {
    return [
      {
        row: -1,
        code: "NOT_A_LIST",
        message: "A line-items value must be a list of rows.",
      },
    ];
  }
  const limit = maxRowsOf(config);
  if (rows.length > limit) {
    return [
      {
        row: -1,
        code: "TOO_MANY_ROWS",
        message: `A table holds at most ${limit} rows; this one has ${rows.length}.`,
      },
    ];
  }
  if (payloadBytes(rows) > MAX_PAYLOAD_BYTES) {
    return [
      {
        row: -1,
        code: "PAYLOAD_TOO_LARGE",
        message: `The rows are larger than ${MAX_PAYLOAD_BYTES / 1024} KB.`,
      },
    ];
  }

  const errors: RowError[] = [];
  const byKey = new Map(config.columns.map((c) => [c.key, c]));
  rows.forEach((row: unknown, index) => {
    if (errors.length >= MAX_ROW_ERRORS) return;
    if (!isRecord(row)) {
      errors.push({
        row: index,
        code: "ROW_NOT_AN_OBJECT",
        message: "Each row must be an object.",
      });
      return;
    }
    for (const key of Object.keys(row)) {
      if (key === "id") continue;
      const column = byKey.get(key);
      if (column === undefined) {
        errors.push({
          row: index,
          column: shown(key),
          code: "UNKNOWN_COLUMN",
          message: `'${shown(key)}' is not a column of this table.`,
        });
      } else if (column.compute !== undefined) {
        errors.push({
          row: index,
          column: key,
          code: "COMPUTED_VALUE_SENT",
          message: `'${key}' is computed and cannot be set.`,
        });
      } else if (column.retired === true) {
        errors.push({
          row: index,
          column: key,
          code: "RETIRED_COLUMN",
          message: `'${key}' is retired and cannot be set.`,
        });
      }
    }
    for (const column of config.columns) {
      if (column.compute !== undefined || column.retired === true) continue;
      const value = cell(row, column.key);
      if (isAbsent(value)) {
        if (column.required === true) {
          errors.push({
            row: index,
            column: column.key,
            code: "REQUIRED",
            message: `'${column.key}' is required.`,
          });
        }
        continue;
      }
      checkCell(column, value, index, errors);
    }
  });
  return errors.slice(0, MAX_ROW_ERRORS);
}

export type StoredRow = Record<string, unknown>;

/** A row's own value for a key: never an inherited one, whatever the key is called. */
function cell(row: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(row, key) ? row[key] : undefined;
}

/** Canonical decimal text (no trailing zeros), or null for the same cells and totals that are null as numbers. */
export type ExactValues = Record<string, string | null>;

export interface ComputedTable {
  /**
   * The computed cells of each row and the totals with every digit. The numbers below are the documented
   * JSON shape and are exact only to about 15 digits: show, compare and add up these instead (#1338).
   */
  exact: { rows: ExactValues[]; totals: ExactValues };
  /** The stored cells plus the computed ones (a number, or null when the cell is empty). */
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  /** One entry per total, keyed by the column it is over. null when nothing could be totalled. */
  totals: Record<string, number | null>;
}

function cellDecimal(row: StoredRow, key: string): Decimal | null {
  return parseDecimal(cell(row, key));
}

/**
 * The computed cells and the totals for stored rows. Never throws: a stored value that is not a
 * number is treated as empty. Every computed cell is rounded to its column's decimals (half away
 * from zero) and a total sums the rounded cells, so the printed lines add up to the printed total.
 */
export function computeTable(
  config: LineItemsConfig,
  storedRows: ReadonlyArray<StoredRow>,
): ComputedTable {
  // A stored row that is not an object (a corrupted record) reads as an empty row.
  const rows = storedRows.map((r): StoredRow => (isRecord(r) ? r : {}));
  const order = computeOrder(config);
  const byKey = new Map(config.columns.map((c) => [c.key, c]));
  const asts = new Map<string, ReturnType<typeof parseExpression>>();
  for (const key of order) {
    const column = byKey.get(key);
    if (column?.compute !== undefined)
      asts.set(key, parseExpression(column.compute));
  }

  const decimals = new Map<number, Map<string, Decimal | null>>();
  const exactRows: ExactValues[] = [];
  const out = rows.map((stored, index) => {
    const computed = new Map<string, Decimal | null>();
    const cells: Record<string, unknown> = { ...stored };
    const exactCells: ExactValues = {};
    for (const key of order) {
      const column = byKey.get(key);
      const parsed = asts.get(key);
      if (column === undefined || !parsed?.ok) {
        cells[key] = null;
        exactCells[key] = null;
        computed.set(key, null);
        continue;
      }
      const result = evaluateAst(parsed.ast, (ref) =>
        computed.has(ref) ? computed.get(ref) : cellDecimal(stored, ref),
      );
      if (result.kind === "value") {
        const rounded = roundTo(result.value, columnDecimals(column));
        computed.set(key, rounded);
        cells[key] = toNumber(rounded);
        exactCells[key] = formatDecimal(rounded);
      } else {
        computed.set(key, null);
        cells[key] = null;
        exactCells[key] = null;
      }
    }
    decimals.set(index, computed);
    exactRows.push(exactCells);
    return cells;
  });

  const totals: Record<string, number | null> = {};
  const exactTotals: ExactValues = {};
  const setTotal = (key: string, value: Decimal | null): void => {
    totals[key] = value === null ? null : toNumber(value);
    exactTotals[key] = value === null ? null : formatDecimal(value);
  };
  for (const total of config.totals) {
    const column = byKey.get(total.column);
    if (column === undefined) continue;
    const numeric = isNumeric(column.type);
    const values: Decimal[] = [];
    let filled = 0;
    rows.forEach((stored, index) => {
      if (numeric) {
        const d =
          column.compute !== undefined
            ? (decimals.get(index)?.get(column.key) ?? null)
            : cellDecimal(stored, column.key);
        if (d !== null) {
          values.push(d);
          filled += 1;
        }
      } else if (!isAbsent(cell(stored, column.key))) {
        filled += 1;
      }
    });
    switch (total.aggregate) {
      case "count":
        setTotal(total.column, fromInteger(filled));
        break;
      case "sum":
        setTotal(total.column, values.reduce(add, fromInteger(0)));
        break;
      case "min":
      case "max": {
        const pick = values.reduce<Decimal | null>((best, v) => {
          if (best === null) return v;
          const c = compare(v, best);
          return (total.aggregate === "min" ? c < 0 : c > 0) ? v : best;
        }, null);
        setTotal(total.column, pick);
      }
    }
  }
  return {
    exact: { rows: exactRows, totals: exactTotals },
    rows: out,
    rowCount: rows.length,
    totals,
  };
}

/** A cell as text in its column's own decimals, for exports and the list summary. */
export function formatCell(column: ColumnDef, value: unknown): string {
  if (isNumeric(column.type)) {
    const d = parseDecimal(value);
    return d === null ? "" : formatDecimal(d, columnDecimals(column));
  }
  return typeof value === "string" ? value : "";
}
