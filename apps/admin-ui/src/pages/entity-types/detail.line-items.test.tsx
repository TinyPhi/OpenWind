import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import "../../i18n.js";
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

// docs/specs/line-items-field.md T8: the entity-type page defines a line-items field with the builder.
// The tenant's settings say the capability is on here; detail.test.tsx covers a tenant that has not got it.

vi.mock("@refinedev/core", () => ({
  useOne: () => ({
    result: {
      id: "et-1",
      name: "ticket",
      plural: "Tickets",
      icon: null,
      moduleId: null,
      allowCustomFields: true,
    },
    query: { isLoading: false },
  }),
}));

const STORED = {
  columns: [
    { key: "qty", label: "Qty", type: "number", decimals: 0 },
    { key: "price", label: "Price", type: "currency" },
  ],
  totals: [{ column: "qty", aggregate: "sum" }],
};

const mocks = vi.hoisted(() => ({
  fetch:
    vi.fn<
      (
        url: string,
        init?: { method?: string; body?: string },
      ) => Promise<unknown>
    >(),
}));

vi.mock("../../lib/api.js", () => ({
  API_URL: "/api",
  fetchWithAuth: mocks.fetch,
}));

vi.mock("../../components/global-alert-dialog.js", () => ({
  showAlert: vi.fn(),
  showConfirm: vi.fn(() => Promise.resolve(false)),
}));

const { EntityTypeDetail } = await import("./detail.js");

interface Sent {
  url: string;
  method: string;
  body: Record<string, unknown>;
}

/** The writes the page made, in order. */
function sent(): Sent[] {
  return mocks.fetch.mock.calls
    .filter(([, init]) => init?.method !== undefined && init.method !== "GET")
    .map(([url, init]) => ({
      url,
      method: init?.method ?? "",
      body: JSON.parse(init?.body ?? "{}") as Record<string, unknown>,
    }));
}

function fieldsResponse(extra: unknown[] = []): { data: unknown[] } {
  return {
    data: [
      {
        id: "f-title",
        name: "title",
        label: "Title",
        fieldType: "text",
        isRequired: true,
        isSystem: true,
        sortOrder: 0,
        config: {},
      },
      ...extra,
    ],
  };
}

const LINE_ITEMS_FIELD = {
  id: "f-lines",
  name: "lines",
  label: "Lines",
  fieldType: "line_items",
  isRequired: false,
  isSystem: false,
  sortOrder: 1,
  sensitivity: "pii",
  config: STORED,
};

function mockApi(
  fields: unknown[],
  write: () => Promise<unknown> = () => Promise.resolve({ data: {} }),
  lineItemsCapability = true,
): void {
  mocks.fetch.mockImplementation((url, init) =>
    init?.method === undefined || init.method === "GET"
      ? Promise.resolve(
          url.endsWith("/fields")
            ? fieldsResponse(fields)
            : url.endsWith("/admin/tenant-settings")
              ? {
                  data: {
                    defaultTimezone: null,
                    capabilities: { lineItems: lineItemsCapability },
                  },
                }
              : { data: [] },
        )
      : write(),
  );
}

function renderPage(): void {
  render(
    <MemoryRouter initialEntries={["/entity-types/et-1"]}>
      <Routes>
        <Route path="/entity-types/:id" element={<EntityTypeDetail />} />
      </Routes>
    </MemoryRouter>,
  );
}

async function openAddDialog(): Promise<HTMLElement> {
  await screen.findByText("Title");
  fireEvent.click(screen.getByRole("button", { name: /\+.*Add Field/i }));
  return screen.getByRole("dialog");
}

function chooseLineItems(dialog: HTMLElement): void {
  fireEvent.change(within(dialog).getAllByRole("combobox")[0] as HTMLElement, {
    target: { value: "line_items" },
  });
}

const cards = (scope: HTMLElement): HTMLElement[] =>
  within(scope).getAllByTestId("line-items-builder-column");

beforeEach(() => {
  mocks.fetch.mockReset();
});
afterEach(cleanup);

