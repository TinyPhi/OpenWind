import React from "react";
import { useTranslation } from "react-i18next";
import {
  computeTable,
  maxRowsOf,
  type LineItemsConfig,
  type RowError,
  type StoredRow,
} from "@platform/line-items";
import {
  columnOf,
  formatCellValue,
  formatNumber,
  totalDecimals,
  visibleColumns,
} from "../lib/line-items-format.js";

/**
 * The row editor of the line-items field (ADR-026, docs/specs/line-items-field.md R4, R17).
 *
 * The rows are the stored ones, with the server's `id` kept on a row that has one; a row with no
 * `id` is new. Computed columns are shown, never typed, and the totals footer is computed by the
 * same package the API uses, so what is shown while editing is what the server returns after
 * saving. A row is a card of labelled inputs that wraps to the width it has, so nothing scrolls
 * sideways at 390px and every control is at least 44px high. Which errors to show is the caller's
 * choice (the server's, or `validateRows` at submit).
 */
export interface LineItemsEditorProps {
  config: LineItemsConfig;
  rows: StoredRow[];
  onChange: (rows: StoredRow[]) => void;
  errors?: RowError[];
  disabled?: boolean;
  /** Prefix for element ids, so two editors on one page do not share ids. */
  idPrefix?: string;
}

function setCell(row: StoredRow, key: string, raw: string): StoredRow {
  const next: StoredRow = { ...row };
  if (raw === "") delete next[key];
  else next[key] = raw;
  return next;
}

export function LineItemsEditor({
  config,
  rows,
  onChange,
  errors = [],
  disabled = false,
  idPrefix = "line-items",
}: LineItemsEditorProps): React.ReactElement {
  const { t, i18n } = useTranslation();
  const columns = visibleColumns(config);
  const limit = maxRowsOf(config);
  const table = computeTable(config, rows);
  const atLimit = rows.length >= limit;

  const errorsAt = (row: number, column?: string): RowError[] =>
    errors.filter((e) => e.row === row && e.column === column);
  const tableErrors = errors.filter((e) => e.row === -1);

  const update = (index: number, row: StoredRow): void =>
    onChange(rows.map((r, i) => (i === index ? row : r)));
  const remove = (index: number): void =>
    onChange(rows.filter((_, i) => i !== index));
  const move = (index: number, by: -1 | 1): void => {
    const to = index + by;
    if (to < 0 || to >= rows.length) return;
    const next = rows.slice();
    const [moved] = next.splice(index, 1);
    if (moved !== undefined) next.splice(to, 0, moved);
    onChange(next);
  };

  return (
    <div className="line-items" data-testid="line-items-editor">
      {tableErrors.map((e, i) => (
        <p key={i} role="alert" className="line-items-error">
          {e.message}
        </p>
      ))}
      {rows.length === 0 && (
        <p className="line-items-empty">{t("lineItems.empty")}</p>
      )}
      {rows.map((row, index) => {
        const computedRow = table.rows[index] ?? {};
        const n = index + 1;
        return (
          <fieldset
            key={typeof row["id"] === "string" ? row["id"] : `new-${index}`}
            className="line-items-row"
            disabled={disabled}
          >
            <legend className="line-items-row-title">
              {t("lineItems.rowHeading", { n })}
            </legend>
            <div className="line-items-fields">
              {columns.map((column) => {
                const id = `${idPrefix}-${index}-${column.key}`;
                const cellErrors = errorsAt(index, column.key);
                const computed = column.compute !== undefined;
                const raw = row[column.key];
                const text =
                  typeof raw === "string" || typeof raw === "number"
                    ? String(raw)
                    : "";
                return (
                  <div key={column.key} className="line-items-field">
                    <label className="form-label" htmlFor={id}>
                      {column.label}
                      {column.required === true && !computed ? " *" : ""}
                    </label>
                    {computed ? (
                      <output
                        id={id}
                        className="line-items-computed"
                        aria-label={`${column.label} (${t("lineItems.calculated")})`}
                      >
                        {formatCellValue(
                          column,
                          computedRow[column.key],
                          i18n.language,
                        )}
                      </output>
                    ) : column.type === "enum" ? (
                      <select
                        id={id}
                        className="form-input line-items-input"
                        value={text}
                        aria-invalid={cellErrors.length > 0}
                        onChange={(e) =>
                          update(
                            index,
                            setCell(row, column.key, e.target.value),
                          )
                        }
                      >
                        <option value="">{t("lineItems.choose")}</option>
                        {(column.options ?? []).map((o) => (
                          <option key={o} value={o}>
                            {o}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        id={id}
                        className="form-input line-items-input"
                        type={column.type === "date" ? "date" : "text"}
                        inputMode={
                          column.type === "number" || column.type === "currency"
                            ? "decimal"
                            : undefined
                        }
                        value={text}
                        aria-invalid={cellErrors.length > 0}
                        aria-describedby={
                          cellErrors.length > 0 ? `${id}-error` : undefined
                        }
                        onChange={(e) =>
                          update(
                            index,
                            setCell(row, column.key, e.target.value),
                          )
                        }
                      />
                    )}
                    {cellErrors.map((e, i) => (
                      <p
                        key={i}
                        id={i === 0 ? `${id}-error` : undefined}
                        role="alert"
                        className="line-items-error"
                      >
                        {e.message}
                      </p>
                    ))}
                  </div>
                );
              })}
            </div>
            {errorsAt(index).map((e, i) => (
              <p key={i} role="alert" className="line-items-error">
                {e.message}
              </p>
            ))}
            {!disabled && (
              <div className="line-items-row-actions">
                <button
                  type="button"
                  className="btn btn-secondary line-items-button"
                  disabled={index === 0}
                  aria-label={t("lineItems.moveUp", { n })}
                  onClick={() => move(index, -1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="btn btn-secondary line-items-button"
                  disabled={index === rows.length - 1}
                  aria-label={t("lineItems.moveDown", { n })}
                  onClick={() => move(index, 1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  className="btn btn-secondary line-items-button"
                  aria-label={t("lineItems.removeRow", { n })}
                  onClick={() => remove(index)}
                >
                  {t("lineItems.remove")}
                </button>
              </div>
            )}
          </fieldset>
        );
      })}
      {!disabled && (
        <div className="line-items-add">
          <button
            type="button"
            className="btn btn-secondary line-items-button"
            disabled={atLimit}
            onClick={() => onChange([...rows, {}])}
          >
            {t("lineItems.addRow")}
          </button>
          {atLimit && (
            <span className="line-items-hint">
              {t("lineItems.tableLimit", { max: limit })}
            </span>
          )}
        </div>
      )}
      {config.totals.length > 0 && (
        <dl className="line-items-totals" aria-label={t("lineItems.totals")}>
          <div className="line-items-total">
            <dt>{t("lineItems.rowCount")}</dt>
            <dd>{table.rowCount}</dd>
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
                    table.totals[total.column] ?? null,
                    totalDecimals(config, total),
                    i18n.language,
                  )}
                </dd>
              </div>
            );
          })}
        </dl>
      )}
    </div>
  );
}
