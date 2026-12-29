import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import i18next from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { MAX_COLUMNS, type Sensitivity } from "@platform/line-items";
import en from "../locales/en/common.json";
import indexCss from "../index.css?inline";
import {
  addColumn,
  configFromDraft,
  draftFromConfig,
  emptyDraft,
  hasErrors,
  setCompute,
  setLabel,
  validateDraft,
  type Draft,
  type DraftErrors,
} from "../lib/line-items-builder.js";
import { LineItemsFieldBuilder } from "./line-items-field-builder.js";

const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({
  lng: "en",
  resources: { en: { translation: en } },
  interpolation: { escapeValue: false },
});

const STORED = {
  columns: [
    { key: "code", label: "Code", type: "text", required: true },
    { key: "qty", label: "Qty", type: "number", decimals: 0, min: 0 },
    {
      key: "unit_price",
      label: "Unit price",
      type: "currency",
      sensitivity: "financial",
    },
    {
      key: "amount",
      label: "Amount",
      type: "currency",
      compute: "qty * unit_price",
    },
    { key: "grade", label: "Grade", type: "enum", options: ["A", "B"] },
  ],
  totals: [
    { column: "qty", aggregate: "sum" },
    { column: "amount", aggregate: "sum", label: "Billed" },
  ],
  maxRows: 50,
};

interface Harness {
  /** The latest draft the builder handed back. */
  latest: () => Draft;
  config: () => Record<string, unknown>;
}

function Stateful({
  initial,
  seen,
  ...props
}: {
  initial: Draft;
  seen: { draft: Draft };
} & Partial<
  React.ComponentProps<typeof LineItemsFieldBuilder>
>): React.ReactElement {
  const [draft, setDraft] = React.useState(initial);
  return (
    <LineItemsFieldBuilder
      {...props}
      draft={draft}
      onChange={(next) => {
        seen.draft = next;
        setDraft(next);
      }}
    />
  );
}

function renderBuilder(
  initial: Draft,
  props: Partial<React.ComponentProps<typeof LineItemsFieldBuilder>> = {},
): Harness {
  const seen = { draft: initial };
  render(
    <I18nextProvider i18n={i18n}>
      <Stateful initial={initial} seen={seen} {...props} />
    </I18nextProvider>,
  );
  return {
    latest: () => seen.draft,
    config: () => configFromDraft(seen.draft),
  };
}

const cards = (): HTMLElement[] =>
  screen.getAllByTestId("line-items-builder-column");
const totalCards = (): HTMLElement[] =>
  screen.queryAllByTestId("line-items-builder-total");
const type = (el: HTMLElement, value: string): void => {
  fireEvent.change(el, { target: { value } });
};
const click = (
  name: string,
  scope: HTMLElement | Document = document,
): void => {
  const root = scope instanceof Document ? screen : within(scope);
  fireEvent.click(root.getByRole("button", { name }));
};
const columnsOf = (h: Harness): Array<Record<string, unknown>> =>
  h.config()["columns"] as Array<Record<string, unknown>>;

afterEach(cleanup);

