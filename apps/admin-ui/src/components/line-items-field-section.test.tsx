import React from "react";
import { describe, it, expect, afterEach } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import i18next from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import en from "../locales/en/common.json";
import { configFromDraft } from "../lib/line-items-builder.js";
import {
  emptyLineItemsForm,
  lineItemsFormFromField,
  lineItemsRequest,
  type LineItemsForm,
} from "../lib/line-items-field-form.js";
import { LineItemsFieldSection } from "./line-items-field-section.js";

const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({
  lng: "en",
  resources: { en: { translation: en } },
  interpolation: { escapeValue: false },
});

function Stateful({
  initial,
  seen,
  disabled,
}: {
  initial: LineItemsForm;
  seen: { form: LineItemsForm };
  disabled?: boolean;
}): React.ReactElement {
  const [form, setForm] = React.useState(initial);
  return (
    <LineItemsFieldSection
      form={form}
      disabled={disabled ?? false}
      onChange={(next) => {
        seen.form = next;
        setForm(next);
      }}
    />
  );
}

function renderSection(
  initial: LineItemsForm,
  disabled?: boolean,
): { form: () => LineItemsForm } {
  const seen = { form: initial };
  render(
    <I18nextProvider i18n={i18n}>
      <Stateful
        initial={initial}
        seen={seen}
        {...(disabled ? { disabled } : {})}
      />
    </I18nextProvider>,
  );
  return { form: () => seen.form };
}

afterEach(cleanup);

describe("LineItemsFieldSection (#1259 T8)", () => {
  it("shows the table's sensitivity above the builder, at internal for a new field", () => {
    renderSection(emptyLineItemsForm());
    const select = screen.getByLabelText<HTMLSelectElement>(
      "Sensitivity of the table",
    );
    expect(select.value).toBe("internal");
    expect(
      within(select)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Public", "Internal", "Personal data", "Financial"]);
    expect(
      screen.getByText(
        /redacts every column in the audit trail and in partner reads/,
      ),
    ).toBeTruthy();
    const section = screen.getByTestId("line-items-field-section");
    expect(section.firstElementChild?.contains(select)).toBe(true);
    expect(
      within(section).getAllByTestId("line-items-builder-column"),
    ).toHaveLength(1);
  });

  it("changes the table's level without touching the draft", () => {
    const initial = emptyLineItemsForm();
    const h = renderSection(initial);
    fireEvent.change(screen.getByLabelText("Sensitivity of the table"), {
      target: { value: "pii" },
    });
    expect(h.form().sensitivity).toBe("pii");
    expect(h.form().draft).toBe(initial.draft);
  });

  it("hands the builder's edits back as the form's draft, and clears the errors", () => {
    const refused = lineItemsRequest(emptyLineItemsForm());
    if (refused.ok) throw new Error("expected a refusal");
    const h = renderSection(refused.form);
    expect(
      document.querySelectorAll(".line-items-error").length,
    ).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText("Label"), {
      target: { value: "Qty" },
    });
    expect(configFromDraft(h.form().draft)).toMatchObject({
      columns: [{ key: "qty", label: "Qty" }],
    });
    expect(h.form().errors).toBeUndefined();
    expect(document.querySelectorAll(".line-items-error")).toHaveLength(0);
  });

  it("tells each column the table's level, so a personal or financial table says it redacts them all", () => {
    renderSection(
      lineItemsFormFromField({
        config: {
          columns: [
            { key: "a", label: "A", type: "text" },
            { key: "b", label: "B", type: "text" },
          ],
        },
        sensitivity: "financial",
      }),
    );
    expect(screen.getAllByTestId("column-sensitivity-table-note")).toHaveLength(
      2,
    );
    fireEvent.change(screen.getByLabelText("Sensitivity of the table"), {
      target: { value: "internal" },
    });
    expect(
      screen.queryAllByTestId("column-sensitivity-table-note"),
    ).toHaveLength(0);
  });

  it("turns everything off when disabled", () => {
    renderSection(emptyLineItemsForm(), true);
    const live = Array.from(
      document.querySelectorAll<HTMLInputElement>(
        "input, select, textarea, button",
      ),
    ).filter((el) => !el.disabled);
    expect(live).toEqual([]);
  });

  it("keeps the two dialogs' ids apart through the prefix", () => {
    render(
      <I18nextProvider i18n={i18n}>
        <LineItemsFieldSection
          form={emptyLineItemsForm()}
          onChange={() => undefined}
          idPrefix="one"
        />
        <LineItemsFieldSection
          form={emptyLineItemsForm()}
          onChange={() => undefined}
          idPrefix="two"
        />
      </I18nextProvider>,
    );
    const ids = Array.from(document.querySelectorAll("[id]")).map(
      (el) => el.id,
    );
    expect(new Set(ids).size).toBe(ids.length);
  });
});
