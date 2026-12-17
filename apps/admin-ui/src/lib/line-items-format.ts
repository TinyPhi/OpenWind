import {
  columnDecimals,
  type ColumnDef,
  type LineItemsConfig,
  type TotalDef,
} from "@platform/line-items";

/** A number in the viewer's locale, with the column's own number of decimals. */
export function formatNumber(
  value: number | null | undefined,
  decimals: number,
  language: string,
): string {
  if (value === null || value === undefined || !Number.isFinite(value))
    return "—";
  return new Intl.NumberFormat(language, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value);
}

/** What a column shows for a cell value; a computed cell is a number or null. */
export function formatCellValue(
  column: ColumnDef,
  value: unknown,
  language: string,
): string {
  if (column.type === "number" || column.type === "currency") {
    const n = typeof value === "number" ? value : Number(value);
    if (value === null || value === undefined || value === "") return "—";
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