describe("LineItemsFieldBuilder: columns (#1259 T8, R1)", () => {
  it("shows a card per column with its label, key and type", () => {
    renderBuilder(draftFromConfig(STORED));
    const all = cards();
    expect(all).toHaveLength(5);
    const labels = all.map(
      (c) => within(c).getByLabelText<HTMLInputElement>("Label").value,
    );
    expect(labels).toEqual(["Code", "Qty", "Unit price", "Amount", "Grade"]);
    const keys = all.map(
      (c) => within(c).getByLabelText<HTMLInputElement>("Key").value,
    );
    expect(keys).toEqual(["code", "qty", "unit_price", "amount", "grade"]);
    expect(
      within(all[1] as HTMLElement).getByLabelText<HTMLSelectElement>("Type")
        .value,
    ).toBe("number");
  });

  it("locks a saved column's key and type and says why, and leaves a new column's open", () => {
    renderBuilder(draftFromConfig(STORED));
    const saved = cards()[0] as HTMLElement;
    expect(within(saved).getByLabelText<HTMLInputElement>("Key").disabled).toBe(
      true,
    );
    expect(
      within(saved).getByLabelText<HTMLSelectElement>("Type").disabled,
    ).toBe(true);
    expect(
      within(saved).getByText(
        "Fixed once saved, so rows already stored stay valid.",
      ),
    ).toBeTruthy();
    expect(within(saved).getByText("Fixed once saved.")).toBeTruthy();

    click("Add column");
    const added = cards()[5] as HTMLElement;
    expect(within(added).getByLabelText<HTMLInputElement>("Key").disabled).toBe(
      false,
    );
    expect(
      within(added).getByLabelText<HTMLSelectElement>("Type").disabled,
    ).toBe(false);
    expect(within(added).queryByText("Fixed once saved.")).toBeNull();
  });

  it("derives a new column's key from its label until the key is typed", () => {
    const h = renderBuilder(emptyDraft());
    const card = cards()[0] as HTMLElement;
    type(within(card).getByLabelText("Label"), "Unit price");
    expect(within(card).getByLabelText<HTMLInputElement>("Key").value).toBe(
      "unit_price",
    );
    type(within(card).getByLabelText("Key"), "price");
    type(within(card).getByLabelText("Label"), "Price per unit");
    expect(columnsOf(h)[0]).toMatchObject({
      key: "price",
      label: "Price per unit",
    });
  });

  it("offers only the fields a column's type can carry", () => {
    renderBuilder(emptyDraft());
    const card = cards()[0] as HTMLElement;
    const none = [
      "Minimum",
      "Maximum",
      "Decimal places",
      "Calculated from other columns (optional)",
      "Choices (one per line)",
    ];
    for (const label of none)
      expect(within(card).queryByLabelText(label)).toBeNull();
    type(within(card).getByLabelText("Type"), "number");
    for (const label of none.slice(0, 4))
      expect(within(card).getByLabelText(label)).toBeTruthy();
    expect(within(card).queryByLabelText("Choices (one per line)")).toBeNull();
    type(within(card).getByLabelText("Type"), "enum");
    expect(within(card).getByLabelText("Choices (one per line)")).toBeTruthy();
    expect(within(card).queryByLabelText("Minimum")).toBeNull();
    type(within(card).getByLabelText("Type"), "currency");
    expect(within(card).getByLabelText("Minimum")).toBeTruthy();
    type(within(card).getByLabelText("Type"), "date");
    expect(within(card).queryByLabelText("Minimum")).toBeNull();
  });

  it("writes choices, bounds, decimals and the required flag into the definition", () => {
    const h = renderBuilder(emptyDraft());
    const card = cards()[0] as HTMLElement;
    type(within(card).getByLabelText("Label"), "Grade");
    type(within(card).getByLabelText("Type"), "enum");
    type(within(card).getByLabelText("Choices (one per line)"), "A\nB\nC");
    fireEvent.click(within(card).getByLabelText("Required"));
    expect(columnsOf(h)[0]).toMatchObject({
      key: "grade",
      type: "enum",
      options: ["A", "B", "C"],
      required: true,
    });

    click("Add column");
    const second = cards()[1] as HTMLElement;
    type(within(second).getByLabelText("Label"), "Qty");
    type(within(second).getByLabelText("Type"), "number");
    type(within(second).getByLabelText("Minimum"), "0");
    type(within(second).getByLabelText("Maximum"), "10.50");
    type(within(second).getByLabelText("Decimal places"), "2");
    expect(columnsOf(h)[1]).toMatchObject({
      key: "qty",
      min: 0,
      max: "10.50",
      decimals: 2,
    });
  });

  it("reads a typed formula into the columns it names, which then follow a key change", () => {
    const h = renderBuilder(emptyDraft());
    const first = cards()[0] as HTMLElement;
    type(within(first).getByLabelText("Label"), "Qty");
    click("Add column");
    const second = cards()[1] as HTMLElement;
    type(within(second).getByLabelText("Label"), "Total");
    type(within(second).getByLabelText("Type"), "number");
    type(
      within(second).getByLabelText("Calculated from other columns (optional)"),
      "qty * 2",
    );
    expect(columnsOf(h)[1]).toMatchObject({ compute: "qty * 2" });

    // typing the first column's key one character at a time passes through other keys
    const key = within(cards()[0] as HTMLElement).getByLabelText("Key");
    for (const text of ["", "u", "un", "units"]) type(key, text);
    const formula = within(
      cards()[1] as HTMLElement,
    ).getByLabelText<HTMLInputElement>(
      "Calculated from other columns (optional)",
    );
    expect(formula.value).toBe("units * 2");
    expect(columnsOf(h)[1]).toMatchObject({ compute: "units * 2" });
  });

  it("moves columns with the buttons, disabled at the ends", () => {
    const h = renderBuilder(draftFromConfig(STORED));
    const up = (name: string): HTMLButtonElement =>
      screen.getByRole<HTMLButtonElement>("button", {
        name: `Move ${name} up`,
      });
    const down = (name: string): HTMLButtonElement =>
      screen.getByRole<HTMLButtonElement>("button", {
        name: `Move ${name} down`,
      });
    expect(up("Code").disabled).toBe(true);
    expect(down("Grade").disabled).toBe(true);
    expect(up("Qty").disabled).toBe(false);
    fireEvent.click(down("Code"));
    expect(columnsOf(h).map((c) => c["key"])).toEqual([
      "qty",
      "code",
      "unit_price",
      "amount",
      "grade",
    ]);
    fireEvent.click(up("Grade"));
    expect(columnsOf(h).map((c) => c["key"])).toEqual([
      "qty",
      "code",
      "unit_price",
      "grade",
      "amount",
    ]);
  });

  it("removes a new column, and only retires or restores a saved one", () => {
    const h = renderBuilder(draftFromConfig(STORED));
    const saved = cards()[0] as HTMLElement;
    expect(
      within(saved).queryByRole("button", { name: "Remove column" }),
    ).toBeNull();
    expect(
      within(saved).getByText(
        "A saved column can be retired but not removed, because records may hold values in it.",
      ),
    ).toBeTruthy();
    click("Retire column", saved);
    expect(columnsOf(h)[0]).toMatchObject({ key: "code", retired: true });
    expect(
      within(cards()[0] as HTMLElement).getByText(/\(retired\)/),
    ).toBeTruthy();
    click("Restore column", cards()[0] as HTMLElement);
    expect("retired" in (columnsOf(h)[0] ?? {})).toBe(false);

    click("Add column");
    expect(cards()).toHaveLength(6);
    click("Remove column", cards()[5] as HTMLElement);
    expect(cards()).toHaveLength(5);
    expect(columnsOf(h)).toHaveLength(5);
  });

  it("stops adding at the column limit and shows the count", () => {
    let d = emptyDraft();
    for (let i = 0; i < MAX_COLUMNS; i++) d = addColumn(d);
    renderBuilder(d);
    expect(cards()).toHaveLength(MAX_COLUMNS);
    expect(screen.getByText("12 of 12 columns")).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Add column" })
        .disabled,
    ).toBe(true);
  });

  it("gives an unnamed column a name by its position", () => {
    renderBuilder(emptyDraft());
    expect(
      within(cards()[0] as HTMLElement).getByText("Column 1"),
    ).toBeTruthy();
  });
});