describe("EntityTypeDetail: the tenant's line-items capability", () => {
  it("does not offer the line_items type to a tenant whose settings say it is off", async () => {
    mockApi([], undefined, false);
    renderPage();
    const dialog = await openAddDialog();
    const select = within(dialog).getAllByRole(
      "combobox",
    )[0] as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).not.toContain("line_items");
  });

  it("still opens an existing line-items field for editing when the capability reads as off", async () => {
    mockApi([LINE_ITEMS_FIELD], undefined, false);
    renderPage();
    await screen.findByText("Lines");
    const row = screen.getByText("Lines").closest("tr") as HTMLElement;
    fireEvent.click(within(row).getByTitle("Edit field"));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByTestId("line-items-field-section")).toBeTruthy();
  });

  it("does not offer it when the settings cannot be read", async () => {
    mocks.fetch.mockImplementation((url) =>
      url.endsWith("/admin/tenant-settings")
        ? Promise.reject(new Error("down"))
        : Promise.resolve(
            url.endsWith("/fields") ? fieldsResponse([]) : { data: [] },
          ),
    );
    renderPage();
    const dialog = await openAddDialog();
    const select = within(dialog).getAllByRole(
      "combobox",
    )[0] as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).not.toContain("line_items");
  });
});

describe("EntityTypeDetail: adding a line-items field (capability on)", () => {
  it("offers the line_items type, and shows the builder only once it is chosen", async () => {
    mockApi([]);
    renderPage();
    const dialog = await openAddDialog();
    const select = within(dialog).getAllByRole(
      "combobox",
    )[0] as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toContain("line_items");
    expect(within(dialog).queryByTestId("line-items-field-section")).toBeNull();
    chooseLineItems(dialog);
    expect(within(dialog).getByTestId("line-items-field-section")).toBeTruthy();
    expect(cards(dialog)).toHaveLength(1);
    expect(
      within(dialog).getByLabelText<HTMLSelectElement>(
        "Sensitivity of the table",
      ).value,
    ).toBe("internal");
    fireEvent.change(select, { target: { value: "text" } });
    expect(within(dialog).queryByTestId("line-items-field-section")).toBeNull();
  });

  it("sends the definition and the table's sensitivity for a valid one", async () => {
    mockApi([]);
    renderPage();
    const dialog = await openAddDialog();
    fireEvent.change(within(dialog).getByPlaceholderText("e.g. Priority"), {
      target: { value: "Items" },
    });
    chooseLineItems(dialog);
    fireEvent.change(
      within(cards(dialog)[0] as HTMLElement).getByLabelText("Label"),
      {
        target: { value: "Qty" },
      },
    );
    fireEvent.change(
      within(cards(dialog)[0] as HTMLElement).getByLabelText("Type"),
      {
        target: { value: "number" },
      },
    );
    fireEvent.change(
      within(dialog).getByLabelText("Sensitivity of the table"),
      {
        target: { value: "financial" },
      },
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Add Field" }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toMatchObject({
      url: "/api/entity-types/et-1/fields",
      method: "POST",
      body: {
        label: "Items",
        fieldType: "line_items",
        sensitivity: "financial",
        config: { columns: [{ key: "qty", label: "Qty", type: "number" }] },
      },
    });
  });

  it("sends nothing while the definition has an error, and shows it under its column", async () => {
    mockApi([]);
    renderPage();
    const dialog = await openAddDialog();
    fireEvent.change(within(dialog).getByPlaceholderText("e.g. Priority"), {
      target: { value: "Items" },
    });
    chooseLineItems(dialog); // one column with no label
    fireEvent.click(within(dialog).getByRole("button", { name: "Add Field" }));
    await waitFor(() =>
      expect(
        within(cards(dialog)[0] as HTMLElement).queryAllByText(/label/i).length,
      ).toBeGreaterThan(0),
    );
    expect(sent()).toEqual([]);
    expect(
      within(cards(dialog)[0] as HTMLElement)
        .getAllByText(/label/i)
        .some((el) => el.classList.contains("line-items-error")),
    ).toBe(true);
    // fixing the column clears the error and lets it through
    fireEvent.change(
      within(cards(dialog)[0] as HTMLElement).getByLabelText("Label"),
      {
        target: { value: "Qty" },
      },
    );
    expect(dialog.querySelectorAll(".line-items-error")).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Add Field" }));
    await waitFor(() => expect(sent()).toHaveLength(1));
  });

  it("puts a refusal from the server under the column it names", async () => {
    const refusal = Object.assign(new Error("Validation failed"), {
      fields: [
        {
          field: "config.columns.qty",
          code: "BAD_RANGE",
          message: "range-refused",
        },
      ],
    });
    mockApi([], () => Promise.reject(refusal));
    renderPage();
    const dialog = await openAddDialog();
    fireEvent.change(within(dialog).getByPlaceholderText("e.g. Priority"), {
      target: { value: "Items" },
    });
    chooseLineItems(dialog);
    fireEvent.change(
      within(cards(dialog)[0] as HTMLElement).getByLabelText("Label"),
      {
        target: { value: "Qty" },
      },
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Add Field" }));
    expect(
      await within(cards(dialog)[0] as HTMLElement).findByText("range-refused"),
    ).toBeTruthy();
    expect(within(dialog).getByText("Validation failed")).toBeTruthy();
  });

  it("does not send a line-items body for any other type", async () => {
    mockApi([]);
    renderPage();
    const dialog = await openAddDialog();
    fireEvent.change(within(dialog).getByPlaceholderText("e.g. Priority"), {
      target: { value: "Notes" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add Field" }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]?.body).not.toHaveProperty("sensitivity");
    expect(sent()[0]?.body["config"]).toEqual({});
  });
});

describe("EntityTypeDetail: editing a line-items field (capability on)", () => {
  async function openEdit(): Promise<HTMLElement> {
    await screen.findByText("Lines");
    const row = screen.getByText("Lines").closest("tr") as HTMLElement;
    fireEvent.click(within(row).getByTitle("Edit field"));
    return screen.getByRole("dialog");
  }

  it("opens the stored definition with its columns locked and the table's level", async () => {
    mockApi([LINE_ITEMS_FIELD]);
    renderPage();
    const dialog = await openEdit();
    expect(cards(dialog)).toHaveLength(2);
    const qty = cards(dialog)[0] as HTMLElement;
    expect(within(qty).getByLabelText<HTMLInputElement>("Key").value).toBe(
      "qty",
    );
    expect(within(qty).getByLabelText<HTMLInputElement>("Key").disabled).toBe(
      true,
    );
    expect(within(qty).getByLabelText<HTMLSelectElement>("Type").disabled).toBe(
      true,
    );
    expect(
      within(dialog).getByLabelText<HTMLSelectElement>(
        "Sensitivity of the table",
      ).value,
    ).toBe("pii");
    expect(dialog.querySelectorAll(".line-items-error")).toHaveLength(0);
  });

  it("saves the whole definition and the table's level", async () => {
    mockApi([LINE_ITEMS_FIELD]);
    renderPage();
    const dialog = await openEdit();
    fireEvent.change(
      within(cards(dialog)[1] as HTMLElement).getByLabelText("Label"),
      {
        target: { value: "Unit price" },
      },
    );
    fireEvent.change(
      within(dialog).getByLabelText("Sensitivity of the table"),
      {
        target: { value: "financial" },
      },
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toMatchObject({
      url: "/api/entity-types/et-1/fields/f-lines",
      method: "PATCH",
      body: {
        label: "Lines",
        sensitivity: "financial",
        config: {
          columns: [
            { key: "qty", label: "Qty", type: "number", decimals: 0 },
            { key: "price", label: "Unit price", type: "currency" },
          ],
          totals: [{ column: "qty", aggregate: "sum" }],
        },
      },
    });
  });

  it("shows what is wrong with a stored definition when it opens", async () => {
    mockApi([
      {
        ...LINE_ITEMS_FIELD,
        config: {
          columns: [
            { key: "qty", label: "Qty", type: "number", sensitivity: "secret" },
          ],
        },
      },
    ]);
    renderPage();
    const dialog = await openEdit();
    expect(
      within(cards(dialog)[0] as HTMLElement).getByText(/secret/),
    ).toBeTruthy();
  });

  it("puts a refusal about a column change under that column", async () => {
    const refusal = Object.assign(new Error("Validation failed"), {
      fields: [
        {
          field: "config.columns.price",
          code: "COLUMN_TYPE_CHANGED",
          message: "type-refused",
        },
      ],
    });
    mockApi([LINE_ITEMS_FIELD], () => Promise.reject(refusal));
    renderPage();
    const dialog = await openEdit();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );
    expect(
      await within(cards(dialog)[1] as HTMLElement).findByText("type-refused"),
    ).toBeTruthy();
    expect(
      within(cards(dialog)[0] as HTMLElement).queryByText("type-refused"),
    ).toBeNull();
  });
});
