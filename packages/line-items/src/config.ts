/**
 * The definition of a line-items field: its columns and totals (ADR-026 Decision 2), validated when
 * an admin defines it, never at read time. Every error names the column it is about.
 *
 * Hand-written checks rather than a schema library: this package imports nothing so that the
 * browser and the server run the same code.
 */
import { parseDecimal, compare } from "./decimal.js";
import { MAX_KEY_LENGTH, parseExpression } from "./expression.js";

export const MAX_COLUMNS = 12;
export const MAX_ROWS = 200;
export const MAX_CELL_TEXT = 500;
export const MAX_PAYLOAD_BYTES = 256 * 1024;
export const MAX_DECIMALS = 8;
export const MAX_LABEL_LENGTH = 100;
export const MAX_OPTIONS = 50;
export const MAX_OPTION_LENGTH = 100;

export const COLUMN_TYPES = [
  "text",
  "number",
  "currency",
  "date",
  "enum",
] as const;
export type ColumnType = (typeof COLUMN_TYPES)[number];

/** The same four levels a field has. Only `pii` and `financial` redact. */
export const SENSITIVITY_LEVELS = [
  "public",
  "internal",
  "pii",
  "financial",
] as const;
export type Sensitivity = (typeof SENSITIVITY_LEVELS)[number];

export const AGGREGATES = ["sum", "count", "min", "max"] as const;
export type Aggregate = (typeof AGGREGATES)[number];

export interface ColumnDef {
  key: string;
  label: string;
  type: ColumnType;
  required?: boolean;
  options?: string[];
  min?: number | string;
  max?: number | string;
  decimals?: number;
  compute?: string;
  /** Hidden from forms; values already stored stay in the record (Decision 9). */
  retired?: boolean;
  /**
   * This column's own level (ADR-026 Amendment 1). Absent means "same as the table". It can raise what is
   * redacted but never lowers the table's level; see `redactedColumnKeys`.
   */
  sensitivity?: Sensitivity;
}

export interface TotalDef {
  column: string;
  aggregate: Aggregate;
  label?: string;
}

export interface LineItemsConfig {
  columns: ColumnDef[];
  totals: TotalDef[];
  maxRows?: number;
}

export type ConfigErrorCode =
  | "NOT_AN_OBJECT"
  | "UNKNOWN_PROPERTY"
  | "BAD_COLUMNS"
  | "TOO_MANY_COLUMNS"
  | "BAD_KEY"
  | "RESERVED_KEY"
  | "DUPLICATE_KEY"
  | "BAD_LABEL"
  | "BAD_TYPE"
  | "BAD_SENSITIVITY"
  | "BAD_OPTIONS"
  | "BAD_RANGE"
  | "BAD_DECIMALS"
  | "NOT_NUMERIC"
  | "COMPUTED_REQUIRED"
  | "BAD_EXPRESSION"
  | "UNKNOWN_REFERENCE"
  | "NON_NUMERIC_REFERENCE"
  | "RETIRED_REFERENCE"
  | "COMPUTE_CYCLE"
  | "BAD_TOTALS"
  | "BAD_TOTAL"
  | "DUPLICATE_TOTAL"
  | "BAD_MAX_ROWS";

export interface ConfigError {
  code: ConfigErrorCode;
  message: string;
  /** The column the error is about, when there is one. */
  column?: string;
}

export type ConfigResult =
  | { ok: true; config: LineItemsConfig }
  | { ok: false; errors: ConfigError[] };

