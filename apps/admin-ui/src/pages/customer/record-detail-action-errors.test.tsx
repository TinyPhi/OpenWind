import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import "../../i18n.js";
import { clearUsersCache } from "../../lib/use-users.js";

// fetchWithAuth reports only 5xx and network failures globally. A refusal (4xx) of an action on the ticket
// page must be shown by the page itself, and a 5xx must not be shown a second time.

const ID = "rec-1";
const NOW = "2026-10-01T12:00:00.000Z";
const REFUSED = "You may not do this";

let roles: string[] = ["admin"];
vi.mock("../../authProvider.js", () => ({
  userManager: {
    getUser: () =>
      Promise.resolve({
        profile: {
          sub: "viewer",
          email: "viewer@example.com",
          "urn:zitadel:iam:org:project:roles": Object.fromEntries(
            roles.map((r) => [r, {}]),
          ),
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

type Init = { method?: string } | undefined;
const mockFetch = vi.fn(
  (_url: string, _init?: Init): Promise<unknown> =>
    Promise.resolve({ data: [] }),
);
vi.mock("../../lib/api.js", () => ({
  API_URL: "/api",
  fetchWithAuth: (url: string, init?: Init) => mockFetch(url, init),
}));

const { CustomerRecordDetail } = await import("./record-detail.js");

function ticket(id: string): unknown {
  return {
    id,
    entityTypeId: "et-1",
    workflowId: null,
    currentState: null,
    fields: { title: id },
    createdAt: NOW,
    updatedAt: NOW,
    assignedTo: null,
    dueDate: null,
    deletedAt: null,
    createdBy: "owner",
    severity: "medium",
    parentId: id === ID ? "parent-1" : null,
  };
}

const USERS = ["owner", "helper"].map((userId) => ({
  userId,
  email: `${userId}@example.com`,
  displayName: userId === "owner" ? "Olive Owner" : "Henry Helper",
}));

/** Reads work; every write is refused with `status`. */
function refuseWrites(status: number): void {
  mockFetch.mockImplementation((raw, init) => {
    if (init?.method && init.method !== "GET") {
      return Promise.reject(Object.assign(new Error(REFUSED), { status }));
    }
    const url = new URL(raw, "http://x");
    const path = url.pathname.replace("/api", "");
    const answers: Record<string, unknown[]> = {
      "/users": USERS,
      [`/entities/${ID}/tags`]: [
        { id: "tag-1", tagText: "urgent", createdBy: "owner", createdAt: NOW },
      ],
      [`/entities/${ID}/access`]: [
        { userId: "owner", level: "read_write", tag: "creator" },
        { userId: "helper", level: "read_comment", tag: "manual" },
      ],
      [`/entities/${ID}/access-requests`]: [
        {
          id: "req-1",
          requesterId: "someone",
          requestedLevel: "read_only",
          status: "pending",
          resolvedBy: null,
          resolvedAt: null,
          createdAt: NOW,
        },
      ],
      [`/entities/${ID}/relations`]:
        url.searchParams.get("relationType") === "references"
          ? [{ id: "rel-1", toInstanceId: "linked-1", createdAt: NOW }]
          : [],
    };
    const answer = answers[path];
    if (answer) return Promise.resolve({ data: answer });
    const single = /^\/entities\/([^/]+)$/.exec(path);
    if (single?.[1]) return Promise.resolve({ data: ticket(single[1]) });
    return Promise.resolve({ data: [] });
  });
}

function writes(): number {
  return mockFetch.mock.calls.filter(
    ([, init]) => init?.method && init.method !== "GET",
  ).length;
}

const click = async (name: string | RegExp): Promise<void> => {
  fireEvent.click(await screen.findByRole("button", { name }));
};

/** The "×" buttons are named by their title. */
const clickTitle = async (title: string): Promise<void> => {
  fireEvent.click(await screen.findByTitle(title));
};

async function pickOption(trigger: RegExp, option: string): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name: trigger }));
  const menu = document.querySelector<HTMLElement>(".asgn-menu");
  if (!menu) throw new Error("menu not open");
  fireEvent.click(within(menu).getByText(option));
}

const ACTIONS: Array<[string, () => Promise<void>]> = [
  ["assigning", () => pickOption(/Unassigned$/, "Henry Helper")],
  ["changing the severity", () => pickOption(/^Medium$/, "High")],
  ["removing a tag", () => clickTitle("Remove tag")],
  [
    "changing the due date",
    async () => {
      fireEvent.change(await screen.findByLabelText("Sidebar due date"), {
        target: { value: "2099-01-01T10:00" },
      });
    },
  ],
  ["detaching from the parent", () => clickTitle("Detach from parent")],
  [
    "removing a link",
    async () => {
      await click(/^Linked/);
      await click("Unlink");
      await click("Remove link");
    },
  ],
  [
    "changing someone's access",
    async () => {
      await click("Change access");
      await click("Save changes");
    },
  ],
  [
    "reviewing an access request",
    async () => {
      await click(/^Access Requests/);
      await click("Review");
      await click("Approve");
    },
  ],
];

function renderTicket(): void {
  render(
    <MemoryRouter initialEntries={[`/records/ticket/${ID}`]}>
      <Routes>
        <Route
          path="/records/:typeSlug/:id"
          element={<CustomerRecordDetail />}
        />
      </Routes>
    </MemoryRouter>,
  );
}

describe("CustomerRecordDetail — a refused action says why", () => {
  beforeEach(() => {
    roles = ["admin"];
    clearUsersCache();
    mockFetch.mockReset();
  });
  afterEach(() => cleanup());

  it.each(ACTIONS)("shows the reason when %s is refused", async (_, act) => {
    refuseWrites(403);
    renderTicket();
    await act();

    expect(await screen.findByText(new RegExp(REFUSED))).toBeTruthy();
    // The dialog the action came from no longer covers the message.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector(".modal-overlay")).toBeNull();
  });

  it("shows the reason on the blocking screen when asking for access is refused", async () => {
    roles = ["user"];
    refuseWrites(409);
    renderTicket();
    await screen.findByText("Access Restricted");
    await click("Request Access");
    await click("Send Request");

    const alert = await screen.findByText(REFUSED);
    expect(alert.closest(".rcd-access-overlay")).not.toBeNull();
    expect(screen.getAllByText(new RegExp(REFUSED))).toHaveLength(1);
  });

  it("leaves a server error to the global banner", async () => {
    refuseWrites(500);
    renderTicket();
    await clickTitle("Remove tag");

    await waitFor(() => expect(writes()).toBe(1));
    // The button is enabled again once the failure has been handled.
    await waitFor(() =>
      expect(screen.getByTitle("Remove tag").hasAttribute("disabled")).toBe(
        false,
      ),
    );
    expect(screen.queryByText(new RegExp(REFUSED))).toBeNull();
  });
});
