import type React from "react";
import { useTranslation } from "react-i18next";
import type { LineItemsConfig } from "@platform/line-items";
import {
  columnOf,
  formatCellValue,
  formatNumber,
  sameAmount,
  totalDecimals,
  visibleColumns,
  withExactValues,
} from "../lib/line-items-format.js";

/**
 * The read-only table of the record page (docs/specs/line-items-field.md R5): the read shape the
 * API returns (`rows` with computed cells, `rowCount`, `totals`), as cards that wrap to the width
 * they have. `prefilled` is a stored amount that came from the total: when the total has since
 * moved, both are shown with a plain hint (R6).
 */
export interface LineItemsReadValue {
  rev?: number;
  rows?: Array<Record<string, unknown>>;
  rowCount?: number;
  totals?: Record<string, number | null>;
}

export interface LineItemsViewProps {
  config: LineItemsConfig;
  value: LineItemsReadValue | null | undefined;
  /** A stored amount that was filled from a total, to compare with that total's live value. */
  prefilled?: { stored: number | string; total: string };
}

export function LineItemsView({
  config,
  value,
  prefilled,
}: LineItemsViewProps): React.ReactElement {
  const { t, i18n } = useTranslation();
  const columns = visibleColumns(config);
  const { rows, totals } = withExactValues(
    config,
    value?.rows ?? [],
    value?.totals ?? {},
  );

  // The hint is for a stored amount that no longer equals the live total it was filled from.
  const liveTotal = prefilled ? totals[prefilled.total] : undefined;
  const decimals = prefilled
    ? totalDecimals(config, { column: prefilled.total, aggregate: "sum" })
    : 2;
  const hint =
    prefilled !== undefined &&
    liveTotal !== undefined &&
    liveTotal !== null &&
    !sameAmount(liveTotal, prefilled.stored)
      ? {
          stored: formatNumber(prefilled.stored, decimals, i18n.language),
          total: formatNumber(liveTotal, decimals, i18n.language),
        }
      : null;

  return (
    <div className="line-items" data-testid="line-items-view">
      {rows.length === 0 ? (
        <p className="line-items-empty">{t("lineItems.empty")}</p>
      ) : (
        <ul className="line-items-list">
          {rows.map((row, index) => (
            <li
              key={typeof row["id"] === "string" ? row["id"] : `row-${index}`}
              className="line-items-row"
            >
              <p className="line-items-row-title">
                {t("lineItems.rowHeading", { n: index + 1 })}
              </p>
              <dl className="line-items-fields">
                {columns.map((column) => (
                  <div key={column.key} className="line-items-field">
                    <dt className="form-label">{column.label}</dt>
                    <dd>
                      {formatCellValue(column, row[column.key], i18n.language)}
                    </dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
      )}
      {config.totals.length > 0 && (
        <dl className="line-items-totals" aria-label={t("lineItems.totals")}>
          <div className="line-items-total">
            <dt>{t("lineItems.rowCount")}</dt>
            <dd>{value?.rowCount ?? rows.length}</dd>
          </div>
          {config.totals.map((total) => {
            const column = columnOf(config, total.column);
            const label =
              total.label ??
              t(`lineItems.aggregate.${total.aggregate}`, {
                column: column?.label ?? total.column,
              });
            return (
              <div
                key={`${total.aggregate}-${total.column}`}
                className="line-items-total"
              >
                <dt>{label}</dt>
                <dd>
                  {formatNumber(
                    totals[total.column] ?? null,
                    totalDecimals(config, total),
                    i18n.language,
                  )}
                </dd>
              </div>
            );
          })}
        </dl>
      )}
      {hint && (
        <p role="note" className="line-items-hint">
          {t("lineItems.differsFromTotal", hint)}
        </p>
      )}
    </div>
  );
}