/** Column keys that would collide with a row's own `id` or with the one function in the grammar. */
// `id` is a row's own id and `round` is the one function in the grammar. `constructor` and `prototype`
// name members every JavaScript object inherits: a column with one of those keys would read the
// inherited member for an empty cell (#1311, from the #1294 review).
export const RESERVED_KEYS: ReadonlySet<string> = new Set([
  "id",
  "round",
  "constructor",
  "prototype",
]);
const KEY_PATTERN = /^[a-z][a-z0-9_]*$/;
const COLUMN_PROPERTIES = new Set([
  "key",
  "label",
  "type",
  "required",
  "options",
  "min",
  "max",
  "decimals",
  "compute",
  "retired",
  "sensitivity",
]);
const TOTAL_PROPERTIES = new Set(["column", "aggregate", "label"]);
const CONFIG_PROPERTIES = new Set(["columns", "totals", "maxRows"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An untrusted string as it may appear in a message: capped, so a huge key is not echoed back. */
export function shown(value: unknown): string {
  const text = typeof value === "string" ? value : String(value);
  return text.length > MAX_KEY_LENGTH
    ? `${text.slice(0, MAX_KEY_LENGTH)}…`
    : text;
}

export function isNumeric(type: ColumnType): boolean {
  return type === "number" || type === "currency";
}

/** Digits after the point a numeric column keeps: its own setting, else 2 for currency and 0. */
export function columnDecimals(column: ColumnDef): number {
  return column.decimals ?? (column.type === "currency" ? 2 : 0);
}

export function maxRowsOf(config: LineItemsConfig): number {
  return Math.min(config.maxRows ?? MAX_ROWS, MAX_ROWS);
}

function checkColumn(
  raw: unknown,
  position: number,
  errors: ConfigError[],
): ColumnDef | null {
  if (!isRecord(raw)) {
    errors.push({
      code: "BAD_COLUMNS",
      message: `Column ${position + 1} is not an object.`,
    });
    return null;
  }
  const at =
    typeof raw["key"] === "string" ? shown(raw["key"]) : `#${position + 1}`;
  const fail = (code: ConfigErrorCode, message: string): void => {
    errors.push({ code, message, column: at });
  };
  for (const name of Object.keys(raw)) {
    if (!COLUMN_PROPERTIES.has(name)) {
      fail(
        "UNKNOWN_PROPERTY",
        `Column '${at}' has an unknown property '${shown(name)}'.`,
      );
    }
  }

  const key = raw["key"];
  if (
    typeof key !== "string" ||
    !KEY_PATTERN.test(key) ||
    key.length > MAX_KEY_LENGTH
  ) {
    fail(
      "BAD_KEY",
      `Column key must be lower-case letters, digits and underscores, starting with a letter, at most ${MAX_KEY_LENGTH} characters.`,
    );
    return null;
  }
  if (RESERVED_KEYS.has(key)) {
    fail("RESERVED_KEY", `'${key}' is reserved and cannot be a column key.`);
  }
  const label = raw["label"];
  if (
    typeof label !== "string" ||
    label.trim() === "" ||
    label.length > MAX_LABEL_LENGTH
  ) {
    fail(
      "BAD_LABEL",
      `Column '${key}' needs a label of 1 to ${MAX_LABEL_LENGTH} characters.`,
    );
  }
  const type = raw["type"];
  if (
    typeof type !== "string" ||
    !(COLUMN_TYPES as readonly string[]).includes(type)
  ) {
    fail(
      "BAD_TYPE",
      `Column '${key}' has type '${shown(type)}'; use one of ${COLUMN_TYPES.join(", ")}.`,
    );
    return null;
  }
  const columnType = type as ColumnType; // narrowed by the includes() check above
  const numeric = isNumeric(columnType);

  if (raw["required"] !== undefined && typeof raw["required"] !== "boolean") {
    fail("BAD_TYPE", `Column '${key}': required must be true or false.`);
  }
  if (raw["retired"] !== undefined && typeof raw["retired"] !== "boolean") {
    fail("BAD_TYPE", `Column '${key}': retired must be true or false.`);
  }

  const sensitivity = raw["sensitivity"];
  if (
    sensitivity !== undefined &&
    (typeof sensitivity !== "string" ||
      !(SENSITIVITY_LEVELS as readonly string[]).includes(sensitivity))
  ) {
    fail(
      "BAD_SENSITIVITY",
      `Column '${key}' has sensitivity '${shown(sensitivity)}'; use one of ${SENSITIVITY_LEVELS.join(", ")}.`,
    );
  }

  const options = raw["options"];
  if (columnType === "enum") {
    const valid =
      Array.isArray(options) &&
      options.length >= 1 &&
      options.length <= MAX_OPTIONS &&
      options.every(
        (o) =>
          typeof o === "string" &&
          o.trim() !== "" &&
          o.length <= MAX_OPTION_LENGTH,
      ) &&
      new Set(options).size === options.length;
    if (!valid) {
      fail(
        "BAD_OPTIONS",
        `Column '${key}' is an enum and needs 1 to ${MAX_OPTIONS} distinct options of up to ${MAX_OPTION_LENGTH} characters.`,
      );
    }
  } else if (options !== undefined) {
    fail("BAD_OPTIONS", `Column '${key}': only an enum column has options.`);
  }

  for (const bound of ["min", "max"] as const) {
    const v = raw[bound];
    if (v === undefined) continue;
    if (!numeric) {
      fail(
        "BAD_RANGE",
        `Column '${key}': only a number or currency column has ${bound}.`,
      );
    } else if (parseDecimal(v) === null) {
      fail(
        "BAD_RANGE",
        `Column '${key}': ${bound} is not a plain decimal number.`,
      );
    }
  }
  const lo = parseDecimal(raw["min"]);
  const hi = parseDecimal(raw["max"]);
  if (lo !== null && hi !== null && compare(lo, hi) > 0) {
    fail("BAD_RANGE", `Column '${key}': min is greater than max.`);
  }

  const decimals = raw["decimals"];
  if (decimals !== undefined) {
    if (!numeric) {
      fail(
        "BAD_DECIMALS",
        `Column '${key}': only a number or currency column has decimals.`,
      );
    } else if (
      typeof decimals !== "number" ||
      !Number.isInteger(decimals) ||
      decimals < 0 ||
      decimals > MAX_DECIMALS
    ) {
      fail(
        "BAD_DECIMALS",
        `Column '${key}': decimals must be a whole number from 0 to ${MAX_DECIMALS}.`,
      );
    }
  }

  const compute = raw["compute"];
  if (compute !== undefined) {
    if (!numeric) {
      fail(
        "NOT_NUMERIC",
        `Column '${key}': only a number or currency column can be computed.`,
      );
    }
    if (raw["required"] === true) {
      fail(
        "COMPUTED_REQUIRED",
        `Column '${key}' is computed, so it cannot be required.`,
      );
    }
  }

  return raw as unknown as ColumnDef; // every field was checked above; failures are in `errors`
}

/** Keys of computed columns in an order where each comes after the computed columns it uses. */
export function computeOrder(config: LineItemsConfig): string[] {
  const computed = new Map<string, ColumnDef>();
  for (const c of config.columns)
    if (c.compute !== undefined) computed.set(c.key, c);
  const order: string[] = [];
  const done = new Set<string>();
  const visiting = new Set<string>();
  const visit = (key: string): void => {
    if (done.has(key) || visiting.has(key)) return;
    visiting.add(key);
    const column = computed.get(key);
    const parsed =
      column?.compute !== undefined ? parseExpression(column.compute) : null;
    if (parsed?.ok) {
      for (const ref of parsed.refs) if (computed.has(ref)) visit(ref);
    }
    visiting.delete(key);
    done.add(key);
    order.push(key);
  };
  for (const key of computed.keys()) visit(key);
  return order;
}

/** Validates the definition of a line-items field. Never throws. */
export function validateConfig(input: unknown): ConfigResult {
  const errors: ConfigError[] = [];
  if (!isRecord(input)) {
    return {
      ok: false,
      errors: [
        {
          code: "NOT_AN_OBJECT",
          message: "The field configuration must be an object.",
        },
      ],
    };
  }
  for (const name of Object.keys(input)) {
    if (!CONFIG_PROPERTIES.has(name)) {
      errors.push({
        code: "UNKNOWN_PROPERTY",
        message: `Unknown property '${shown(name)}'.`,
      });
    }
  }

  const rawColumns = input["columns"];
  if (!Array.isArray(rawColumns) || rawColumns.length === 0) {
    errors.push({
      code: "BAD_COLUMNS",
      message: "A line-items field needs at least one column.",
    });
    return { ok: false, errors };
  }
  if (rawColumns.length > MAX_COLUMNS) {
    errors.push({
      code: "TOO_MANY_COLUMNS",
      message: `A line-items field has at most ${MAX_COLUMNS} columns; this one has ${rawColumns.length}.`,
    });
  }

  const columns: ColumnDef[] = [];
  const seen = new Set<string>();
  rawColumns.forEach((raw, index) => {
    const column = checkColumn(raw, index, errors);
    if (column === null) return;
    if (seen.has(column.key)) {
      errors.push({
        code: "DUPLICATE_KEY",
        message: `Column key '${column.key}' is used twice.`,
        column: column.key,
      });
    }
    seen.add(column.key);
    columns.push(column);
  });
  const byKey = new Map(columns.map((c) => [c.key, c]));

  for (const column of columns) {
    if (column.compute === undefined || !isNumeric(column.type)) continue;
    const parsed = parseExpression(column.compute);
    if (!parsed.ok) {
      errors.push({
        code: "BAD_EXPRESSION",
        message: `Column '${column.key}': the expression is not valid (${parsed.code} at position ${parsed.position}).`,
        column: column.key,
      });
      continue;
    }
    for (const ref of parsed.refs) {
      const target = byKey.get(ref);
      if (target === undefined) {
        errors.push({
          code: "UNKNOWN_REFERENCE",
          message: `Column '${column.key}' uses '${ref}', which is not a column.`,
          column: column.key,
        });
      } else if (!isNumeric(target.type)) {
        errors.push({
          code: "NON_NUMERIC_REFERENCE",
          message: `Column '${column.key}' uses '${ref}', which is not a number or currency column.`,
          column: column.key,
        });
      } else if (target.retired === true) {
        errors.push({
          code: "RETIRED_REFERENCE",
          message: `Column '${column.key}' uses '${ref}', which is retired.`,
          column: column.key,
        });
      } else if (ref === column.key) {
        errors.push({
          code: "COMPUTE_CYCLE",
          message: `Column '${column.key}' uses itself.`,
          column: column.key,
        });
      }
    }
  }

  // Cycles between computed columns: a column on the path back to itself.
  const edges = new Map<string, string[]>();
  for (const column of columns) {
    if (column.compute === undefined) continue;
    const parsed = parseExpression(column.compute);
    edges.set(
      column.key,
      parsed.ok
        ? parsed.refs.filter(
            (r) => r !== column.key && byKey.get(r)?.compute !== undefined,
          )
        : [],
    );
  }
  const cyclic = new Set<string>();
  for (const start of edges.keys()) {
    const stack = [...(edges.get(start) ?? [])];
    const visited = new Set<string>();
    while (stack.length > 0) {
      const next = stack.pop();
      if (next === undefined || visited.has(next)) continue;
      if (next === start) {
        cyclic.add(start);
        break;
      }
      visited.add(next);
      stack.push(...(edges.get(next) ?? []));
    }
  }
  for (const key of cyclic) {
    errors.push({
      code: "COMPUTE_CYCLE",
      message: `Column '${key}' depends on itself through other computed columns.`,
      column: key,
    });
  }

  const rawTotals = input["totals"] ?? [];
  const totals: TotalDef[] = [];
  if (!Array.isArray(rawTotals) || rawTotals.length > MAX_COLUMNS) {
    errors.push({
      code: "BAD_TOTALS",
      message: `Totals must be a list of at most ${MAX_COLUMNS}.`,
    });
  } else {
    const totalled = new Set<string>();
    for (const raw of rawTotals) {
      if (!isRecord(raw)) {
        errors.push({
          code: "BAD_TOTAL",
          message: "A total must be an object.",
        });
        continue;
      }
      const column =
        typeof raw["column"] === "string" ? shown(raw["column"]) : "";
      for (const name of Object.keys(raw)) {
        if (!TOTAL_PROPERTIES.has(name)) {
          errors.push({
            code: "UNKNOWN_PROPERTY",
            message: `A total has an unknown property '${shown(name)}'.`,
            column,
          });
        }
      }
      const target = byKey.get(column);
      const aggregate = raw["aggregate"];
      if (target === undefined) {
        errors.push({
          code: "BAD_TOTAL",
          message: `A total names '${column}', which is not a column.`,
          column,
        });
        continue;
      }
      if (
        typeof aggregate !== "string" ||
        !(AGGREGATES as readonly string[]).includes(aggregate)
      ) {
        errors.push({
          code: "BAD_TOTAL",
          message: `The total over '${column}' needs an aggregate: ${AGGREGATES.join(", ")}.`,
          column,
        });
        continue;
      }
      if (aggregate !== "count" && !isNumeric(target.type)) {
        errors.push({
          code: "NOT_NUMERIC",
          message: `A ${aggregate} total needs a number or currency column; '${column}' is ${target.type}.`,
          column,
        });
        continue;
      }
      if (target.retired === true) {
        errors.push({
          code: "RETIRED_REFERENCE",
          message: `A total names '${column}', which is retired.`,
          column,
        });
        continue;
      }
      if (totalled.has(column)) {
        errors.push({
          code: "DUPLICATE_TOTAL",
          message: `Column '${column}' has more than one total; a table keeps one total per column.`,
          column,
        });
        continue;
      }
      totalled.add(column);
      totals.push(raw as unknown as TotalDef); // checked above
    }
  }

  const maxRows = input["maxRows"];
  if (
    maxRows !== undefined &&
    (typeof maxRows !== "number" ||
      !Number.isInteger(maxRows) ||
      maxRows < 1 ||
      maxRows > MAX_ROWS)
  ) {
    errors.push({
      code: "BAD_MAX_ROWS",
      message: `maxRows must be a whole number from 1 to ${MAX_ROWS}.`,
    });
  }

  if (errors.length > 0) return { ok: false, errors };
  const config: LineItemsConfig = { columns, totals };
  if (typeof maxRows === "number") config.maxRows = maxRows;
  return { ok: true, config };
}
