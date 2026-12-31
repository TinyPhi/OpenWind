import type React from "react";
import { describe, it, expect, vi, afterEach, type Mock } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import i18next from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { SENSITIVITY_LEVELS, type Sensitivity } from "@platform/line-items";
import en from "../locales/en/common.json";
import indexCss from "../index.css?inline";
import { ColumnSensitivityControl } from "./column-sensitivity-control.js";

const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({
  lng: "en",
  resources: { en: { translation: en } },
  interpolation: { escapeValue: false },
});

function renderControl(
  props: Partial<React.ComponentProps<typeof ColumnSensitivityControl>> = {},
): {
  onChange: Mock<(value: Sensitivity | undefined) => void>;
  select: HTMLSelectElement;
} {
  const onChange = vi.fn<(value: Sensitivity | undefined) => void>();
  render(
    <I18nextProvider i18n={i18n}>
      <ColumnSensitivityControl
        value={undefined}
        onChange={onChange}
        {...props}
      />
    </I18nextProvider>,
  );
  return {
    onChange,
    // the label is the control's accessible name; a select element is what it labels
    select: screen.getByLabelText<HTMLSelectElement>("Sensitivity"),
  };
}

afterEach(cleanup);

describe("ColumnSensitivityControl (#1259 R6)", () => {
  it("defaults to 'Same as the table' and offers the four levels after it", () => {
    const { select } = renderControl();
    expect(select.value).toBe("");
    const options = within(select)
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(options).toEqual([
      "Same as the table",
      "Public",
      "Internal",
      "Personal data",
      "Financial",
    ]);
  });

  it("offers exactly the levels the package defines, in its order", () => {
    const { select } = renderControl();
    const values = within(select)
      .getAllByRole("option")
      .map((o) => o.getAttribute("value"));
    expect(values).toEqual(["", ...SENSITIVITY_LEVELS]);
  });

  it("reports each level that is chosen", () => {
    for (const level of SENSITIVITY_LEVELS) {
      const { onChange, select } = renderControl();
      fireEvent.change(select, { target: { value: level } });
      expect(onChange.mock.calls).toEqual([[level]]);
      cleanup();
    }
  });

  it("reports undefined, not an empty string, when 'Same as the table' is chosen again", () => {
    const { onChange, select } = renderControl({ value: "pii" });
    expect(select.value).toBe("pii");
    fireEvent.change(select, { target: { value: "" } });
    expect(onChange.mock.calls).toEqual([[undefined]]);
  });

  it("never reports a value that is not one of the four levels", () => {
    const { onChange, select } = renderControl();
    fireEvent.change(select, { target: { value: "secret" } });
    for (const call of onChange.mock.calls) {
      expect(
        call[0] === undefined || SENSITIVITY_LEVELS.includes(call[0]),
      ).toBe(true);
    }
  });

  it("can be disabled", () => {
    const { select } = renderControl({ disabled: true });
    expect(select.disabled).toBe(true);
  });

  it("gives two controls on one page their own ids", () => {
    render(
      <I18nextProvider i18n={i18n}>
        <ColumnSensitivityControl
          value={undefined}
          onChange={() => undefined}
          idPrefix="a"
        />
        <ColumnSensitivityControl
          value={undefined}
          onChange={() => undefined}
          idPrefix="b"
        />
      </I18nextProvider>,
    );
    const ids = screen
      .getAllByLabelText("Sensitivity")
      .map((el) => el.getAttribute("id"));
    expect(new Set(ids).size).toBe(2);
  });
});

describe("the hint (#1259 R6)", () => {
  it("says what the level does and what it does not do, and is read with the select", () => {
    const { select } = renderControl();
    const hintId = select.getAttribute("aria-describedby");
    expect(hintId).toBeTruthy();
    const hint = document.getElementById(hintId ?? "");
    const text = hint?.textContent ?? "";
    expect(text).toContain("redacted in the audit and in partner reads");
    expect(text).toContain("calculated column that uses it");
    expect(text).toContain("Search still finds its text");
    expect(text).toContain("erasure does not remove it");
  });

  it("has no note about the table when the table has no level of its own that redacts", () => {
    for (const tableSensitivity of [undefined, "public", "internal"] as const) {
      renderControl({ tableSensitivity });
      expect(screen.queryByTestId("column-sensitivity-table-note")).toBeNull();
      cleanup();
    }
  });

  it("says every column is redacted when the table is personal or financial", () => {
    renderControl({ tableSensitivity: "pii" });
    expect(
      screen.getByTestId("column-sensitivity-table-note").textContent,
    ).toBe(
      "The table is marked “Personal data”, so every column is redacted whatever you choose here.",
    );
    cleanup();
    renderControl({ tableSensitivity: "financial", value: "public" });
    expect(
      screen.getByTestId("column-sensitivity-table-note").textContent,
    ).toContain("The table is marked “Financial”");
  });
});

describe("the phone layout (#1259 R6)", () => {
  it("sets a 44px touch target and the full width on the select in the stylesheet", () => {
    expect(indexCss.length).toBeGreaterThan(1000);
    const rule = indexCss
      .split("}")
      .map((block) => block.split("{"))
      .find(
        ([selectors]) =>
          selectors
            ?.split(",")
            .map((s) => s.trim())
            .includes(".column-sensitivity-select") ?? false,
      );
    const body = rule?.[1] ?? "";
    expect(body).toMatch(/min-height:\s*44px/);
    expect(body).toMatch(/width:\s*100%/);
  });

  it("lets the hint wrap instead of widening the page", () => {
    expect(indexCss).toMatch(
      /\.column-sensitivity \.form-hint\s*\{[^}]*overflow-wrap:\s*anywhere/,
    );
  });
});
