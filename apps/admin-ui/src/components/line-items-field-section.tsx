import type React from "react";
import { useTranslation } from "react-i18next";
import { SENSITIVITY_LEVELS } from "@platform/line-items";
import { LineItemsFieldBuilder } from "./line-items-field-builder.js";
import { withDraft, type LineItemsForm } from "../lib/line-items-field-form.js";

/**
 * What the entity-type page shows for a line-items field: the table's own sensitivity (the field's
 * `sensitivity`, which every column falls back to) above the column and totals builder
 * (docs/specs/line-items-field.md T8; ADR-026 Amendment 1). The page holds the form and sends it
 * (`../lib/line-items-field-form.ts`); this only shows it.
 */
export interface LineItemsFieldSectionProps {
  form: LineItemsForm;
  onChange: (form: LineItemsForm) => void;
  disabled?: boolean;
  /** Prefix for element ids, so the add and edit dialogs never share ids. */
  idPrefix?: string;
}

export function LineItemsFieldSection({
  form,
  onChange,
  disabled = false,
  idPrefix = "line-items",
}: LineItemsFieldSectionProps): React.ReactElement {
  const { t } = useTranslation();
  const selectId = `${idPrefix}-table-sensitivity`;
  const hintId = `${selectId}-hint`;

  return (
    <div className="line-items-builder" data-testid="line-items-field-section">
      <div className="line-items-builder-field">
        <label className="form-label" htmlFor={selectId}>
          {t("lineItems.builder.tableSensitivity")}
        </label>
        <select
          id={selectId}
          className="form-input"
          value={form.sensitivity}
          disabled={disabled}
          aria-describedby={hintId}
          onChange={(e) => {
            const sensitivity = SENSITIVITY_LEVELS.find(
              (level) => level === e.target.value,
            );
            if (sensitivity !== undefined) onChange({ ...form, sensitivity });
          }}
        >
          {SENSITIVITY_LEVELS.map((level) => (
            <option key={level} value={level}>
              {t(`lineItems.sensitivity.levels.${level}`)}
            </option>
          ))}
        </select>
        <p id={hintId} className="form-hint">
          {t("lineItems.builder.tableSensitivityHint")}
        </p>
      </div>
      <LineItemsFieldBuilder
        draft={form.draft}
        onChange={(draft) => onChange(withDraft(form, draft))}
        errors={form.errors}
        tableSensitivity={form.sensitivity}
        disabled={disabled}
        idPrefix={`${idPrefix}-builder`}
      />
    </div>
  );
}
