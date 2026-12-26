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

/**
 * A row's identity while it is on screen: the server's `id` for a stored row, a client-only id for a new
 * one (kept per row object, so an edit carries it to the row's next object). The React key and the match
 * between an error and its row use it, so a delete or a move above a new row does not lose its focus or
 * move its error to another row (#1338). The caller must hand rows back as the editor gave them, not
 * rebuilt copies: a rebuilt new row gets a fresh identity.
 */
const clientKeys = new WeakMap<object, string>();
let nextClientKey = 0;

function rowKey(row: StoredRow): string {
  if (typeof row["id"] === "string") return row["id"];
  let key = clientKeys.get(row);
  if (key === undefined) {
    key = `new-${nextClientKey++}`;
    clientKeys.set(row, key);
  }
  return key;
}

function carryKey(from: StoredRow, to: StoredRow): StoredRow {
  if (typeof from["id"] !== "string") clientKeys.set(to, rowKey(from));
  return to;
}

function setCell(row: StoredRow, key: string, raw: string): StoredRow {
  const next: StoredRow = { ...row };
  if (raw === "") delete next[key];
  else next[key] = raw;
  return carryKey(row, next);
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

  // An error names a row by its position in the list that was submitted. Bind it to that row's identity
  // when the errors arrive, so moving or deleting rows afterwards leaves each error on its own row, and an
  // error for a row that is gone is dropped. Errors recomputed on every render (validateRows) are bound
  // afresh each time, which is the same thing.
  const errorKeys = React.useMemo(
    () =>
      new Map(
        errors.map((e) => [
          e,
          e.row >= 0 && rows[e.row] !== undefined
            ? rowKey(rows[e.row] as StoredRow)
            : undefined,
        ]),
      ),
    // `rows` is read only at the moment the errors arrive, on purpose, so it is not a dependency.
    [errors],
  );
  const errorsAt = (index: number, column?: string): RowError[] => {
    const row = rows[index];
    if (row === undefined) return [];
    const key = rowKey(row);
    return errors.filter(
      (e) => e.column === column && errorKeys.get(e) === key,
    );
  };
  const tableErrors = errors.filter((e) => e.row === -1);

  const update = (index: number, row: StoredRow): void =>
    onChange(rows.map((r, i) => (i === index ? carryKey(r, row) : r)));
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
        const computedRow = table.exact.rows[index] ?? {};
        const n = index + 1;
        return (
          <fieldset
            key={rowKey(row)}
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
                    table.exact.totals[total.column] ?? null,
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
