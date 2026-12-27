import React from "react";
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
import {
  computeTable,
  validateConfig,
  validateRows,
  type LineItemsConfig,
  type RowError,
  type StoredRow,
} from "@platform/line-items";
import en from "../locales/en/common.json";
import indexCss from "../index.css?inline";
import { LineItemsEditor } from "./line-items-editor.js";
import { LineItemsView, type LineItemsReadValue } from "./line-items-view.js";

const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({
  lng: "en",
  resources: { en: { translation: en } },
  interpolation: { escapeValue: false },
});

function wrap(node: React.ReactElement): React.ReactElement {
  return <I18nextProvider i18n={i18n}>{node}</I18nextProvider>;
}

const parsed = validateConfig({
  columns: [
    { key: "code", label: "Code", type: "text", required: true },
    { key: "qty", label: "Qty", type: "number", decimals: 0 },
    { key: "price", label: "Unit price", type: "currency", decimals: 2 },
    {
      key: "amount",
      label: "Amount",
      type: "currency",
      decimals: 2,
      compute: "qty * price",
    },
    {
      key: "kind",
      label: "Kind",
      type: "enum",
      options: ["implant", "instrument"],
    },
    { key: "old", label: "Old column", type: "text", retired: true },
  ],
  totals: [
    { column: "qty", aggregate: "sum" },
    { column: "amount", aggregate: "sum", label: "Billed" },
  ],
  maxRows: 3,
});
if (!parsed.ok) throw new Error("test config is invalid");
const config: LineItemsConfig = parsed.config;

afterEach(cleanup);

function editor(
  rows: StoredRow[],
  onChange: Mock = vi.fn(),
  extra: object = {},
): Mock {
  render(
    wrap(
      <LineItemsEditor
        config={config}
        rows={rows}
        onChange={onChange}
        {...extra}
      />,
    ),
  );
  return onChange;
}