describe("LineItemsFieldBuilder: retiring a column that has a total (S-2 of the #1436 review)", () => {
  it("says retiring removes the total, and does remove it", () => {
    const h = renderBuilder(draftFromConfig(STORED));
    const qty = cards()[1] as HTMLElement;
    expect(
      within(qty).getByTestId("line-items-builder-retire-note").textContent,
    ).toBe("Retiring this column also removes its total.");
    expect(totalCards()).toHaveLength(2);
    click("Retire column", qty);
    expect(totalCards()).toHaveLength(1);
    expect(h.config()["totals"]).toEqual([
      { column: "amount", aggregate: "sum", label: "Billed" },
    ]);
    const retired = cards()[1] as HTMLElement;
    expect(
      within(retired).queryByTestId("line-items-builder-retire-note"),
    ).toBeNull();
    expect(
      within(retired).getByTestId("line-items-builder-retired-note")
        .textContent,
    ).toBe(
      "Retired: hidden from forms and totals. Restoring it does not bring its total back.",
    );
    click("Restore column", retired);
    expect(totalCards()).toHaveLength(1);
  });

  it("says nothing about a total for a column that has none", () => {
    renderBuilder(draftFromConfig(STORED));
    expect(
      within(cards()[0] as HTMLElement).queryByTestId(
        "line-items-builder-retire-note",
      ),
    ).toBeNull();
  });
});

