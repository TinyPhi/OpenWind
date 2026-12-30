import type React from "react";
import { useTranslation } from "react-i18next";
import { SENSITIVITY_LEVELS, type Sensitivity } from "@platform/line-items";

/**
 * Where an admin chooses the sensitivity of one column of a line-items table (spec
 * docs/specs/line-items-column-sensitivity.md R6, ADR-026 Amendment 1). The field builder
 * (line-items-field T8) puts one in each column's settings.
 *
 * Nothing is chosen by default: an empty value means "same as the table", and the stored definition
 * then carries no `sensitivity` key. The hint says what the choice does (a personal or financial column
 * is redacted in the audit and in partner reads, and so is a calculated column that uses it) and what it
 * does not (search still finds the text, erasure does not scrub it). When the table itself is personal or
 * financial the control still works but says it cannot lower anything: every column is redacted anyway.
 * It is a labelled native select at least 44px high, so it fits a phone width without scrolling sideways.
 */
export interface ColumnSensitivityControlProps {
  /** The column's own level, or undefined for "same as the table". */
  value: Sensitivity | undefined;
  onChange: (value: Sensitivity | undefined) => void;
  /** The table's own level; a personal or financial table redacts every column whatever this says. */
  tableSensitivity?: Sensitivity | undefined;
  disabled?: boolean;
  /** Prefix for element ids, so two controls on one page do not share ids. */
  idPrefix?: string;
}

function levelOf(raw: string): Sensitivity | undefined {
  return SENSITIVITY_LEVELS.find((level) => level === raw);
}

export function ColumnSensitivityControl({
  value,
  onChange,
  tableSensitivity,
  disabled = false,
  idPrefix = "column-sensitivity",
}: ColumnSensitivityControlProps): React.ReactElement {
  const { t } = useTranslation();
  const selectId = `${idPrefix}-select`;
  const hintId = `${idPrefix}-hint`;
  const tableRedacts =
    tableSensitivity === "pii" || tableSensitivity === "financial";

  return (
    <div className="column-sensitivity">
      <label className="form-label" htmlFor={selectId}>
        {t("lineItems.sensitivity.label")}
      </label>
      <select
        id={selectId}
        className="form-input column-sensitivity-select"
        value={value ?? ""}
        disabled={disabled}
        aria-describedby={hintId}
        onChange={(e) => onChange(levelOf(e.target.value))}
      >
        <option value="">{t("lineItems.sensitivity.sameAsTable")}</option>
        {SENSITIVITY_LEVELS.map((level) => (
          <option key={level} value={level}>
            {t(`lineItems.sensitivity.levels.${level}`)}
          </option>
        ))}
      </select>
      <p id={hintId} className="form-hint">
        {t("lineItems.sensitivity.hint")}
        {tableRedacts ? (
          <>
            {" "}
            <span data-testid="column-sensitivity-table-note">
              {t("lineItems.sensitivity.tableNote", {
                level: t(`lineItems.sensitivity.levels.${tableSensitivity}`),
              })}
            </span>
          </>
        ) : null}
      </p>
    </div>
  );
}