describe("LineItemsEditor", () => {
  it("shows an empty table with an add button", () => {
    editor([]);
    expect(screen.getByText("No rows yet")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add row" })).toBeTruthy();
  });

  it("adds a row, which has no id so the server will give it one", () => {
    const onChange = editor([{ id: "a", code: "X1" }]);
    fireEvent.click(screen.getByRole("button", { name: "Add row" }));
    expect(onChange).toHaveBeenCalledWith([{ id: "a", code: "X1" }, {}]);
  });

  it("types a cell as text, and an emptied cell is removed rather than stored as an empty string", () => {
    const onChange = editor([{ id: "a", code: "X1", qty: "2" }]);
    fireEvent.change(screen.getByLabelText(/^Qty/), { target: { value: "5" } });
    expect(onChange).toHaveBeenLastCalledWith([
      { id: "a", code: "X1", qty: "5" },
    ]);
    fireEvent.change(screen.getByLabelText(/^Qty/), { target: { value: "" } });
    expect(onChange).toHaveBeenLastCalledWith([{ id: "a", code: "X1" }]);
  });

  it("keeps a row's id when it is edited, moved or kept, and drops a removed row", () => {
    const rows = [
      { id: "a", code: "A" },
      { id: "b", code: "B" },
    ];
    const onChange = editor(rows);
    fireEvent.click(screen.getByRole("button", { name: "Move row 2 up" }));
    expect(onChange).toHaveBeenLastCalledWith([rows[1], rows[0]]);
    fireEvent.click(screen.getByRole("button", { name: "Remove row 1" }));
    expect(onChange).toHaveBeenLastCalledWith([rows[1]]);
  });

  it("cannot move the first row up or the last row down", () => {
    editor([{ id: "a" }, { id: "b" }]);
    expect(
      (
        screen.getByRole("button", {
          name: "Move row 1 up",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      (
        screen.getByRole("button", {
          name: "Move row 2 down",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("shows a computed column as a value that cannot be typed into, and never sends it", () => {
    const onChange = editor([
      { id: "a", code: "X", qty: "8", price: "1200.00" },
    ]);
    const amount = screen.getByLabelText("Amount (calculated)");
    expect(amount.tagName).toBe("OUTPUT");
    expect(amount.textContent).toBe("9,600.00");
    fireEvent.change(screen.getByLabelText(/^Qty/), { target: { value: "9" } });
    for (const call of onChange.mock.calls) {
      for (const row of call[0] as StoredRow[])
        expect(Object.keys(row)).not.toContain("amount");
    }
  });

  it("does not show a retired column", () => {
    editor([{ id: "a", old: "hidden" }]);
    expect(screen.queryByLabelText(/Old column/)).toBeNull();
  });

  it("offers an enum column's options", () => {
    const onChange = editor([{ id: "a" }]);
    const select = screen.getByLabelText("Kind") as HTMLSelectElement;
    expect(
      within(select)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Choose…", "implant", "instrument"]);
    fireEvent.change(select, { target: { value: "implant" } });
    expect(onChange).toHaveBeenLastCalledWith([{ id: "a", kind: "implant" }]);
  });

  it("totals equal what the server computes for the same rows", () => {
    const rows = [
      { id: "a", code: "A", qty: "8", price: "1200.00" },
      { id: "b", code: "B", qty: "3", price: "0.10" },
    ];
    editor(rows);
    const server = computeTable(config, rows);
    const totals = screen.getByLabelText("Totals");
    expect(within(totals).getByText("Rows").nextSibling?.textContent).toBe("2");
    expect(within(totals).getByText("Total Qty").nextSibling?.textContent).toBe(
      String(server.totals["qty"]),
    );
    expect(within(totals).getByText("Billed").nextSibling?.textContent).toBe(
      "9,600.30",
    );
    expect(server.totals["amount"]).toBe(9600.3);
  });

  it("shows every digit of a long computed cell and total (#1338)", () => {
    editor([
      { id: "a", code: "A", qty: "1", price: "1234567890123456.78" },
      { id: "b", code: "B", qty: "1", price: "0.01" },
      { id: "c", code: "C", qty: "-3", price: "3333333333333333.33" },
    ]);
    const cells = [...document.querySelectorAll("output")];
    expect(cells.map((c) => c.textContent)).toEqual([
      "1,234,567,890,123,456.78",
      "0.01",
      "-9,999,999,999,999,999.99",
    ]);
    expect(screen.getByText("Billed").nextSibling?.textContent).toBe(
      "-8,765,432,109,876,543.20",
    );
  });

  it("points an error at the row and column, and marks the input invalid", () => {
    const rows: StoredRow[] = [{ id: "a", qty: "1.5" }];
    const errors = validateRows(config, rows);
    expect(errors.length).toBeGreaterThan(0);
    editor(rows, vi.fn(), { errors });
    const qty = screen.getByLabelText(/^Qty/);
    expect(qty.getAttribute("aria-invalid")).toBe("true");
    expect(qty.getAttribute("aria-describedby")).toBe(`${qty.id}-error`);
    expect(document.getElementById(`${qty.id}-error`)?.textContent).toMatch(
      /decimal/,
    );
    expect(screen.getByLabelText(/^Code/).getAttribute("aria-invalid")).toBe(
      "true",
    );
  });

  it("stops adding at the table's row limit and says why", () => {
    editor([{ id: "a" }, { id: "b" }, { id: "c" }]);
    expect(
      (screen.getByRole("button", { name: "Add row" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(screen.getByText("A table holds at most 3 rows")).toBeTruthy();
  });

  it("is read-only when disabled: no add, move or remove", () => {
    editor([{ id: "a", code: "A" }], vi.fn(), { disabled: true });
    expect(screen.queryByRole("button", { name: "Add row" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Remove row/ })).toBeNull();
  });

  it("gives every control a 44px class and lays rows out as wrapping cards, not a wide table", () => {
    editor([{ id: "a" }]);
    expect(document.querySelector("table")).toBeNull();
    expect(document.querySelector(".line-items-fields")).not.toBeNull();
    expect(document.querySelector(".line-items-button")).not.toBeNull();
  });
});

describe("LineItemsView", () => {
  const value = {
    rev: 2,
    rowCount: 1,
    rows: [{ id: "a", code: "X", qty: "8", price: "1200.00", amount: 9600 }],
    totals: { qty: 8, amount: 9600 },
  };

  it("shows the computed cells and the totals", () => {
    render(wrap(<LineItemsView config={config} value={value} />));
    const row = document.querySelector(".line-items-list li") as HTMLElement;
    expect(within(row).getByText("9,600.00")).toBeTruthy();
    expect(screen.getByText("Billed").nextSibling?.textContent).toBe(
      "9,600.00",
    );
  });

  it("says so when there are no rows", () => {
    render(
      wrap(
        <LineItemsView
          config={config}
          value={{ rows: [], rowCount: 0, totals: {} }}
        />,
      ),
    );
    expect(screen.getByText("No rows yet")).toBeTruthy();
  });

  it("shows a plain hint when a stored amount differs from the live total, and none when they match", () => {
    const { rerender } = render(
      wrap(
        <LineItemsView
          config={config}
          value={value}
          prefilled={{ stored: 9000, total: "amount" }}
        />,
      ),
    );
    expect(screen.getByRole("note").textContent).toBe(
      "The stored amount 9,000.00 differs from the items total 9,600.00",
    );
    rerender(
      wrap(
        <LineItemsView
          config={config}
          value={value}
          prefilled={{ stored: 9600, total: "amount" }}
        />,
      ),
    );
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("does not show a retired column", () => {
    render(
      wrap(
        <LineItemsView
          config={config}
          value={{ ...value, rows: [{ id: "a", old: "hidden" }] }}
        />,
      ),
    );
    expect(screen.queryByText("Old column")).toBeNull();
  });

  describe("with values a JS number cannot hold (#1338)", () => {
    const stored = [
      { id: "a", code: "A", qty: "1", price: "1234567890123456.78" },
      { id: "b", code: "B", qty: "1", price: "0.01" },
    ];
    // What the API sends after JSON: the stored cells as text, computed cells and totals as numbers.
    const server = computeTable(config, stored);
    const long = JSON.parse(
      JSON.stringify({
        rev: 1,
        rows: server.rows,
        rowCount: server.rowCount,
        totals: server.totals,
      }),
    ) as LineItemsReadValue;
    const billed = (): string | null | undefined =>
      screen.getByText("Billed").nextSibling?.textContent;

    it("shows every digit of the computed cells and the totals", () => {
      render(wrap(<LineItemsView config={config} value={long} />));
      const rows = document.querySelectorAll(".line-items-list li");
      expect(rows[0]?.lastElementChild?.textContent).toContain(
        "Amount1,234,567,890,123,456.78",
      );
      expect(billed()).toBe("1,234,567,890,123,456.79");
    });

    it("compares the stored amount with the total to the last digit", () => {
      const at = (amount: string): React.ReactElement =>
        wrap(
          <LineItemsView
            config={config}
            value={long}
            prefilled={{ stored: amount, total: "amount" }}
          />,
        );
      const { rerender } = render(at("1234567890123456.78"));
      expect(screen.getByRole("note").textContent).toBe(
        "The stored amount 1,234,567,890,123,456.78 differs from the items total 1,234,567,890,123,456.79",
      );
      rerender(at("1234567890123456.790"));
      expect(screen.queryByRole("note")).toBeNull();
    });

    it("keeps the server's value where its own rows do not give the same number", () => {
      render(
        wrap(
          <LineItemsView
            config={config}
            value={{ ...long, totals: { qty: 2, amount: 500 } }}
          />,
        ),
      );
      expect(billed()).toBe("500.00");
    });
  });
});

/** A caller that keeps the rows in state, as a form does: the editor's own output goes back in. */
function Harness({
  initial,
  errors,
}: {
  initial: StoredRow[];
  errors?: RowError[];
}): React.ReactElement {
  const [rows, setRows] = React.useState<StoredRow[]>(initial);
  return (
    <LineItemsEditor
      config={config}
      rows={rows}
      onChange={setRows}
      {...(errors ? { errors } : {})}
    />
  );
}

const codeInputs = (): HTMLInputElement[] =>
  screen.getAllByLabelText(/^Code/) as HTMLInputElement[];

describe("a new row keeps its identity (#1338)", () => {
  it("keeps the same input, value and focus when the row above it is deleted", () => {
    render(wrap(<Harness initial={[]} />));
    fireEvent.click(screen.getByRole("button", { name: "Add row" }));
    fireEvent.click(screen.getByRole("button", { name: "Add row" }));
    fireEvent.change(codeInputs()[0] as HTMLInputElement, {
      target: { value: "first" },
    });
    fireEvent.change(codeInputs()[1] as HTMLInputElement, {
      target: { value: "second" },
    });
    const second = codeInputs()[1] as HTMLInputElement;
    second.focus();
    expect(document.activeElement).toBe(second);

    fireEvent.click(screen.getByRole("button", { name: "Remove row 1" }));

    const remaining = codeInputs();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toBe(second);
    expect(remaining[0]?.value).toBe("second");
    expect(document.activeElement).toBe(second);
  });

  it("keeps a typed value with its row when the rows are moved", () => {
    render(wrap(<Harness initial={[]} />));
    fireEvent.click(screen.getByRole("button", { name: "Add row" }));
    fireEvent.click(screen.getByRole("button", { name: "Add row" }));
    fireEvent.change(codeInputs()[0] as HTMLInputElement, {
      target: { value: "A" },
    });
    fireEvent.change(codeInputs()[1] as HTMLInputElement, {
      target: { value: "B" },
    });
    const a = codeInputs()[0] as HTMLInputElement;
    fireEvent.click(screen.getByRole("button", { name: "Move row 1 down" }));
    expect(codeInputs().map((i) => i.value)).toEqual(["B", "A"]);
    expect(codeInputs()[1]).toBe(a);
  });
});

describe("an error stays on its row when rows move or go (#1338)", () => {
  const rows = (): StoredRow[] => [
    { id: "a", code: "A", qty: "1.5" },
    { id: "b", code: "B" },
    { code: "new" },
  ];
  // The server reported the first row's qty and the third (new) row's qty, by position.
  const errors: RowError[] = [
    {
      row: 0,
      column: "qty",
      code: "TOO_MANY_DECIMALS",
      message: "Qty: too many decimals",
    },
    {
      row: 2,
      column: "qty",
      code: "TOO_MANY_DECIMALS",
      message: "Qty: new row problem",
    },
  ];

  it("follows the row it was reported for when another row is moved above it", () => {
    render(wrap(<Harness initial={rows()} errors={errors} />));
    expect(screen.getByText("Qty: too many decimals")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Move row 3 up" }));
    // The new row is now second; its error moved with it.
    const cards = screen.getAllByRole("group");
    expect(
      within(cards[1] as HTMLElement).getByText("Qty: new row problem"),
    ).toBeTruthy();
    expect(
      within(cards[0] as HTMLElement).getByText("Qty: too many decimals"),
    ).toBeTruthy();
    expect(within(cards[2] as HTMLElement).queryByText(/Qty:/)).toBeNull();
  });

  it("drops the error of a row that is deleted and keeps the others on their rows", () => {
    render(wrap(<Harness initial={rows()} errors={errors} />));
    fireEvent.click(screen.getByRole("button", { name: "Remove row 1" }));
    expect(screen.queryByText("Qty: too many decimals")).toBeNull();
    const cards = screen.getAllByRole("group");
    expect(
      within(cards[1] as HTMLElement).getByText("Qty: new row problem"),
    ).toBeTruthy();
  });
});

describe("the 44px touch target (#1338)", () => {
  it("is set in the stylesheet for every line-items input and button", () => {
    expect(indexCss.length).toBeGreaterThan(1000);
    // The declarations of the first rule whose selector list contains `selector` as one of its entries.
    const declarations = (selector: string): string => {
      for (const block of indexCss.split("}")) {
        const [selectors, body] = block.split("{");
        if (
          body !== undefined &&
          selectors
            ?.split(",")
            .map((s) => s.trim())
            .includes(selector)
        ) {
          if (/min-height/.test(body)) return body;
        }
      }
      return "";
    };
    for (const selector of [".line-items-input", ".line-items-button"]) {
      expect(declarations(selector)).toMatch(/min-height:\s*44px/);
    }
    expect(declarations(".line-items-button")).toMatch(/min-width:\s*44px/);
  });
});