describe("LineItemsFieldBuilder: totals and maximum rows (R1)", () => {
  it("adds a total, points it at a column, and changes its calculation and label", () => {
    const h = renderBuilder(draftFromConfig({ ...STORED, totals: [] }));
    expect(screen.getByText("No totals yet.")).toBeTruthy();
    click("Add total");
    expect(totalCards()).toHaveLength(1);
    const card = totalCards()[0] as HTMLElement;
    expect(
      within(card).getByLabelText<HTMLSelectElement>("Column")
        .selectedOptions[0]?.textContent,
    ).toBe("Qty");
    type(
      within(card).getByLabelText("Column"),
      h.latest().columns[2]?.uid ?? "",
    );
    type(within(card).getByLabelText("Calculation"), "max");
    type(within(card).getByLabelText("Label (optional)"), "Highest price");
    expect(h.config()["totals"]).toEqual([
      { column: "unit_price", aggregate: "max", label: "Highest price" },
    ]);
    click("Remove total", card);
    expect(totalCards()).toHaveLength(0);
    expect(screen.getByText("No totals yet.")).toBeTruthy();
  });

  it("offers every column that is not retired and lists the four calculations", () => {
    renderBuilder(draftFromConfig(STORED));
    const select = within(
      totalCards()[0] as HTMLElement,
    ).getByLabelText<HTMLSelectElement>("Column");
    const options = within(select)
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(options).toEqual([
      "Choose a column",
      "Code",
      "Qty",
      "Unit price",
      "Amount",
      "Grade",
    ]);
    const calc = within(
      totalCards()[0] as HTMLElement,
    ).getByLabelText<HTMLSelectElement>("Calculation");
    expect(
      within(calc)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Sum", "Count", "Lowest", "Highest"]);
  });

  it("disables adding a total when no column is left to total", () => {
    renderBuilder(
      draftFromConfig({
        columns: [{ key: "a", label: "A", type: "number" }],
        totals: [{ column: "a", aggregate: "sum" }],
      }),
    );
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Add total" })
        .disabled,
    ).toBe(true);
  });

  it("shows a stored total that names no column, and asks for one", () => {
    renderBuilder(
      draftFromConfig({
        columns: [{ key: "a", label: "A", type: "number" }],
        totals: [{ column: "ghost", aggregate: "sum" }],
      }),
    );
    const select = within(
      totalCards()[0] as HTMLElement,
    ).getByLabelText<HTMLSelectElement>("Column");
    expect(select.value).toBe("");
    expect(select.selectedOptions[0]?.textContent).toBe("ghost");
  });

  it("edits the maximum rows", () => {
    const h = renderBuilder(draftFromConfig(STORED));
    const input = screen.getByLabelText<HTMLInputElement>(
      "Maximum rows (optional)",
    );
    expect(input.value).toBe("50");
    expect(
      screen.getByText("Leave empty to allow up to 200 rows."),
    ).toBeTruthy();
    type(input, "120");
    expect(h.config()["maxRows"]).toBe(120);
    type(input, "");
    expect("maxRows" in h.config()).toBe(false);
  });
});

describe("LineItemsFieldBuilder: sensitivity and errors", () => {
  it("holds the column control from #1434 in every column, and writes its choice", () => {
    const h = renderBuilder(draftFromConfig(STORED));
    const controls = screen.getAllByLabelText<HTMLSelectElement>("Sensitivity");
    expect(controls).toHaveLength(5);
    expect(controls.map((c) => c.value)).toEqual(["", "", "financial", "", ""]);
    type(controls[0] as HTMLElement, "pii");
    expect(columnsOf(h)[0]).toMatchObject({ sensitivity: "pii" });
    type(screen.getAllByLabelText("Sensitivity")[2] as HTMLElement, "");
    expect("sensitivity" in (columnsOf(h)[2] ?? {})).toBe(false);
  });

  it("passes the table's level on, so each control can say it cannot lower it", () => {
    const level: Sensitivity = "pii";
    renderBuilder(draftFromConfig(STORED), { tableSensitivity: level });
    expect(screen.getAllByTestId("column-sensitivity-table-note")).toHaveLength(
      5,
    );
  });

  it("shows each column's errors under that column and the table's above the columns", () => {
    let d = draftFromConfig(STORED);
    d = setCompute(d, d.columns[3]?.uid ?? "", "qty * nope");
    d = { ...d, maxRows: "abc" };
    const errors = validateDraft(d);
    expect(hasErrors(errors)).toBe(true);
    renderBuilder(d, { errors });
    const column = within(cards()[3] as HTMLElement).getAllByText(/nope/);
    expect(column.length).toBeGreaterThan(0);
    for (const other of [0, 1, 2, 4]) {
      expect(
        within(cards()[other] as HTMLElement).queryByText(/nope/),
      ).toBeNull();
    }
    const builder = screen.getByTestId("line-items-builder");
    const first = builder.firstElementChild as HTMLElement;
    expect(first.tagName).toBe("UL");
    expect(first.textContent).toMatch(/maxRows/i);
  });

  it("shows nothing when there are no errors, and copes with errors for another draft", () => {
    renderBuilder(draftFromConfig(STORED));
    expect(document.querySelectorAll(".line-items-error")).toHaveLength(0);
    cleanup();
    const stale: DraftErrors = { columns: [], table: [] };
    expect(() =>
      renderBuilder(draftFromConfig(STORED), { errors: stale }),
    ).not.toThrow();
  });
});

