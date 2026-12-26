import {
  columnDecimals,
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

/** What a column shows for a cell value; a computed cell is a number or null. */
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
