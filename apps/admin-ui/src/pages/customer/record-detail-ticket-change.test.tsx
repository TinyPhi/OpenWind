import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import "../../i18n.js";

// The ticket page stays on the same route element when the person opens another ticket from it
// (parent chip, linked ticket, sub-task). Nothing typed or shown for the first ticket may reach the second.

const ADMIN = "u-admin";
const TYPE_ID = "et-1";
const A = "rec-a";
const B = "rec-b";

vi.mock("../../authProvider.js", () => ({
  userManager: {
    getUser: () =>
      Promise.resolve({
        profile: {
          sub: ADMIN,
          email: "admin@example.com",
          "urn:zitadel:iam:org:project:roles": { admin: {} },
        },
      }),
  },
}));

vi.mock("../../entity-type-context.js", () => {
  const type = { id: TYPE_ID, name: "Ticket", plural: "Tickets" };
  return {
    useEntityTypes: () => ({
      getTypeBySlug: () => type,
      getTypeById: () => type,
    }),
    toTypeSlug: (s: string) => s.toLowerCase(),
  };
});

vi.mock("../../lib/notifications-client.js", () => ({
  subscribeToTicketRoom: () => () => undefined,
}));

type Init = { method?: string; body?: string } | undefined;
const mockFetch = vi.fn(
  (_url: string, _init?: Init): Promise<unknown> =>
    Promise.resolve({ data: [] }),
);
vi.mock("../../lib/api.js", () => ({
  API_URL: "/api",
  fetchWithAuth: (url: string, init?: Init) => mockFetch(url, init),
}));

const { CustomerRecordDetail } = await import("./record-detail.js");

const inDays = (days: number): string =>
  new Date(Date.now() + days * 86_400_000).toISOString();

function ticket(id: string, title: string, dueDate: string): unknown {
  return {
    id,
    entityTypeId: TYPE_ID,
    workflowId: null,
    currentState: null,
    fields: { title },
    createdAt: inDays(-1),
    updatedAt: inDays(-1),
    assignedTo: null,
    dueDate,
    createdBy: ADMIN,
    severity: "medium",
  };
}

const TICKETS: Record<string, unknown> = {
  [A]: ticket(A, "Ticket A", inDays(5)),
  [B]: ticket(B, "Ticket B", inDays(20)),
};

function mockTickets(): void {
  mockFetch.mockImplementation((url, init) => {
    if (init?.method === "PATCH") return Promise.resolve({ data: {} });
    const id = url.replace("/api/entities/", "");
    if (TICKETS[id]) return Promise.resolve({ data: TICKETS[id] });
    if (url === `/api/entity-types/${TYPE_ID}/fields`) {
      return Promise.resolve({
        data: [
          {
            id: "f-title",
            name: "title",
            label: "Title",
            fieldType: "text",
            isRequired: true,
            isSystem: true,
            config: {},
          },
        ],
      });
    }
    return Promise.resolve({ data: [] });
  });
}

function patches(): Array<{ url: string; body: Record<string, unknown> }> {
  return mockFetch.mock.calls
    .filter(([, init]) => init?.method === "PATCH")
    .map(([url, init]) => ({
      url,
      body: JSON.parse(init?.body ?? "{}") as Record<string, unknown>,
    }));
}

function renderTicketA(): void {
  render(
    <MemoryRouter initialEntries={[`/records/ticket/${A}`]}>
      <Link to={`/records/ticket/${B}`}>open B</Link>
      <Routes>
        <Route
          path="/records/:typeSlug/:id"
          element={<CustomerRecordDetail />}
        />
      </Routes>
    </MemoryRouter>,
  );
}

function openEdit(): void {
  fireEvent.click(screen.getByRole("button", { name: "More actions" }));
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
}

describe("CustomerRecordDetail — opening another ticket from a ticket", () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });
  afterEach(() => cleanup());

  it("does not carry an open edit onto the next ticket", async () => {
    mockTickets();
    renderTicketA();
    await screen.findByRole("heading", { name: "Ticket A" });
    openEdit();
    fireEvent.change(screen.getByDisplayValue("Ticket A"), {
      target: { value: "Changed A" },
    });

    fireEvent.click(screen.getByText("open B"));
    await screen.findByRole("heading", { name: "Ticket B" });

    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();

    // Editing B starts from B's own values, and saves those.
    openEdit();
    expect(screen.queryByDisplayValue("Changed A")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()[0]?.url).toBe(`/api/entities/${B}`);
    expect(patches()[0]?.body.fields).toEqual({ title: "Ticket B" });
    expect(patches()[0]?.body).not.toHaveProperty("dueDate");
  });

  it("does not save a due date typed on one ticket to the next", async () => {
    mockTickets();
    renderTicketA();
    await screen.findByRole("heading", { name: "Ticket A" });
    fireEvent.change(screen.getByLabelText("Sidebar due date"), {
      target: { value: `${inDays(9).slice(0, 10)}T10:00` },
    });

    fireEvent.click(screen.getByText("open B"));
    await screen.findByRole("heading", { name: "Ticket B" });
    await new Promise((r) => setTimeout(r, 600)); // past the 400 ms debounce

    expect(patches()).toEqual([]);
  });

  it("offers to request access to the next ticket after a request for the first", async () => {
    mockFetch.mockImplementation((url, init) =>
      url === `/api/entities/${A}` || url === `/api/entities/${B}`
        ? Promise.reject(Object.assign(new Error("Not found"), { status: 404 }))
        : Promise.resolve({ data: init?.method === "POST" ? {} : [] }),
    );
    renderTicketA();
    fireEvent.click(
      await screen.findByRole("button", { name: "Request Access" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /Request Access|Requesting/ }),
      ).toBeNull(),
    );

    fireEvent.click(screen.getByText("open B"));

    expect(
      await screen.findByRole("button", { name: "Request Access" }),
    ).toBeTruthy();
  });
});
