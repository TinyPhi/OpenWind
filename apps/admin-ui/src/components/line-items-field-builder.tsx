import type React from "react";
import { useTranslation } from "react-i18next";
import {
  AGGREGATES,
  COLUMN_TYPES,
  MAX_COLUMNS,
  MAX_ROWS,
  isNumeric,
  type Aggregate,
  type ColumnType,
  type Sensitivity,
} from "@platform/line-items";
import { ColumnSensitivityControl } from "./column-sensitivity-control.js";
import {
  addColumn,
  addTotal,
  computeText,
  moveColumn,
  ref,
  refTarget,
  removeColumn,
  removeTotal,
  setColumn,
  setCompute,
  setKey,
  setLabel,
  setMaxRows,
  setRetired,
  setTotal,
  setType,
  type Draft,
  type DraftColumn,
  type DraftError,
  type DraftErrors,
} from "../lib/line-items-builder.js";

/**
 * Where an admin defines the columns and totals of a line-items field (docs/specs/line-items-field.md
 * R1, R16; ADR-026). It is controlled: it shows a draft (`../lib/line-items-builder.ts`) and hands back
 * the next draft for every edit, so the stored definition it describes is `configFromDraft(draft)`.
 *
 * Each column is a stacked card, not a row of a wide table, so it fits a phone: labelled controls at
 * least 44px high that wrap to the width available. A saved column's key and type are locked with the
 * reason shown, and it is retired, not removed, because records may hold values in it (R16). Nothing
 * mounts it yet: the entity-type page and the workflow page's field panel do that in the next change.
 */
export interface LineItemsFieldBuilderProps {
  draft: Draft;
  onChange: (draft: Draft) => void;
  /** From `validateDraft`, `storedConfigErrors` or `placeServerErrors`; one list per column, in the draft's order. */
  errors?: DraftErrors | undefined;
  /** The table's own sensitivity, for each column control's note. */
  tableSensitivity?: Sensitivity | undefined;
  disabled?: boolean;
  /** Prefix for element ids, so two builders on one page do not share ids. */
  idPrefix?: string;
}

function typeOf(raw: string): ColumnType | undefined {
  return COLUMN_TYPES.find((type) => type === raw);
}

function aggregateOf(raw: string): Aggregate | undefined {
  return AGGREGATES.find((aggregate) => aggregate === raw);
}

function ErrorList({
  errors,
}: {
  errors: readonly DraftError[];
}): React.ReactElement | null {
  if (errors.length === 0) return null;
  return (
    <ul className="line-items-list" aria-live="polite">
      {errors.map((error, i) => (
        <li key={`${error.code}-${i}`} className="line-items-error">
          {error.message}
        </li>
      ))}
    </ul>
  );
}

interface ColumnCardProps {
  draft: Draft;
  column: DraftColumn;
  index: number;
  errors: readonly DraftError[];
  tableSensitivity: Sensitivity | undefined;
  disabled: boolean;
  id: string;
  onChange: (draft: Draft) => void;
}

