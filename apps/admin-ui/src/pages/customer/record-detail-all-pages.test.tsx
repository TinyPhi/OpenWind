import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import "../../i18n.js";

// The children and relations lists are cursor-paginated (50 rows by default, 100 at most). The ticket page
// shows a total and a closed/total progress, so it must read every page.

const ID = "rec-1";
const TOTAL = 120;
const NOW = "2026-10-01T12:00:00.000Z";

vi.mock("../../authProvider.js", () => ({
  userManager: {
    getUser: () =>
      Promise.resolve({
        profile: {
          sub: "admin-1",
          "urn:zitadel:iam:org:project:roles": { admin: {} },
        },
      }),
  },
}));

vi.mock("../../entity-type-context.js", () => {
  const type = { id: "et-1", name: "Ticket", plural: "Tickets" };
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

const mockFetch = vi.fn(
  (_url: string): Promise<unknown> => Promise.resolve({ data: [] }),
);
vi.mock("../../lib/api.js", () => ({
  API_URL: "/api",
  fetchWithAuth: (url: string) => mockFetch(url),
}));

const { CustomerRecordDetail } = await import("./record-detail.js");

function ticket(id: string, currentState: string | null = null): unknown {
  return {
    id,
    entityTypeId: "et-1",
    workflowId: null,
    currentState,
    fields: { title: id },
    createdAt: NOW,
    updatedAt: NOW,
    assignedTo: null,
    dueDate: null,
    deletedAt: null,
    createdBy: "admin-1",
    canAddChildren: true, // shows the sub-tasks tab
  };
}

/**
 * Pages like the API: 50 rows unless asked for more, 100 at most, with a cursor while rows remain, and the
 * cursor's own row listed again first.
 */
function page(rows: unknown[], params: URLSearchParams): unknown {
  const limit = Number(params.get("limit") ?? 50);
  if (limit > 100) throw new Error("limit over the API's maximum");
  const cursor = Number(params.get("cursor") ?? 0);
  const start = Math.max(cursor - 1, 0);
  const end = start + limit;
  return {
    data: rows.slice(start, end),
    nextCursor: end < rows.length ? String(end) : null,
  };
}

// Only the sub-tasks past the first 100 are closed, so a partial list reads as "nothing closed".
const CHILDREN = Array.from({ length: TOTAL }, (_, i) =>
  ticket(`child-${String(i)}`, i >= 100 ? "closed" : "open"),
);
const LINKS = Array.from({ length: TOTAL }, (_, i) => ({
  id: `rel-${String(i)}`,
  toInstanceId: `linked-${String(i)}`,
  createdAt: NOW,
}));

describe("CustomerRecordDetail — every page of sub-tasks and linked tickets", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockFetch.mockImplementation((raw) => {
      const url = new URL(raw, "http://x");
      if (url.pathname === `/api/entities/${ID}/children`) {
        return Promise.resolve(page(CHILDREN, url.searchParams));
      }
      if (url.pathname === `/api/entities/${ID}/relations`) {
        const rows =
          url.searchParams.get("relationType") === "references" ? LINKS : [];
        return Promise.resolve(page(rows, url.searchParams));
      }
      const single = /^\/api\/entities\/([^/]+)$/.exec(url.pathname);
      if (single?.[1]) return Promise.resolve({ data: ticket(single[1]) });
      return Promise.resolve({ data: [] });
    });
  });
  afterEach(() => cleanup());

  function tab(name: RegExp): HTMLElement {
    const el = screen
      .getAllByRole("button")
      .find((b) => name.test(b.textContent) && b.querySelector("span"));
    if (!el) throw new Error(`tab ${String(name)} not found`);
    return el;
  }

  it("counts all of them, and all the closed ones in the progress", async () => {
    const { container } = render(
      <MemoryRouter initialEntries={[`/records/ticket/${ID}`]}>
        <Routes>
          <Route
            path="/records/:typeSlug/:id"
            element={<CustomerRecordDetail />}
          />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      const counts = [...container.querySelectorAll(".rcd-tab-count")].map(
        (c) => c.textContent,
      );
      // Sub-tasks and linked tickets.
      expect(counts.filter((c) => c === String(TOTAL))).toHaveLength(2);
    });

    fireEvent.click(tab(/sub-?tasks/i));
    expect(await screen.findByText(`20/${String(TOTAL)}`)).toBeTruthy();
  });
});