describe("LineItemsFieldBuilder: phone and access (R4)", () => {
  function controls(): HTMLElement[] {
    return Array.from(
      document.querySelectorAll<HTMLElement>("input, select, textarea, button"),
    );
  }

  it("labels every field, and gives every button a name", () => {
    renderBuilder(draftFromConfig(STORED));
    for (const el of controls()) {
      if (el instanceof HTMLButtonElement) {
        expect(
          el.textContent.trim() !== "" ||
            el.getAttribute("aria-label") !== null,
        ).toBe(true);
      } else {
        expect((el as HTMLInputElement).labels?.length).toBeGreaterThan(0);
      }
    }
  });

  it("turns every control off when disabled", () => {
    renderBuilder(draftFromConfig(STORED), { disabled: true });
    const live = controls().filter((el) => !(el as HTMLInputElement).disabled);
    expect(live).toEqual([]);
  });

  it("does not let a control be used when its column is saved, but not the rest", () => {
    const onChange = vi.fn();
    render(
      <I18nextProvider i18n={i18n}>
        <LineItemsFieldBuilder
          draft={draftFromConfig(STORED)}
          onChange={onChange}
        />
      </I18nextProvider>,
    );
    type(within(cards()[1] as HTMLElement).getByLabelText("Label"), "Quantity");
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("makes every control at least 44px high and lets the cards wrap, in the stylesheet", () => {
    // A Windows checkout has CRLF line endings, and one selector below spans two lines.
    const css = indexCss.replace(/\r\n/g, "\n");
    const rule = (selector: string): string => {
      const start = css.indexOf(`${selector} {`);
      expect(start, selector).toBeGreaterThan(-1);
      return css.slice(start, css.indexOf("}", start));
    };
    expect(
      rule(
        '.line-items-builder select,\n.line-items-builder input[type="text"]',
      ),
    ).toMatch(/min-height:\s*44px/);
    expect(rule(".line-items-builder-check")).toMatch(/min-height:\s*44px/);
    expect(rule(".line-items-button")).toMatch(/min-height:\s*44px/);
    expect(rule(".line-items-fields")).toMatch(/auto-fit/);
    expect(rule(".line-items-builder")).toMatch(/min-width:\s*0/);
    expect(rule(".line-items-builder-wide")).toMatch(
      /grid-column:\s*1\s*\/\s*-1/,
    );
  });
});

describe("LineItemsFieldBuilder: a definition through the screen", () => {
  it("builds a whole definition that the shared validator accepts", () => {
    let d = emptyDraft();
    d = setLabel(d, d.columns[0]?.uid ?? "", "Item");
    const h = renderBuilder(d);
    click("Add column");
    type(within(cards()[1] as HTMLElement).getByLabelText("Label"), "Qty");
    type(within(cards()[1] as HTMLElement).getByLabelText("Type"), "number");
    click("Add column");
    type(within(cards()[2] as HTMLElement).getByLabelText("Label"), "Price");
    type(within(cards()[2] as HTMLElement).getByLabelText("Type"), "currency");
    click("Add column");
    type(within(cards()[3] as HTMLElement).getByLabelText("Label"), "Amount");
    type(within(cards()[3] as HTMLElement).getByLabelText("Type"), "currency");
    type(
      within(cards()[3] as HTMLElement).getByLabelText(
        "Calculated from other columns (optional)",
      ),
      "qty * price",
    );
    click("Add total");
    expect(hasErrors(validateDraft(h.latest()))).toBe(false);
    expect(h.config()).toMatchObject({
      columns: [
        { key: "item", type: "text" },
        { key: "qty", type: "number" },
        { key: "price", type: "currency" },
        { key: "amount", type: "currency", compute: "qty * price" },
      ],
      totals: [{ column: "qty", aggregate: "sum" }],
    });
  });
});
