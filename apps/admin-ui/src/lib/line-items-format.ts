import {
  columnDecimals,
  compare,
  computeTable,
  parseDecimal,
  type ColumnDef,
  type LineItemsConfig,
  type TotalDef,
} from "@platform/line-items";

/**
 * A number in the viewer's locale, with the column's own number of decimals. Pass a stored decimal
 * as the text it is: a cell may hold 18 digits, and a JS number is exact only to about 15 (#1338).
 */
export function formatNumber(
  value: number | string | null | undefined,
  decimals: number,
  language: string,
): string {
  if (value === null || value === undefined || !Number.isFinite(Number(value)))
    return "—";
  const format = new Intl.NumberFormat(language, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  // format() reads decimal text exactly; the ES2022 types do not list text yet.
  return format.format(value as number);
}

/** What a column shows for a cell value; a computed cell is exact text, a number or null. */
export function formatCellValue(
  column: ColumnDef,
  value: unknown,
  language: string,
): string {
  if (column.type === "number" || column.type === "currency") {
    const blank = typeof value === "string" && value.trim() === "";
    if (value === null || value === undefined || blank) return "—";
    const n =
      typeof value === "number" || typeof value === "string"
        ? value
        : Number(value);
    return formatNumber(n, columnDecimals(column), language);
  }
  return typeof value === "string" && value !== "" ? value : "—";
}

export function visibleColumns(config: LineItemsConfig): ColumnDef[] {
  return config.columns.filter((c) => c.retired !== true);
}

export function columnOf(
  config: LineItemsConfig,
  key: string,
): ColumnDef | undefined {
  return config.columns.find((c) => c.key === key);
}

/** The decimals a total is shown with: its column's own, 0 for a count. */
export function totalDecimals(
  config: LineItemsConfig,
  total: TotalDef,
): number {
  if (total.aggregate === "count") return 0;
  const column = columnOf(config, total.column);
  return column ? columnDecimals(column) : 0;
}

/**
 * The table a read returned, with the computed cells and totals as exact text. The API sends them as
 * numbers, exact only to about 15 digits (#1338), but sends the stored cells as they are, so the
 * digits are computed again here. The server's value wins: the text is used only where it is the same
 * number, so a definition or a row this page does not have cannot put a different number on screen.
 */
export function withExactValues(
  config: LineItemsConfig,
  rows: ReadonlyArray<Record<string, unknown>>,
  totals: Readonly<Record<string, number | null>>,
): {
  rows: Array<Record<string, unknown>>;
  totals: Record<string, number | string | null>;
} {
  const { exact } = computeTable(config, rows);
  const refine = <T>(
    sent: Readonly<Record<string, T>>,
    texts: Readonly<Record<string, string | null>> = {},
  ): Record<string, T | string> => {
    const out: Record<string, T | string> = { ...sent };
    for (const [key, text] of Object.entries(texts)) {
      if (text !== null && sent[key] === Number(text)) out[key] = text;
    }
    return out;
  };
  return {
    rows: rows.map((row, i) => refine(row, exact.rows[i])),
    totals: refine(totals, exact.totals),
  };
}

/**
 * Whether two amounts are the same: to the last digit when both are text. A number has already lost
 * the digits after about the 15th, so against a number the text is compared as that same number.
 */
export function sameAmount(a: number | string, b: number | string): boolean {
  if (typeof a === "number" || typeof b === "number")
    return Number(a) === Number(b);
  // A total may be longer than the 18 digits one cell is limited to.
  const x = parseDecimal(a, Number.POSITIVE_INFINITY);
  const y = parseDecimal(b, Number.POSITIVE_INFINITY);
  return x !== null && y !== null
    ? compare(x, y) === 0
    : Number(a) === Number(b);
}