function ColumnCard({
  draft,
  column,
  index,
  errors,
  tableSensitivity,
  disabled,
  id,
  onChange,
}: ColumnCardProps): React.ReactElement {
  const { t } = useTranslation();
  const name =
    column.label.trim() !== ""
      ? column.label
      : t("lineItems.builder.untitled", { n: index + 1 });
  const hasTotal = draft.totals.some(
    (total) => total.column === ref(column.uid),
  );
  const numeric = isNumeric(column.type);
  const last = draft.columns.length - 1;

  return (
    <fieldset
      className="line-items-row"
      data-testid="line-items-builder-column"
    >
      <legend className="line-items-row-title">
        {name}
        {column.retired ? ` (${t("lineItems.builder.retiredSuffix")})` : ""}
      </legend>
      <div className="line-items-fields">
        <div className="line-items-builder-field">
          <label className="form-label" htmlFor={`${id}-label`}>
            {t("lineItems.builder.label")}
          </label>
          <input
            id={`${id}-label`}
            type="text"
            className="form-input"
            value={column.label}
            disabled={disabled}
            onChange={(e) =>
              onChange(setLabel(draft, column.uid, e.target.value))
            }
          />
        </div>
        <div className="line-items-builder-field">
          <label className="form-label" htmlFor={`${id}-key`}>
            {t("lineItems.builder.key")}
          </label>
          <input
            id={`${id}-key`}
            type="text"
            className="form-input"
            value={column.key}
            disabled={disabled || column.saved}
            aria-describedby={`${id}-key-hint`}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            onChange={(e) =>
              onChange(setKey(draft, column.uid, e.target.value))
            }
          />
          <p id={`${id}-key-hint`} className="form-hint">
            {column.saved
              ? t("lineItems.builder.keyHintSaved")
              : t("lineItems.builder.keyHintNew")}
          </p>
        </div>
        <div className="line-items-builder-field">
          <label className="form-label" htmlFor={`${id}-type`}>
            {t("lineItems.builder.type")}
          </label>
          <select
            id={`${id}-type`}
            className="form-input"
            value={column.type}
            disabled={disabled || column.saved}
            aria-describedby={column.saved ? `${id}-type-hint` : undefined}
            onChange={(e) => {
              const type = typeOf(e.target.value);
              if (type !== undefined)
                onChange(setType(draft, column.uid, type));
            }}
          >
            {COLUMN_TYPES.map((type) => (
              <option key={type} value={type}>
                {t(`lineItems.builder.types.${type}`)}
              </option>
            ))}
          </select>
          {column.saved ? (
            <p id={`${id}-type-hint`} className="form-hint">
              {t("lineItems.builder.typeHintSaved")}
            </p>
          ) : null}
        </div>
        <div className="line-items-builder-field">
          <label
            className="line-items-builder-check"
            htmlFor={`${id}-required`}
          >
            <input
              id={`${id}-required`}
              type="checkbox"
              checked={column.required}
              disabled={disabled}
              onChange={(e) =>
                onChange(
                  setColumn(draft, column.uid, { required: e.target.checked }),
                )
              }
            />
            <span>{t("lineItems.builder.required")}</span>
          </label>
        </div>
        {column.type === "enum" ? (
          <div className="line-items-builder-field line-items-builder-wide">
            <label className="form-label" htmlFor={`${id}-options`}>
              {t("lineItems.builder.options")}
            </label>
            <textarea
              id={`${id}-options`}
              className="form-input line-items-builder-textarea"
              value={column.options.join("\n")}
              disabled={disabled}
              onChange={(e) =>
                onChange(
                  setColumn(draft, column.uid, {
                    options: e.target.value.split("\n"),
                  }),
                )
              }
            />
          </div>
        ) : null}
        {numeric ? (
          <>
            <div className="line-items-builder-field">
              <label className="form-label" htmlFor={`${id}-min`}>
                {t("lineItems.builder.min")}
              </label>
              <input
                id={`${id}-min`}
                type="text"
                inputMode="decimal"
                className="form-input"
                value={column.min}
                disabled={disabled}
                onChange={(e) =>
                  onChange(
                    setColumn(draft, column.uid, { min: e.target.value }),
                  )
                }
              />
            </div>
            <div className="line-items-builder-field">
              <label className="form-label" htmlFor={`${id}-max`}>
                {t("lineItems.builder.max")}
              </label>
              <input
                id={`${id}-max`}
                type="text"
                inputMode="decimal"
                className="form-input"
                value={column.max}
                disabled={disabled}
                onChange={(e) =>
                  onChange(
                    setColumn(draft, column.uid, { max: e.target.value }),
                  )
                }
              />
            </div>
            <div className="line-items-builder-field">
              <label className="form-label" htmlFor={`${id}-decimals`}>
                {t("lineItems.builder.decimals")}
              </label>
              <input
                id={`${id}-decimals`}
                type="text"
                inputMode="numeric"
                className="form-input"
                value={column.decimals}
                disabled={disabled}
                onChange={(e) =>
                  onChange(
                    setColumn(draft, column.uid, { decimals: e.target.value }),
                  )
                }
              />
            </div>
            <div className="line-items-builder-field line-items-builder-wide">
              <label className="form-label" htmlFor={`${id}-compute`}>
                {t("lineItems.builder.compute")}
              </label>
              <input
                id={`${id}-compute`}
                type="text"
                className="form-input"
                value={computeText(draft, column.uid)}
                disabled={disabled}
                aria-describedby={`${id}-compute-hint`}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                onChange={(e) =>
                  onChange(setCompute(draft, column.uid, e.target.value))
                }
              />
              <p id={`${id}-compute-hint`} className="form-hint">
                {t("lineItems.builder.computeHint")}
              </p>
            </div>
          </>
        ) : null}
        <div className="line-items-builder-wide">
          <ColumnSensitivityControl
            value={column.sensitivity}
            onChange={(sensitivity) =>
              onChange(setColumn(draft, column.uid, { sensitivity }))
            }
            tableSensitivity={tableSensitivity}
            disabled={disabled}
            idPrefix={`${id}-sensitivity`}
          />
        </div>
      </div>
      <div className="line-items-row-actions">
        <button
          type="button"
          className="btn btn-secondary line-items-button"
          disabled={disabled || index === 0}
          aria-label={t("lineItems.builder.moveUp", { label: name })}
          onClick={() => onChange(moveColumn(draft, column.uid, -1))}
        >
          ↑
        </button>
        <button
          type="button"
          className="btn btn-secondary line-items-button"
          disabled={disabled || index === last}
          aria-label={t("lineItems.builder.moveDown", { label: name })}
          onClick={() => onChange(moveColumn(draft, column.uid, 1))}
        >
          ↓
        </button>
        {column.saved ? (
          <button
            type="button"
            className="btn btn-secondary line-items-button"
            disabled={disabled}
            onClick={() =>
              onChange(setRetired(draft, column.uid, !column.retired))
            }
          >
            {column.retired
              ? t("lineItems.builder.restore")
              : t("lineItems.builder.retire")}
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-secondary line-items-button"
            disabled={disabled}
            onClick={() => onChange(removeColumn(draft, column.uid))}
          >
            {t("lineItems.builder.remove")}
          </button>
        )}
      </div>
      {column.saved ? (
        <p className="line-items-hint">{t("lineItems.builder.savedNote")}</p>
      ) : null}
      {column.saved && !column.retired && hasTotal ? (
        <p
          className="line-items-hint"
          data-testid="line-items-builder-retire-note"
        >
          {t("lineItems.builder.retireDropsTotal")}
        </p>
      ) : null}
      {column.retired ? (
        <p
          className="line-items-hint"
          data-testid="line-items-builder-retired-note"
        >
          {t("lineItems.builder.retiredNote")}
        </p>
      ) : null}
      <ErrorList errors={errors} />
    </fieldset>
  );
}

export function LineItemsFieldBuilder({
  draft,
  onChange,
  errors,
  tableSensitivity,
  disabled = false,
  idPrefix = "line-items-builder",
}: LineItemsFieldBuilderProps): React.ReactElement {
  const { t } = useTranslation();
  const atLimit = draft.columns.length >= MAX_COLUMNS;
  const nothingToTotal = addTotal(draft) === draft;

  return (
    <div className="line-items-builder" data-testid="line-items-builder">
      <ErrorList errors={errors?.table ?? []} />
      <section
        className="line-items-builder-section"
        aria-labelledby={`${idPrefix}-columns`}
      >
        <h4 id={`${idPrefix}-columns`} className="line-items-builder-heading">
          {t("lineItems.builder.columns")}
        </h4>
        <ol className="line-items-list">
          {draft.columns.map((column, index) => (
            <li key={column.uid}>
              <ColumnCard
                draft={draft}
                column={column}
                index={index}
                errors={errors?.columns[index] ?? []}
                tableSensitivity={tableSensitivity}
                disabled={disabled}
                id={`${idPrefix}-${column.uid}`}
                onChange={onChange}
              />
            </li>
          ))}
        </ol>
        <div className="line-items-add">
          <button
            type="button"
            className="btn btn-secondary line-items-button"
            disabled={disabled || atLimit}
            onClick={() => onChange(addColumn(draft))}
          >
            {t("lineItems.builder.addColumn")}
          </button>
          <span className="line-items-hint">
            {t("lineItems.builder.columnCount", {
              count: draft.columns.length,
              max: MAX_COLUMNS,
            })}
          </span>
        </div>
      </section>
      <section
        className="line-items-builder-section"
        aria-labelledby={`${idPrefix}-totals`}
      >
        <h4 id={`${idPrefix}-totals`} className="line-items-builder-heading">
          {t("lineItems.builder.totals")}
        </h4>
        {draft.totals.length === 0 ? (
          <p className="line-items-empty">{t("lineItems.builder.noTotals")}</p>
        ) : (
          <ol className="line-items-list">
            {draft.totals.map((total, index) => {
              const totalId = `${idPrefix}-total-${index}`;
              const target = refTarget(total.column) ?? "";
              return (
                <li key={index}>
                  <fieldset
                    className="line-items-row"
                    data-testid="line-items-builder-total"
                  >
                    <legend className="line-items-row-title">
                      {t("lineItems.builder.totalNumber", { n: index + 1 })}
                    </legend>
                    <div className="line-items-fields">
                      <div className="line-items-builder-field">
                        <label
                          className="form-label"
                          htmlFor={`${totalId}-column`}
                        >
                          {t("lineItems.builder.totalColumn")}
                        </label>
                        <select
                          id={`${totalId}-column`}
                          className="form-input"
                          value={target}
                          disabled={disabled}
                          onChange={(e) =>
                            onChange(
                              setTotal(draft, index, {
                                column: ref(e.target.value),
                              }),
                            )
                          }
                        >
                          <option value="" disabled>
                            {total.column !== "" && target === ""
                              ? total.column
                              : t("lineItems.builder.chooseColumn")}
                          </option>
                          {draft.columns
                            .filter((c) => !c.retired)
                            .map((c) => (
                              <option key={c.uid} value={c.uid}>
                                {c.label.trim() !== "" ? c.label : c.key}
                              </option>
                            ))}
                        </select>
                      </div>
                      <div className="line-items-builder-field">
                        <label
                          className="form-label"
                          htmlFor={`${totalId}-aggregate`}
                        >
                          {t("lineItems.builder.aggregate")}
                        </label>
                        <select
                          id={`${totalId}-aggregate`}
                          className="form-input"
                          value={total.aggregate}
                          disabled={disabled}
                          onChange={(e) => {
                            const aggregate = aggregateOf(e.target.value);
                            if (aggregate !== undefined) {
                              onChange(setTotal(draft, index, { aggregate }));
                            }
                          }}
                        >
                          {AGGREGATES.map((aggregate) => (
                            <option key={aggregate} value={aggregate}>
                              {t(`lineItems.builder.aggregates.${aggregate}`)}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="line-items-builder-field">
                        <label
                          className="form-label"
                          htmlFor={`${totalId}-label`}
                        >
                          {t("lineItems.builder.totalLabel")}
                        </label>
                        <input
                          id={`${totalId}-label`}
                          type="text"
                          className="form-input"
                          value={total.label}
                          disabled={disabled}
                          onChange={(e) =>
                            onChange(
                              setTotal(draft, index, { label: e.target.value }),
                            )
                          }
                        />
                      </div>
                    </div>
                    <div className="line-items-row-actions">
                      <button
                        type="button"
                        className="btn btn-secondary line-items-button"
                        disabled={disabled}
                        onClick={() => onChange(removeTotal(draft, index))}
                      >
                        {t("lineItems.builder.removeTotal")}
                      </button>
                    </div>
                  </fieldset>
                </li>
              );
            })}
          </ol>
        )}
        <div className="line-items-add">
          <button
            type="button"
            className="btn btn-secondary line-items-button"
            disabled={disabled || nothingToTotal}
            onClick={() => onChange(addTotal(draft))}
          >
            {t("lineItems.builder.addTotal")}
          </button>
        </div>
      </section>
      <div className="line-items-builder-field">
        <label className="form-label" htmlFor={`${idPrefix}-max-rows`}>
          {t("lineItems.builder.maxRows")}
        </label>
        <input
          id={`${idPrefix}-max-rows`}
          type="text"
          inputMode="numeric"
          className="form-input"
          value={draft.maxRows}
          disabled={disabled}
          aria-describedby={`${idPrefix}-max-rows-hint`}
          onChange={(e) => onChange(setMaxRows(draft, e.target.value))}
        />
        <p id={`${idPrefix}-max-rows-hint`} className="form-hint">
          {t("lineItems.builder.maxRowsHint", { max: MAX_ROWS })}
        </p>
      </div>
    </div>
  );
}
