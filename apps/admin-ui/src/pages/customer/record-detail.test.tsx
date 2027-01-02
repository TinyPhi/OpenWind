import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import {
  act,
  render,
  screen,
  waitFor,
  cleanup,
  fireEvent,
} from "@testing-library/react";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import "../../i18n.js";

// An access request must
// reach the ticket's admin/agent/workflow-admin viewers live (WebSocket push)
// AND on initial page load, not only when the Access Requests tab is
// manually clicked. This regressed once already: both the mount-time
// preload effect and the live-push handler in record-detail.tsx checked only
// `isOwner` (creator/assignee), silently excluding admin/agent viewers who
// aren't personally the creator or assignee of the ticket they're viewing —
// even though the tab itself was already visible to them.

const RECORD_ID = "rec-1";
const ENTITY_TYPE_ID = "et-1";
const OTHER_USER = "u-someone-else";
const ADMIN_USER = "u-admin-viewer";

let mockProfileRoles: string[] = ["user"];
let mockUserId = OTHER_USER;

vi.mock("../../authProvider.js", () => ({
  userManager: {
    getUser: () =>
      Promise.resolve({
        profile: {
          sub: mockUserId,
          email: "viewer@example.com",
          "urn:zitadel:iam:org:project:roles": Object.fromEntries(
            mockProfileRoles.map((r) => [r, {}]),
          ),
        },
      } as unknown),
  },
}));

vi.mock("../../entity-type-context.js", () => ({
  useEntityTypes: () => ({
    getTypeBySlug: () => ({
      id: ENTITY_TYPE_ID,
      name: "Ticket",
      plural: "Tickets",
    }),
    getTypeById: () => ({
      id: ENTITY_TYPE_ID,
      name: "Ticket",
      plural: "Tickets",
    }),
  }),
  toTypeSlug: (s: string) => s.toLowerCase(),
}));

vi.mock("../../hooks/use-file-upload.js", () => ({
  useFileUpload: () => ({
    stagedFiles: [],
    addFiles: vi.fn(),
    removeFile: vi.fn(),
    clearFiles: vi.fn(),
    pendingCount: 0,
    cleanFileIds: [],
  }),
}));

type PushHandler = (msg: unknown) => void;
let capturedRoomHandler: PushHandler | null = null;
const mockUnsubscribe = vi.fn();

vi.mock("../../lib/notifications-client.js", () => ({
  subscribeToTicketRoom: (_instanceId: string, handler: PushHandler) => {
    capturedRoomHandler = handler;
    return mockUnsubscribe;
  },
}));

const mockFetchWithAuth = vi.fn(
  (_url: string, _init?: unknown): Promise<unknown> => {
    throw new Error("unhandled fetchWithAuth URL in test — add a branch below");
  },
);
vi.mock("../../lib/api.js", () => ({
  API_URL: "/api",
  fetchWithAuth: (url: string, init?: unknown) => mockFetchWithAuth(url, init),
}));

const { CustomerRecordDetail } = await import("./record-detail.js");
const { clearCoverageCache } = await import("../../lib/oncall-coverage.js");
const { clearUsersCache } = await import("../../lib/use-users.js");

const BASE_RECORD = {
  id: RECORD_ID,
  entityTypeId: ENTITY_TYPE_ID,
  workflowId: null,
  currentState: null,
  fields: { subject: "Test ticket" },
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  assignedTo: null,
  dueDate: null,
  createdBy: OTHER_USER,
};

function mockRoutesForAccessRequests(
  accessRequests: Array<{
    id: string;
    requesterId: string;
    requestedLevel: string;
    status: "pending" | "approved" | "rejected";
    resolvedBy: string | null;
    resolvedAt: string | null;
    createdAt: string;
  }>,
): void {
  mockFetchWithAuth.mockImplementation((url: string) => {
    if (url === `/api/entities/${RECORD_ID}`) {
      return Promise.resolve({ data: BASE_RECORD });
    }
    if (url === `/api/entity-types/${ENTITY_TYPE_ID}/fields`) {
      return Promise.resolve({ data: [] });
    }
    if (url === "/api/users") {
      return Promise.resolve({ data: [] });
    }
    if (url === `/api/entities/${RECORD_ID}/access`) {
      return Promise.resolve({ data: [] });
    }
    if (url === `/api/entities/${RECORD_ID}/access-requests`) {
      return Promise.resolve({ data: accessRequests });
    }
    if (url.startsWith(`/api/entities/${RECORD_ID}/transitions/history`)) {
      return Promise.resolve({ data: [] });
    }
    if (url === `/api/entities/${RECORD_ID}/attachments`) {
      return Promise.resolve({ data: [] });
    }
    if (url === `/api/entities/${RECORD_ID}/children`) {
      return Promise.resolve({ data: [] });
    }
    if (url === `/api/entities/${RECORD_ID}/references`) {
      return Promise.resolve({ data: [] });
    }
    // Anything else (workflow lookups, alerts, etc.) — safe empty default.
    return Promise.resolve({ data: [] });
  });
}

function renderRecordDetail(
  initialEntries: Array<string | { pathname: string; state?: unknown }> = [
    `/records/ticket/${RECORD_ID}`,
  ],
): void {
  render(
    <MemoryRouter initialEntries={initialEntries}>
      <Routes>
        <Route
          path="/records/:typeSlug/:id"
          element={<CustomerRecordDetail />}
        />
      </Routes>
    </MemoryRouter>,
  );
}

// team_id is a virtual field (config.virtual, PR #975 review): the team shows through the
// assign control as "Team: <name>" (get.ts resolves `teamName`), never as a grid row.
describe("CustomerRecordDetail — team_id is virtual", () => {
  beforeEach(() => {
    capturedRoomHandler = null;
  });
  afterEach(() => cleanup());

  it("leaves the virtual team_id field out of the grid and never shows the raw id", async () => {
    mockFetchWithAuth.mockImplementation((url: string) => {
      if (url === `/api/entities/${RECORD_ID}`) {
        return Promise.resolve({
          data: {
            ...BASE_RECORD,
            fields: { subject: "Test ticket", team_id: "team-uuid-1" },
            teamName: "Dev Team",
          },
        });
      }
      if (url === `/api/entity-types/${ENTITY_TYPE_ID}/fields`) {
        return Promise.resolve({
          data: [
            {
              id: "f-team",
              name: "team_id",
              label: "Team",
              fieldType: "text",
              isRequired: false,
              isSystem: false,
              config: { virtual: true },
            },
          ],
        });
      }
      return Promise.resolve({ data: [] });
    });

    renderRecordDetail();

    await waitFor(() =>
      expect(screen.getAllByText(/Dev Team/).length).toBeGreaterThan(0),
    );
    expect(screen.queryByText("team-uuid-1")).toBeNull();
    const gridLabels = [...document.querySelectorAll(".rcd-field-lbl")];
    expect(gridLabels.some((el) => el.textContent === "Team")).toBe(false);
  });
});

describe("CustomerRecordDetail — formula fields without a value (#1246)", () => {
  afterEach(() => {
    cleanup();
    mockFetchWithAuth.mockReset();
  });

  it("shows 'Not calculated' for an empty formula field and a dash for other empty fields", async () => {
    mockFetchWithAuth.mockImplementation((url: string) => {
      if (url === `/api/entities/${RECORD_ID}`) {
        return Promise.resolve({
          data: { ...BASE_RECORD, fields: { subject: "Test ticket" } },
        });
      }
      if (url === `/api/entity-types/${ENTITY_TYPE_ID}/fields`) {
        return Promise.resolve({
          data: [
            {
              id: "f-calc",
              name: "calc",
              label: "Margin",
              fieldType: "formula",
              isRequired: false,
              isSystem: false,
              config: {},
            },
            {
              id: "f-note",
              name: "note",
              label: "Note",
              fieldType: "text",
              isRequired: false,
              isSystem: false,
              config: {},
            },
          ],
        });
      }
      return Promise.resolve({ data: [] });
    });

    renderRecordDetail();

    await waitFor(() =>
      expect(screen.getAllByText("Not calculated")).toHaveLength(1),
    );
    const valueOf = (label: string): string | undefined => {
      const lbl = [...document.querySelectorAll(".rcd-field-lbl")].find(
        (el) => el.textContent === label,
      );
      return lbl?.nextElementSibling?.textContent ?? undefined;
    };
    expect(valueOf("Margin")).toBe("Not calculated");
    expect(valueOf("Note")).toBe("—");
  });
});

describe("CustomerRecordDetail — access denied accessibility", () => {
  afterEach(() => {
    cleanup();
    mockFetchWithAuth.mockReset();
    mockProfileRoles = ["user"];
    mockUserId = OTHER_USER;
  });

  it("announces the blocking state as a labelled modal and moves focus to its title", async () => {
    mockFetchWithAuth.mockImplementation((url: string) => {
      if (url === `/api/entities/${RECORD_ID}`) {
        return Promise.resolve({ data: BASE_RECORD });
      }
      if (url === `/api/entities/${RECORD_ID}/access`) {
        return Promise.resolve({
          data: [
            {
              userId: "u-authorized-viewer",
              level: "read_only",
              tag: "manual",
            },
          ],
        });
      }
      return Promise.resolve({ data: [] });
    });

    renderRecordDetail();

    const dialog = await screen.findByRole("dialog", {
      name: "Access Restricted",
    });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.textContent).toContain(
      "You don't have access to this ticket.",
    );
    expect(screen.getByRole("heading", { name: "Access Restricted" })).toBe(
      document.activeElement,
    );
  });
});

describe("CustomerRecordDetail — Access Requests tab (ui-feature-checklist §2.9/§2.10)", () => {
  beforeEach(() => {
    capturedRoomHandler = null;
  });

  afterEach(() => {
    cleanup();
    mockFetchWithAuth.mockReset();
    mockUnsubscribe.mockReset();
    mockProfileRoles = ["user"];
    mockUserId = OTHER_USER;
  });

  it("shows the tab and preloads the list for an admin/agent viewer who is not the ticket's creator or assignee", async () => {
    mockUserId = ADMIN_USER;
    mockProfileRoles = ["agent"];
    mockRoutesForAccessRequests([
      {
        id: "req-1",
        requesterId: "u-requester",
        requestedLevel: "read_comment",
        status: "pending",
        resolvedBy: null,
        resolvedAt: null,
        createdAt: new Date().toISOString(),
      },
    ]);

    renderRecordDetail();

    expect(await screen.findByText("Access Requests")).toBeDefined();

    // Regression guard: this must be fetched on mount, without clicking the
    // tab — a prior bug gated this preload on `isOwner` alone (creator/
    // assignee), which silently excluded every admin/agent viewer.
    await waitFor(() => {
      expect(
        mockFetchWithAuth.mock.calls.some(
          ([url]) => url === `/api/entities/${RECORD_ID}/access-requests`,
        ),
      ).toBe(true);
    });

    await waitFor(() => {
      expect(screen.getByText("1")).toBeDefined();
    });
  });

  it("does not show the Access Requests tab for a plain user with no relationship to the ticket", async () => {
    mockUserId = "u-random-viewer";
    mockProfileRoles = ["user"];
    mockRoutesForAccessRequests([]);

    renderRecordDetail();

    // "Comments" is the default active tab, always rendered once the record
    // has loaded — a reliable "page finished loading" signal here.
    await screen.findByText("Comments");
    expect(screen.queryByText("Access Requests")).toBeNull();

    // Never fetched either — a plain viewer has no business seeing pending
    // requests for a ticket they don't own or administer.
    expect(
      mockFetchWithAuth.mock.calls.some(
        ([url]) => url === `/api/entities/${RECORD_ID}/access-requests`,
      ),
    ).toBe(false);
  });

  it("live WebSocket push (access_request.created) refreshes the list for an admin/agent viewer without any tab click", async () => {
    mockUserId = ADMIN_USER;
    mockProfileRoles = ["admin"];
    mockRoutesForAccessRequests([]);

    renderRecordDetail();
    await screen.findByText("Access Requests");

    await waitFor(() => {
      expect(capturedRoomHandler).not.toBeNull();
    });

    // A second request now exists server-side — simulate the room push that
    // announces it, then confirm the component re-fetches the list live.
    mockFetchWithAuth.mockImplementation((url: string) => {
      if (url === `/api/entities/${RECORD_ID}/access-requests`) {
        return Promise.resolve({
          data: [
            {
              id: "req-2",
              requesterId: "u-new-requester",
              requestedLevel: "read_write",
              status: "pending",
              resolvedBy: null,
              resolvedAt: null,
              createdAt: new Date().toISOString(),
            },
          ],
        });
      }
      return Promise.resolve({ data: [] });
    });

    capturedRoomHandler?.({
      type: "access_request.created",
      instanceId: RECORD_ID,
      request: {
        id: "req-2",
        requestedBy: "u-new-requester",
        status: "pending",
        createdAt: new Date().toISOString(),
      },
    });

    await waitFor(() => {
      expect(screen.getByText("1")).toBeDefined();
    });
  });

  it("live WebSocket push for a different ticket's room is ignored", async () => {
    mockUserId = ADMIN_USER;
    mockProfileRoles = ["admin"];
    mockRoutesForAccessRequests([]);

    renderRecordDetail();
    await screen.findByText("Access Requests");
    await waitFor(() => expect(capturedRoomHandler).not.toBeNull());

    const callsBefore = mockFetchWithAuth.mock.calls.length;

    capturedRoomHandler?.({
      type: "access_request.created",
      instanceId: "some-other-ticket",
      request: {
        id: "req-3",
        requestedBy: "u-someone",
        status: "pending",
        createdAt: new Date().toISOString(),
      },
    });

    // Give any (incorrect) async refetch a chance to fire before asserting
    // it didn't.
    await new Promise((r) => setTimeout(r, 20));
    expect(mockFetchWithAuth.mock.calls.length).toBe(callsBefore);
  });
});

// 2026-09-22 fix — a ticket team-assigned at creation lands here unassigned
// (resolve_oncall resolves asynchronously); its system summary comment is a
// comment.created push like any other, and was previously handled only by
// refreshComments(), leaving assignedTo stale until a manual page refresh.
describe("CustomerRecordDetail — live comment push also refreshes the record (assignedTo)", () => {
  beforeEach(() => {
    capturedRoomHandler = null;
  });

  afterEach(() => {
    cleanup();
    mockFetchWithAuth.mockReset();
    mockUnsubscribe.mockReset();
    mockProfileRoles = ["user"];
    mockUserId = OTHER_USER;
  });

  it("re-fetches the record (picking up a newly-set assignedTo) when a comment.created push arrives for this ticket", async () => {
    mockRoutesForAccessRequests([]);
    renderRecordDetail();
    await screen.findByText("Comments");
    await waitFor(() => expect(capturedRoomHandler).not.toBeNull());

    const callsBefore = mockFetchWithAuth.mock.calls.filter(
      ([url]) => url === `/api/entities/${RECORD_ID}`,
    ).length;

    // resolve_oncall has now assigned the ticket; simulate its system
    // comment's push arriving before any manual refresh.
    mockFetchWithAuth.mockImplementation((url: string) => {
      if (url === `/api/entities/${RECORD_ID}`) {
        return Promise.resolve({
          data: { ...BASE_RECORD, assignedTo: "u-oncall-primary" },
        });
      }
      if (url === `/api/entities/${RECORD_ID}/comments`) {
        return Promise.resolve({ data: [] });
      }
      return Promise.resolve({ data: [] });
    });

    capturedRoomHandler?.({
      type: "comment.created",
      instanceId: RECORD_ID,
      commentId: "c-1",
      actorId: "system",
    });

    await waitFor(() => {
      const callsAfter = mockFetchWithAuth.mock.calls.filter(
        ([url]) => url === `/api/entities/${RECORD_ID}`,
      ).length;
      expect(callsAfter).toBeGreaterThan(callsBefore);
    });
  });

  it("live comment.created push for a different ticket's room does not re-fetch this record", async () => {
    mockRoutesForAccessRequests([]);
    renderRecordDetail();
    await screen.findByText("Comments");
    await waitFor(() => expect(capturedRoomHandler).not.toBeNull());

    const callsBefore = mockFetchWithAuth.mock.calls.length;

    capturedRoomHandler?.({
      type: "comment.created",
      instanceId: "some-other-ticket",
      commentId: "c-2",
      actorId: "system",
    });

    await new Promise((r) => setTimeout(r, 20));
    expect(mockFetchWithAuth.mock.calls.length).toBe(callsBefore);
  });
});

describe("CustomerRecordDetail — History tab access-event rendering (ui-feature-checklist §3.3)", () => {
  afterEach(() => {
    cleanup();
    mockFetchWithAuth.mockReset();
    mockProfileRoles = ["user"];
    mockUserId = OTHER_USER;
  });

  it("renders access_grant/access_update/access_revoke/access_reject as distinct lines, not a generic update/transition", async () => {
    mockUserId = ADMIN_USER;
    mockProfileRoles = ["admin"];

    const historyEvents = [
      {
        id: "ev-grant",
        fromState: null,
        toState: "",
        actorId: ADMIN_USER,
        triggeredAt: new Date().toISOString(),
        metadata: {
          type: "access_grant",
          targetUserId: "u-target",
          level: "read_write",
        },
      },
      {
        id: "ev-reject",
        fromState: null,
        toState: "",
        actorId: ADMIN_USER,
        triggeredAt: new Date().toISOString(),
        metadata: {
          type: "access_reject",
          targetUserId: "u-target",
          level: "read_comment",
        },
      },
      {
        id: "ev-request",
        fromState: null,
        toState: "",
        actorId: "u-requester",
        triggeredAt: new Date().toISOString(),
        metadata: {
          type: "access_request",
          level: "read_write",
        },
      },
      {
        id: "ev-link-removed",
        fromState: null,
        toState: "",
        actorId: ADMIN_USER,
        triggeredAt: new Date().toISOString(),
        metadata: {
          type: "link_removed",
          counterpartId: "22222222-2222-2222-2222-222222222222",
          relationType: "blocks",
        },
      },
      {
        id: "ev-file-downloaded",
        fromState: null,
        toState: "",
        actorId: ADMIN_USER,
        triggeredAt: new Date().toISOString(),
        metadata: {
          type: "file_downloaded",
          fileId: "file-1",
          originalName: "report.pdf",
        },
      },
      {
        id: "ev-file-viewed",
        fromState: null,
        toState: "",
        actorId: ADMIN_USER,
        triggeredAt: new Date().toISOString(),
        metadata: {
          type: "file_viewed",
          fileId: "file-2",
          originalName: "photo.png",
        },
      },
    ];

    mockFetchWithAuth.mockImplementation((url: string) => {
      if (url === `/api/entities/${RECORD_ID}`) {
        return Promise.resolve({ data: BASE_RECORD });
      }
      if (url === `/api/entity-types/${ENTITY_TYPE_ID}/fields`) {
        return Promise.resolve({ data: [] });
      }
      if (url === "/api/users") {
        return Promise.resolve({ data: [] });
      }
      if (url === `/api/entities/${RECORD_ID}/access`) {
        return Promise.resolve({ data: [] });
      }
      if (url === `/api/entities/${RECORD_ID}/access-requests`) {
        return Promise.resolve({ data: [] });
      }
      if (url.includes("eventType=history")) {
        return Promise.resolve({ data: historyEvents });
      }
      if (url.includes("eventType=comment")) {
        return Promise.resolve({ data: [] });
      }
      return Promise.resolve({ data: [] });
    });

    renderRecordDetail();
    await screen.findByText("Comments");

    const historyTab = screen.getByText("History");
    historyTab.click();

    // A future regression that removes the isAccessReject branch would fall
    // through to the generic transition renderer instead — this line
    // wouldn't exist and the grant line's wording would be the only proof
    // the switch ran at all.
    expect(await screen.findByText(/granted/)).toBeDefined();
    expect(await screen.findByText(/rejected.*access request/)).toBeDefined();
    // §3.6 — the request submission itself gets its own distinct line, not
    // just its eventual approval/rejection.
    expect(await screen.findByText(/requested access/)).toBeDefined();
    // §3.1/§3.2 — unlinking a ticket gets its own history line too.
    expect(await screen.findByText(/removed the link to/)).toBeDefined();
    // §3.4 — a file download gets its own history line, distinct from
    // attach/delete.
    expect(await screen.findByText(/downloaded/)).toBeDefined();
    // #1580 — a preview is told apart from a download.
    expect(await screen.findByText(/\bviewed\b/)).toBeDefined();
  });
});

describe("CustomerRecordDetail — regression vectors: error resilience & non-owner access requests", () => {
  beforeEach(() => {
    capturedRoomHandler = null;
  });

  afterEach(() => {
    cleanup();
    mockFetchWithAuth.mockReset();
    mockUnsubscribe.mockReset();
    mockProfileRoles = ["user"];
    mockUserId = OTHER_USER;
  });

  it("renders core record view even if comments and attachments fail with 500", async () => {
    mockFetchWithAuth.mockImplementation((url: string) => {
      if (url === `/api/entities/${RECORD_ID}`) {
        return Promise.resolve({ data: BASE_RECORD });
      }
      if (url === `/api/entity-types/${ENTITY_TYPE_ID}/fields`) {
        return Promise.resolve({
          data: [
            {
              id: "f-subject",
              name: "subject",
              label: "Subject",
              fieldType: "text",
              isRequired: true,
              isSystem: false,
              config: {},
            },
          ],
        });
      }
      if (url === "/api/users") {
        return Promise.resolve({ data: [] });
      }
      if (url === `/api/entities/${RECORD_ID}/access`) {
        return Promise.resolve({ data: [] });
      }
      if (url.startsWith(`/api/entities/${RECORD_ID}/transitions/history`)) {
        return Promise.reject(
          new Error("500 Internal Server Error: comments failed"),
        );
      }
      if (url === `/api/entities/${RECORD_ID}/attachments`) {
        return Promise.reject(
          new Error("500 Internal Server Error: attachments failed"),
        );
      }
      if (url === `/api/entities/${RECORD_ID}/tags`) {
        return Promise.reject(
          new Error("500 Internal Server Error: tags failed"),
        );
      }
      return Promise.resolve({ data: [] });
    });

    renderRecordDetail();

    const titles = await screen.findAllByText("Test ticket");
    expect(titles.length).toBeGreaterThanOrEqual(1);
  });

  it("does not fire comments, attachments, or tags when loadRecord returns 404", async () => {
    mockFetchWithAuth.mockImplementation((url: string) => {
      if (url === `/api/entities/${RECORD_ID}`) {
        const err = new Error("Not Found") as Error & { status: number };
        err.status = 404;
        return Promise.reject(err);
      }
      return Promise.resolve({ data: [] });
    });

    renderRecordDetail();

    expect(
      await screen.findByText("You don't have access to this record"),
    ).toBeDefined();

    const secondaryEndpoints = [
      `/api/entities/${RECORD_ID}/transitions/history`,
      `/api/entities/${RECORD_ID}/attachments`,
      `/api/entities/${RECORD_ID}/tags`,
    ];
    for (const ep of secondaryEndpoints) {
      expect(
        mockFetchWithAuth.mock.calls.some(([url]) => url.startsWith(ep)),
      ).toBe(false);
    }
  });

  it("does not fire comments, attachments, or tags when loadRecord returns 403", async () => {
    mockFetchWithAuth.mockImplementation((url: string) => {
      if (url === `/api/entities/${RECORD_ID}`) {
        const err = new Error("Forbidden") as Error & { status: number };
        err.status = 403;
        return Promise.reject(err);
      }
      return Promise.resolve({ data: [] });
    });

    renderRecordDetail();

    expect(await screen.findByText("Forbidden")).toBeDefined();

    const secondaryEndpoints = [
      `/api/entities/${RECORD_ID}/transitions/history`,
      `/api/entities/${RECORD_ID}/attachments`,
      `/api/entities/${RECORD_ID}/tags`,
    ];
    for (const ep of secondaryEndpoints) {
      expect(
        mockFetchWithAuth.mock.calls.some(([url]) => url.startsWith(ep)),
      ).toBe(false);
    }
  });
});

describe("CustomerRecordDetail — non-owner access requests", () => {
  beforeEach(() => {
    capturedRoomHandler = null;
  });

  afterEach(() => {
    cleanup();
    mockFetchWithAuth.mockReset();
    mockUnsubscribe.mockReset();
    mockProfileRoles = ["user"];
    mockUserId = OTHER_USER;
  });

  it("restores myAccessReqStatus properly for non-owner requesters on access-denied overlay", async () => {
    const REQUESTER_ID = "u-plain-requester";
    mockUserId = REQUESTER_ID;
    mockProfileRoles = ["user"];

    mockFetchWithAuth.mockImplementation((url: string, init?: unknown) => {
      if (url === `/api/entities/${RECORD_ID}`) {
        return Promise.resolve({
          data: {
            ...BASE_RECORD,
            createdBy: "u-owner",
          },
        });
      }
      if (url === `/api/entity-types/${ENTITY_TYPE_ID}/fields`) {
        return Promise.resolve({ data: [] });
      }
      if (url === "/api/users") {
        return Promise.resolve({ data: [] });
      }
      if (url === `/api/entities/${RECORD_ID}/access`) {
        // Owner only, REQUESTER_ID not in access list -> triggers accessDenied
        return Promise.resolve({
          data: [{ userId: "u-owner", level: "admin" }],
        });
      }
      if (url === `/api/entities/${RECORD_ID}/access-requests`) {
        const method = (init as { method?: string } | undefined)?.method;
        if (method === "POST") {
          return Promise.resolve({ data: { id: "req-1" } });
        }
        // Non-owner list endpoint returns 404 (caught gracefully)
        return Promise.reject(new Error("404 Not Found"));
      }
      return Promise.resolve({ data: [] });
    });

    renderRecordDetail();

    // Access restricted overlay appears
    expect(await screen.findByText("Access Restricted")).toBeDefined();
    const requestAccessBtn = screen.getByRole("button", {
      name: /Request Access/i,
    });
    expect(requestAccessBtn).toBeDefined();

    // Click "Request Access" to open confirmation modal
    fireEvent.click(requestAccessBtn);

    // Confirm sending access request
    const sendBtn = await screen.findByRole("button", {
      name: /Send request/i,
    });
    fireEvent.click(sendBtn);

    // Should now display "Access request sent — waiting for owner approval."
    expect(
      await screen.findByText(
        "Access request sent — waiting for owner approval.",
      ),
    ).toBeDefined();

    // Now simulate WebSocket push indicating request was declined
    expect(capturedRoomHandler).not.toBeNull();
    capturedRoomHandler?.({
      type: "access_request.updated",
      instanceId: RECORD_ID,
      request: {
        id: "req-1",
        requestedBy: REQUESTER_ID,
        status: "rejected",
      },
    });

    // Should now display rejection message and "Request Again" button
    expect(
      await screen.findByText(
        "Your access request was declined. You may request again.",
      ),
    ).toBeDefined();
    expect(
      screen.getByRole("button", { name: /Request Again/i }),
    ).toBeDefined();

    // GET /access-requests returns 404 for plain requesters; ensure it was NEVER called
    const getAccessReqCalls = mockFetchWithAuth.mock.calls.filter(
      ([url, init]) =>
        url === `/api/entities/${RECORD_ID}/access-requests` &&
        (!init || (init as { method?: string }).method !== "POST"),
    );
    expect(getAccessReqCalls.length).toBe(0);
  });
});

// accessDenied is derived from accessList rather than held in sticky state,
// so the overlay lifts as soon as an approved requester appears in a
// refreshed list. loadRecord() also runs silently (live comment.created
// push, manual refresh); a transient /access failure there must not wipe the
// list to [] and drop the overlay for a denied viewer, and the list kept on
// failure must never carry over from one record to the next.
describe("CustomerRecordDetail — access-denied overlay across silent refreshes and record navigation", () => {
  const PLAIN_VIEWER = "u-plain-viewer";
  const OTHER_RECORD_ID = "rec-2";
  const OWNER_ENTRY = {
    userId: "u-owner",
    level: "read_write",
    tag: "creator",
  };

  type GateRecord = { subject: string; access: () => Promise<unknown> };

  function mockAccessGateRoutes(records: Record<string, GateRecord>): void {
    mockFetchWithAuth.mockImplementation((url: string) => {
      if (url === `/api/entity-types/${ENTITY_TYPE_ID}/fields`) {
        return Promise.resolve({
          data: [
            {
              id: "f-subject",
              name: "subject",
              label: "Subject",
              fieldType: "text",
              isRequired: true,
              isSystem: false,
              config: {},
            },
          ],
        });
      }
      for (const [recId, rec] of Object.entries(records)) {
        if (url === `/api/entities/${recId}`) {
          return Promise.resolve({
            data: {
              ...BASE_RECORD,
              id: recId,
              createdBy: OWNER_ENTRY.userId,
              fields: { subject: rec.subject },
            },
          });
        }
        if (url === `/api/entities/${recId}/access`) return rec.access();
      }
      return Promise.resolve({ data: [] });
    });
  }

  const deniedAccess = (): Promise<unknown> =>
    Promise.resolve({ data: [OWNER_ENTRY] });
  const failedAccess = (): Promise<unknown> =>
    Promise.reject(new Error("503 Service Unavailable"));

  function pushCommentCreated(): void {
    capturedRoomHandler?.({
      type: "comment.created",
      instanceId: RECORD_ID,
      commentId: "c-live",
      actorId: OWNER_ENTRY.userId,
    });
  }

  beforeEach(() => {
    capturedRoomHandler = null;
    mockUserId = PLAIN_VIEWER;
    mockProfileRoles = ["user"];
  });

  afterEach(() => {
    cleanup();
    mockFetchWithAuth.mockReset();
    mockUnsubscribe.mockReset();
    mockProfileRoles = ["user"];
    mockUserId = OTHER_USER;
  });

  it("shows the Access Restricted overlay for a plain user missing from the ticket's access list", async () => {
    mockAccessGateRoutes({
      [RECORD_ID]: { subject: "Gated ticket", access: deniedAccess },
    });

    renderRecordDetail();

    expect(await screen.findByText("Access Restricted")).toBeDefined();
  });

  it("keeps the overlay when a silent refresh's /access request fails", async () => {
    mockAccessGateRoutes({
      [RECORD_ID]: { subject: "Gated ticket", access: deniedAccess },
    });
    renderRecordDetail();
    await screen.findByText("Access Restricted");
    await waitFor(() => expect(capturedRoomHandler).not.toBeNull());

    // Same tick as setAccessList in loadRecord(), so once the new subject
    // renders the (skipped) access-list update has settled too.
    mockAccessGateRoutes({
      [RECORD_ID]: {
        subject: "Gated ticket (refreshed)",
        access: failedAccess,
      },
    });
    pushCommentCreated();

    await screen.findAllByText("Gated ticket (refreshed)");
    expect(screen.getByText("Access Restricted")).toBeDefined();
  });

  it("lifts the overlay when a silent refresh's access list now includes the viewer", async () => {
    mockAccessGateRoutes({
      [RECORD_ID]: { subject: "Gated ticket", access: deniedAccess },
    });
    renderRecordDetail();
    await screen.findByText("Access Restricted");
    await waitFor(() => expect(capturedRoomHandler).not.toBeNull());

    // The owner approved the request — the refreshed list now has the viewer.
    mockAccessGateRoutes({
      [RECORD_ID]: {
        subject: "Gated ticket (refreshed)",
        access: () =>
          Promise.resolve({
            data: [
              OWNER_ENTRY,
              { userId: PLAIN_VIEWER, level: "read_only", tag: "manual" },
            ],
          }),
      },
    });
    pushCommentCreated();

    await screen.findAllByText("Gated ticket (refreshed)");
    expect(screen.queryByText("Access Restricted")).toBeNull();
  });

  it("does not carry one record's access list onto another when navigating between record ids", async () => {
    mockAccessGateRoutes({
      [RECORD_ID]: { subject: "Gated ticket", access: deniedAccess },
      // Record B's /access fails: with no reset on id change, record A's
      // list (which denies this viewer) would survive and gate record B.
      [OTHER_RECORD_ID]: { subject: "Other ticket", access: failedAccess },
    });

    render(
      <MemoryRouter initialEntries={[`/records/ticket/${RECORD_ID}`]}>
        <Link to={`/records/ticket/${OTHER_RECORD_ID}`}>
          Go to other record
        </Link>
        <Routes>
          <Route
            path="/records/:typeSlug/:id"
            element={<CustomerRecordDetail />}
          />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByText("Access Restricted");

    fireEvent.click(screen.getByText("Go to other record"));

    await screen.findAllByText("Other ticket");
    expect(screen.queryByText("Access Restricted")).toBeNull();
  });

  it("does not fire comments, attachments, or tags when record returns 404", async () => {
    const requestedUrls: string[] = [];
    mockFetchWithAuth.mockImplementation((url: string) => {
      requestedUrls.push(url);
      if (url === `/api/entities/${RECORD_ID}`) {
        return Promise.reject({ status: 404, message: "Record not found" });
      }
      return Promise.resolve({ data: [] });
    });

    renderRecordDetail();

    expect(
      await screen.findByText("You don't have access to this record"),
    ).toBeDefined();

    expect(requestedUrls).toContain(`/api/entities/${RECORD_ID}`);
    expect(
      requestedUrls.some((u) =>
        u.includes("/transitions/history?eventType=comment"),
      ),
    ).toBe(false);
    expect(
      requestedUrls.some((u) =>
        u.includes(`/api/entities/${RECORD_ID}/attachments`),
      ),
    ).toBe(false);
    expect(
      requestedUrls.some((u) => u.includes(`/api/entities/${RECORD_ID}/tags`)),
    ).toBe(false);
  });
});

// docs/specs/oncall-routing.md T19/R9 -- an unassigned ticket whose team has no
// active on-call schedule is flagged for staff.
describe("CustomerRecordDetail — coverage-gap badge (T19)", () => {
  const CURRENT = "/api/admin/on-call-schedules/current";
  const BADGE = "No on-call coverage";

  function mockTicket(
    overrides: Record<string, unknown>,
    teams: Array<{ teamId: string; oncall: unknown }>,
  ): void {
    mockFetchWithAuth.mockImplementation((url: string) => {
      if (url === `/api/entities/${RECORD_ID}`) {
        return Promise.resolve({
          data: {
            ...BASE_RECORD,
            fields: { subject: "Test ticket", team_id: "team-1" },
            ...overrides,
          },
        });
      }
      if (url === CURRENT) {
        return Promise.resolve({
          data: teams.map((t) => ({ ...t, teamName: t.teamId })),
        });
      }
      return Promise.resolve({ data: [] });
    });
  }
  const currentCalls = (): number =>
    mockFetchWithAuth.mock.calls.filter(([url]) => url === CURRENT).length;
  // The header's id chip shows once the record has loaded. The extra tick lets
  // the viewer's roles resolve too, so a "no badge" assertion cannot pass just
  // because it ran before the badge had any chance to appear.
  async function pageLoaded(): Promise<void> {
    await screen.findByText(RECORD_ID.slice(0, 8));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
  }

  beforeEach(() => {
    clearCoverageCache();
    mockProfileRoles = ["agent"];
    mockUserId = ADMIN_USER;
  });
  afterEach(() => {
    cleanup();
    mockFetchWithAuth.mockReset();
    mockProfileRoles = ["user"];
    mockUserId = OTHER_USER;
  });

  it("shows the badge to an agent on an unassigned ticket whose team has no active schedule", async () => {
    mockTicket({ assignedTo: null }, [{ teamId: "team-1", oncall: null }]);

    renderRecordDetail();

    expect(await screen.findByText(BADGE)).toBeTruthy();
  });

  it("does not show it once the ticket has an assignee, and does not even ask", async () => {
    mockTicket({ assignedTo: "u-assignee" }, [
      { teamId: "team-1", oncall: null },
    ]);

    renderRecordDetail();

    await pageLoaded();
    expect(screen.queryByText(BADGE)).toBeNull();
    expect(currentCalls()).toBe(0);
  });

  it("does not show it when the team has an active schedule", async () => {
    mockTicket({ assignedTo: null }, [
      { teamId: "team-1", oncall: { scheduleId: "s-1" } },
    ]);

    renderRecordDetail();

    await waitFor(() => expect(currentCalls()).toBe(1));
    expect(screen.queryByText(BADGE)).toBeNull();
  });

  it("never asks, and never shows it, for a viewer who is not staff", async () => {
    mockProfileRoles = ["user"];
    mockTicket({ assignedTo: null, createdBy: ADMIN_USER }, [
      { teamId: "team-1", oncall: null },
    ]);

    renderRecordDetail();

    await pageLoaded();
    expect(screen.queryByText(BADGE)).toBeNull();
    expect(currentCalls()).toBe(0);
  });

  it("never asks for a workflow admin who holds only the user role (the endpoint is agent/admin-only and would 403)", async () => {
    // isAdminOrAgent on this page also admits the parent workflow's admins, so
    // gating the badge on it would send this viewer's request into a 403.
    mockProfileRoles = ["user"];
    mockUserId = ADMIN_USER;
    mockFetchWithAuth.mockImplementation((url: string) => {
      if (url === `/api/entities/${RECORD_ID}`) {
        return Promise.resolve({
          data: {
            ...BASE_RECORD,
            workflowId: "wf-1",
            assignedTo: null,
            fields: { subject: "Test ticket", team_id: "team-1" },
          },
        });
      }
      if (url.startsWith("/api/workflows/wf-1")) {
        return Promise.resolve({
          data: {
            states: [],
            transitions: [],
            createdBy: ADMIN_USER,
            assignedTo: [],
          },
        });
      }
      if (url === CURRENT) {
        return Promise.resolve({
          data: [{ teamId: "team-1", teamName: "team-1", oncall: null }],
        });
      }
      return Promise.resolve({ data: [] });
    });

    renderRecordDetail();

    await pageLoaded();
    expect(screen.queryByText(BADGE)).toBeNull();
    expect(currentCalls()).toBe(0);
  });

  it("does not show it, or ask, on a deleted ticket", async () => {
    mockTicket({ assignedTo: null, deletedAt: new Date().toISOString() }, [
      { teamId: "team-1", oncall: null },
    ]);

    renderRecordDetail();

    await pageLoaded();
    expect(screen.queryByText(BADGE)).toBeNull();
    expect(currentCalls()).toBe(0);
  });

  describe("by workflow state", () => {
    function mockTicketInState(
      currentState: string,
      states: Array<{ name: string; isTerminal: boolean }>,
    ): void {
      mockFetchWithAuth.mockImplementation((url: string) => {
        if (url === `/api/entities/${RECORD_ID}`) {
          return Promise.resolve({
            data: {
              ...BASE_RECORD,
              workflowId: "wf-1",
              currentState,
              assignedTo: null,
              fields: { subject: "Test ticket", team_id: "team-1" },
            },
          });
        }
        if (url.startsWith("/api/workflows/wf-1")) {
          return Promise.resolve({
            data: {
              states: states.map((st) => ({
                id: st.name,
                label: st.name,
                color: null,
                ...st,
              })),
              transitions: [],
              createdBy: OTHER_USER,
              assignedTo: [],
            },
          });
        }
        if (url === CURRENT) {
          return Promise.resolve({
            data: [{ teamId: "team-1", teamName: "team-1", oncall: null }],
          });
        }
        return Promise.resolve({ data: [] });
      });
    }

    it("shows it on a ticket in a non-terminal state", async () => {
      mockTicketInState("open", [
        { name: "open", isTerminal: false },
        { name: "closed", isTerminal: true },
      ]);

      renderRecordDetail();

      expect(await screen.findByText(BADGE)).toBeTruthy();
    });

    it("does not show it, or ask, on a ticket in a terminal state", async () => {
      mockTicketInState("closed", [
        { name: "open", isTerminal: false },
        { name: "closed", isTerminal: true },
      ]);

      renderRecordDetail();

      await pageLoaded();
      expect(screen.queryByText(BADGE)).toBeNull();
      expect(currentCalls()).toBe(0);
    });

    it("does not show it, or ask, while the ticket's state is not among the workflow's states", async () => {
      // e.g. the states are still loading, or that lookup failed: unknown is
      // treated as "do not flag", so a closed ticket never flashes the badge.
      mockTicketInState("closed", []);

      renderRecordDetail();

      await pageLoaded();
      expect(screen.queryByText(BADGE)).toBeNull();
      expect(currentCalls()).toBe(0);
    });
  });

  it("does not show it on a ticket with no team", async () => {
    mockTicket({ fields: { subject: "Test ticket" }, assignedTo: null }, [
      { teamId: "team-1", oncall: null },
    ]);

    renderRecordDetail();

    await pageLoaded();
    expect(screen.queryByText(BADGE)).toBeNull();
    expect(currentCalls()).toBe(0);
  });
});

// docs/specs/oncall-routing.md T33/R18 -- a ticket whose notification failed on
// a channel in the last 24 hours is flagged for staff.
describe("CustomerRecordDetail — notification failure badge (T33)", () => {
  const FAILURES = `/api/entities/${RECORD_ID}/notification-failures`;
  const failedSms = {
    data: {
      failures: [
        {
          channel: "sms",
          occurredAt: new Date(Date.now() - 600_000).toISOString(),
        },
      ],
    },
  };

  function mockTicket(overrides: Record<string, unknown> = {}): void {
    mockFetchWithAuth.mockImplementation((url: string) => {
      if (url === `/api/entities/${RECORD_ID}`) {
        return Promise.resolve({
          data: {
            ...BASE_RECORD,
            fields: { subject: "Test ticket" },
            ...overrides,
          },
        });
      }
      if (url === FAILURES) return Promise.resolve(failedSms);
      return Promise.resolve({ data: [] });
    });
  }
  const failureCalls = (): number =>
    mockFetchWithAuth.mock.calls.filter(([url]) => url === FAILURES).length;
  async function pageLoaded(): Promise<void> {
    await screen.findByText(RECORD_ID.slice(0, 8));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
  }

  beforeEach(() => {
    mockProfileRoles = ["agent"];
    mockUserId = ADMIN_USER;
  });
  afterEach(() => {
    cleanup();
    mockFetchWithAuth.mockReset();
    mockProfileRoles = ["user"];
    mockUserId = OTHER_USER;
  });

  it("shows the failed channel to an agent", async () => {
    mockTicket();

    renderRecordDetail();

    expect(await screen.findByText(/Notification failed: sms/)).toBeTruthy();
  });

  it("never asks, and never shows it, for a viewer who is not staff", async () => {
    mockProfileRoles = ["user"];
    mockTicket({ createdBy: ADMIN_USER });

    renderRecordDetail();

    await pageLoaded();
    expect(screen.queryByText(/Notification failed/)).toBeNull();
    expect(failureCalls()).toBe(0);
  });

  it("does not ask on a deleted ticket", async () => {
    mockTicket({ deletedAt: new Date().toISOString() });

    renderRecordDetail();

    await pageLoaded();
    expect(screen.queryByText(/Notification failed/)).toBeNull();
    expect(failureCalls()).toBe(0);
  });
});

// docs/specs/mandatory-ticket-fields.md R2/R3. isSystem means protected, not hidden: the
// helpdesk seed marks every ticket field system, and the page used to drop them all, so a
// ticket's title showed nowhere and could not be edited.
describe("CustomerRecordDetail — mandatory fields on the ticket page", () => {
  const field = (
    name: string,
    label: string,
    fieldType: string,
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> => ({
    id: `f-${name}`,
    name,
    label,
    fieldType,
    isRequired: false,
    isSystem: true,
    config: {},
    ...extra,
  });

  const FUTURE_DUE = new Date(Date.now() + 5 * 86_400_000).toISOString();
  const PAST_DUE = new Date(Date.now() - 86_400_000).toISOString();

  function mockMandatoryTicket(extra: Record<string, unknown> = {}): void {
    mockFetchWithAuth.mockImplementation((url: string, init?: unknown) => {
      const method = (init as { method?: string } | undefined)?.method;
      if (method === "PATCH") return Promise.resolve({ data: {} });
      if (url === `/api/entities/${RECORD_ID}`) {
        return Promise.resolve({
          data: {
            ...BASE_RECORD,
            assignedTo: OTHER_USER,
            dueDate: FUTURE_DUE,
            severity: "medium",
            fields: {
              title: "Printer offline",
              description: "Third floor printer",
              submitted_at: "2026-10-01T10:00:00.000Z",
            },
            ...extra,
          },
        });
      }
      if (url === `/api/entity-types/${ENTITY_TYPE_ID}/fields`) {
        return Promise.resolve({
          data: [
            field("title", "Title", "text", { isRequired: true }),
            field("description", "Description", "longtext"),
            field("submitted_at", "Submitted At", "datetime", {
              config: { readOnly: true },
            }),
            // Helpdesk seeds a virtual `severity` field; the column is the real one.
            field("severity", "Severity Field", "select", {
              config: { options: ["low", "high"], virtual: true },
            }),
            field("team_id", "Team", "text", {
              isSystem: false,
              config: { virtual: true },
            }),
          ],
        });
      }
      if (url === "/api/users") {
        return Promise.resolve({
          data: [
            {
              userId: OTHER_USER,
              email: "owner@example.com",
              displayName: "Owner",
            },
            { userId: "u-2", email: "two@example.com", displayName: "Second" },
          ],
        });
      }
      return Promise.resolve({ data: [] });
    });
  }

  function patchBodies(
    path = `/api/entities/${RECORD_ID}`,
  ): Array<Record<string, unknown>> {
    return mockFetchWithAuth.mock.calls
      .filter(
        ([url, init]) =>
          url === path &&
          (init as { method?: string } | undefined)?.method === "PATCH",
      )
      .map(
        ([, init]) =>
          JSON.parse((init as { body: string }).body) as Record<
            string,
            unknown
          >,
      );
  }

  function editDueDateInput(): HTMLInputElement {
    const input = document.querySelector<HTMLInputElement>(
      ".portal-edit-grid input[type='datetime-local']",
    );
    if (!input) throw new Error("edit due date input not found");
    return input;
  }

  async function openEdit(): Promise<void> {
    await screen.findByRole("heading", { name: "Printer offline" });
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  }

  beforeEach(() => {
    mockUserId = ADMIN_USER;
    mockProfileRoles = ["admin"];
    // The shared /users list is cached for a minute; these tests need their own users.
    clearUsersCache();
  });

  afterEach(() => {
    cleanup();
    mockFetchWithAuth.mockReset();
    mockProfileRoles = ["user"];
    mockUserId = OTHER_USER;
  });

  it("shows the title in the heading and system fields in the read view", async () => {
    mockMandatoryTicket();
    renderRecordDetail();

    expect(
      await screen.findByRole("heading", { name: "Printer offline" }),
    ).toBeDefined();
    expect(screen.getByText("Third floor printer")).toBeDefined();
    expect(screen.queryByText("No custom fields defined.")).toBeNull();
  });

  it("edits the title and leaves an untouched due date out of the save", async () => {
    mockMandatoryTicket();
    renderRecordDetail();
    await openEdit();

    fireEvent.change(screen.getByDisplayValue("Printer offline"), {
      target: { value: "Printer jammed" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(patchBodies()).toHaveLength(1));
    const body = patchBodies()[0] ?? {};
    expect((body.fields as Record<string, unknown>).title).toBe(
      "Printer jammed",
    );
    expect(body.assignedTo).toBe(OTHER_USER);
    expect(body).not.toHaveProperty("dueDate");
  });

  it("refuses to save a blank title", async () => {
    mockMandatoryTicket();
    renderRecordDetail();
    await openEdit();

    fireEvent.change(screen.getByDisplayValue("Printer offline"), {
      target: { value: "   " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    expect(await screen.findByText("Title is required.")).toBeDefined();
    expect(patchBodies()).toHaveLength(0);
  });

  // Owner decision 2026-10-19: a ticket may be unassigned.
  it("lets the Edit form unassign a ticket", async () => {
    mockMandatoryTicket();
    renderRecordDetail();
    await openEdit();

    const select = screen
      .getByRole("option", { name: "Unassigned" })
      .closest("select");
    if (!select) throw new Error("assignee select not found");
    fireEvent.change(select, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(patchBodies()).toHaveLength(1));
    expect(patchBodies()[0]).toHaveProperty("assignedTo", null);
  });

  it("labels a team ticket with no person by its team", async () => {
    mockMandatoryTicket({ assignedTo: null, teamName: "Platform" });
    renderRecordDetail();
    await openEdit();

    expect(
      screen.getByRole("option", { name: "Team: Platform" }),
    ).toBeDefined();
  });

  it("saves other edits on an overdue ticket without touching its due date", async () => {
    mockMandatoryTicket({ dueDate: PAST_DUE });
    renderRecordDetail();
    await openEdit();

    fireEvent.change(screen.getByDisplayValue("Printer offline"), {
      target: { value: "Printer jammed" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(patchBodies()).toHaveLength(1));
    expect(patchBodies()[0]).not.toHaveProperty("dueDate");
  });

  it("refuses a due date moved into the past, or cleared", async () => {
    mockMandatoryTicket();
    renderRecordDetail();
    await openEdit();

    fireEvent.change(editDueDateInput(), {
      target: { value: "2020-01-01T10:00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(
      await screen.findByText("Due date must be in the future."),
    ).toBeDefined();

    fireEvent.change(editDueDateInput(), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Due date is required.")).toBeDefined();
    expect(patchBodies()).toHaveLength(0);
  });

  it("changes severity from the Edit form", async () => {
    mockMandatoryTicket();
    renderRecordDetail();
    await openEdit();

    fireEvent.change(screen.getByRole("combobox", { name: "Severity" }), {
      target: { value: "high" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(patchBodies(`/api/entities/${RECORD_ID}/severity`)).toEqual([
        { severity: "high" },
      ]),
    );
  });

  it("shows a read-only field as text in Edit, never as an input", async () => {
    mockMandatoryTicket();
    renderRecordDetail();
    await openEdit();

    expect(screen.getAllByText("Submitted At").length).toBeGreaterThan(0);
    // The only datetime input in the form is the ticket's own due date.
    expect(
      document.querySelectorAll(
        ".portal-edit-grid input[type='datetime-local']",
      ),
    ).toHaveLength(1);
  });

  it("hides the seeded severity field, and never offers team_id as a text input", async () => {
    mockMandatoryTicket();
    renderRecordDetail();
    await screen.findByRole("heading", { name: "Printer offline" });
    expect(screen.queryByText("Severity Field")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.queryByText("Severity Field")).toBeNull();
    const labels = [
      ...document.querySelectorAll(".portal-edit-grid .portal-field-label"),
    ].map((l) => l.textContent);
    expect(labels).not.toContain("Team");
  });

  it("doesn't set a severity on an older ticket that has none", async () => {
    mockMandatoryTicket({ severity: null });
    renderRecordDetail();
    await openEdit();

    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(patchBodies()).toHaveLength(1));
    expect(patchBodies(`/api/entities/${RECORD_ID}/severity`)).toEqual([]);
  });

  it("drops a pending sidebar due-date save when the date then moves into the past", async () => {
    mockMandatoryTicket();
    renderRecordDetail();
    await screen.findByRole("heading", { name: "Printer offline" });

    const sidebarDue = screen.getByLabelText("Sidebar due date");
    const future = new Date(Date.now() + 9 * 86_400_000);
    const pad = (n: number): string => String(n).padStart(2, "0");
    fireEvent.change(sidebarDue, {
      target: {
        value: `${future.getFullYear()}-${pad(future.getMonth() + 1)}-${pad(future.getDate())}T10:00`,
      },
    });
    fireEvent.change(sidebarDue, { target: { value: "2020-01-01T10:00" } });

    expect(
      await screen.findByText("Due date must be in the future."),
    ).toBeDefined();
    await new Promise((r) => setTimeout(r, 600)); // past the 400 ms debounce
    expect(patchBodies()).toEqual([]);
  });

  it("still limits a child ticket to due date and description", async () => {
    mockMandatoryTicket({ parentId: "parent-1" });
    renderRecordDetail();

    expect(await screen.findByText("Third floor printer")).toBeDefined();
    expect(screen.queryByText("Submitted At")).toBeNull();
  });

  // docs/specs/mandatory-ticket-fields.md R4 (owner decision 1): a sub-task needs the same
  // four mandatory values as a full ticket; the assignee is optional.
  async function openSubtaskForm(): Promise<void> {
    await screen.findByRole("heading", { name: "Printer offline" });
    fireEvent.click(screen.getByRole("button", { name: /Sub-tasks/ }));
    fireEvent.click(
      await screen.findByRole(
        "button",
        { name: "Add sub-task" },
        { timeout: 3000 },
      ),
    );
  }

  function postBodies(path: string): Array<Record<string, unknown>> {
    return mockFetchWithAuth.mock.calls
      .filter(
        ([url, init]) =>
          url === path &&
          (init as { method?: string } | undefined)?.method === "POST",
      )
      .map(
        ([, init]) =>
          JSON.parse((init as { body: string }).body) as Record<
            string,
            unknown
          >,
      );
  }

  function fillSubtask(): void {
    fireEvent.change(screen.getByPlaceholderText("Sub-task title…"), {
      target: { value: "Swap the toner" },
    });
    fireEvent.change(screen.getByLabelText("Due date *"), {
      target: { value: "2099-01-01T10:00" },
    });
    fireEvent.change(screen.getByLabelText("Severity *"), {
      target: { value: "high" },
    });
    fireEvent.change(screen.getByLabelText("Remark *"), {
      target: { value: "Needed before the board meeting" },
    });
  }

  it("creates an unassigned sub-task when nobody is picked", async () => {
    mockMandatoryTicket({ canAddChildren: true });
    renderRecordDetail();
    await openSubtaskForm();

    fillSubtask();
    fireEvent.click(screen.getByRole("button", { name: "Create sub-task" }));

    await waitFor(
      () =>
        expect(postBodies(`/api/entities/${RECORD_ID}/children`)).toHaveLength(
          1,
        ),
      { timeout: 3000 },
    );
    expect(
      postBodies(`/api/entities/${RECORD_ID}/children`)[0],
    ).not.toHaveProperty("assignedTo");
  });

  it("sends the four mandatory values and the assignee when creating a sub-task", async () => {
    mockMandatoryTicket({ canAddChildren: true });
    renderRecordDetail();
    await openSubtaskForm();

    fireEvent.change(screen.getByPlaceholderText("Sub-task title…"), {
      target: { value: "Swap the toner" },
    });
    // The sub-task form's picker is the last "Unassigned" on the page.
    const trigger = screen.getAllByText("Unassigned").at(-1);
    if (!trigger) throw new Error("sub-task assignee picker not found");
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByText("Second"));
    fireEvent.change(screen.getByLabelText("Due date *"), {
      target: { value: "2099-01-01T10:00" },
    });
    fireEvent.change(screen.getByLabelText("Severity *"), {
      target: { value: "high" },
    });
    fireEvent.change(screen.getByLabelText("Remark *"), {
      target: { value: "Needed before the board meeting" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create sub-task" }));

    await waitFor(
      () =>
        expect(postBodies(`/api/entities/${RECORD_ID}/children`)).toHaveLength(
          1,
        ),
      { timeout: 3000 },
    );
    expect(postBodies(`/api/entities/${RECORD_ID}/children`)[0]).toEqual({
      entityTypeId: ENTITY_TYPE_ID,
      fields: { title: "Swap the toner" },
      assignedTo: "u-2",
      dueDate: new Date("2099-01-01T10:00").toISOString(),
      remark: "Needed before the board meeting",
      severity: "high",
    });
  });

  it("tells the user when the sub-task was created but its remark comment failed (#1002)", async () => {
    mockMandatoryTicket({ canAddChildren: true });
    const base = mockFetchWithAuth.getMockImplementation();
    mockFetchWithAuth.mockImplementation((url: string, init?: unknown) =>
      url === `/api/entities/${RECORD_ID}/children` &&
      (init as { method?: string } | undefined)?.method === "POST"
        ? Promise.resolve({
            data: { instance: { id: "child-1" }, relations: [] },
            warnings: ["remark_comment_failed"],
          })
        : (base as (u: string, i?: unknown) => Promise<unknown>)(url, init),
    );
    renderRecordDetail();
    await openSubtaskForm();

    fillSubtask();
    fireEvent.click(screen.getByRole("button", { name: "Create sub-task" }));

    const notice = await screen.findByRole("status", {}, { timeout: 3000 });
    expect(notice.textContent).toContain(
      "could not be added as the first comment",
    );

    fireEvent.click(screen.getByRole("button", { name: "Dismiss notice" }));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("displays the forwarded record notice from navigation and allows dismissing it (#1022)", async () => {
    mockMandatoryTicket({ canAddChildren: true });
    const noticeText =
      "The ticket was created, but its remark could not be added as the first comment. The remark is saved on the ticket.";
    renderRecordDetail([
      {
        pathname: `/records/ticket/${RECORD_ID}`,
        state: { notice: noticeText },
      },
    ]);

    const notice = await screen.findByRole("status", {}, { timeout: 3000 });
    expect(notice.textContent).toContain(noticeText);

    fireEvent.click(screen.getByRole("button", { name: "Dismiss notice" }));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("names the missing values and sends nothing", async () => {
    mockMandatoryTicket({ canAddChildren: true });
    renderRecordDetail();
    await openSubtaskForm();

    fireEvent.change(screen.getByPlaceholderText("Sub-task title…"), {
      target: { value: "Swap the toner" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create sub-task" }));

    expect(
      await screen.findByText("Due date, Remark are required."),
    ).toBeDefined();
    expect(postBodies(`/api/entities/${RECORD_ID}/children`)).toEqual([]);
  });
});

describe("CustomerRecordDetail — admin state override (docs/specs/state-override.md T5)", () => {
  function mockOverrideRoutes(allowStateOverride: boolean): void {
    mockFetchWithAuth.mockImplementation((url: string) => {
      if (url === `/api/entities/${RECORD_ID}`) {
        return Promise.resolve({
          data: {
            ...BASE_RECORD,
            workflowId: "wf-1",
            currentState: "draft",
            fields: { title: "Acme Analytics" },
          },
        });
      }
      if (url.startsWith("/api/workflows/wf-1")) {
        return Promise.resolve({
          data: {
            states: [
              { name: "draft", label: "Draft", isTerminal: false },
              { name: "review", label: "Review", isTerminal: false },
            ],
            transitions: [],
            allowStateOverride,
          },
        });
      }
      return Promise.resolve({ data: [] });
    });
  }

  function overridePosts(): Array<Record<string, unknown>> {
    return mockFetchWithAuth.mock.calls
      .filter(
        ([url, init]) =>
          url === `/api/entities/${RECORD_ID}/override-state` &&
          (init as { method?: string } | undefined)?.method === "POST",
      )
      .map(
        ([, init]) =>
          JSON.parse((init as { body: string }).body) as Record<
            string,
            unknown
          >,
      );
  }

  beforeEach(() => {
    mockUserId = ADMIN_USER;
    mockProfileRoles = ["admin"];
  });
  afterEach(() => {
    cleanup();
    mockFetchWithAuth.mockReset();
    mockProfileRoles = ["user"];
    mockUserId = OTHER_USER;
  });

  it("offers the override to an admin when the workflow has switched it on", async () => {
    mockOverrideRoutes(true);
    renderRecordDetail();
    expect(
      await screen.findByRole("button", { name: "Override state…" }),
    ).toBeDefined();
  });

  it("hides it when the workflow has not switched it on", async () => {
    mockOverrideRoutes(false);
    renderRecordDetail();
    await screen.findByText(RECORD_ID.slice(0, 8));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(
      screen.queryByRole("button", { name: "Override state…" }),
    ).toBeNull();
  });

  it("hides it from a non-admin even when the switch is on", async () => {
    mockProfileRoles = ["agent"];
    mockOverrideRoutes(true);
    renderRecordDetail();
    await screen.findByText(RECORD_ID.slice(0, 8));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(
      screen.queryByRole("button", { name: "Override state…" }),
    ).toBeNull();
  });

  it("refuses a short reason without calling the API, then sends the step and reason", async () => {
    mockOverrideRoutes(true);
    renderRecordDetail();
    fireEvent.click(
      await screen.findByRole("button", { name: "Override state…" }),
    );

    fireEvent.change(screen.getByLabelText("Move to *"), {
      target: { value: "review" },
    });
    fireEvent.change(screen.getByLabelText("Reason *"), {
      target: { value: "too short" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Override state" }));
    expect(
      await screen.findByText(/reason of at least 10 characters/),
    ).toBeDefined();
    expect(overridePosts()).toEqual([]);

    fireEvent.change(screen.getByLabelText("Reason *"), {
      target: { value: "Sent back: wrong questionnaire attached" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Override state" }));
    await waitFor(() => expect(overridePosts()).toHaveLength(1));
    expect(overridePosts()[0]).toEqual({
      state: "review",
      reason: "Sent back: wrong questionnaire attached",
    });
  });

  it("does not offer the record's current step as a target", async () => {
    mockOverrideRoutes(true);
    renderRecordDetail();
    fireEvent.click(
      await screen.findByRole("button", { name: "Override state…" }),
    );
    const select = screen.getByLabelText("Move to *") as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(["", "review"]);
  });
});

// The API refuses a comment over 4,000 characters (add-comment.ts). The composer used to send it
// anyway and swallow the 400, so nothing on screen said why the comment never appeared.
describe("CustomerRecordDetail — comment length limit", () => {
  beforeEach(() => {
    mockProfileRoles = ["agent"];
    mockUserId = ADMIN_USER;
  });

  afterEach(() => {
    cleanup();
    mockFetchWithAuth.mockReset();
    mockProfileRoles = ["user"];
    mockUserId = OTHER_USER;
  });

  async function composer(): Promise<HTMLTextAreaElement> {
    mockRoutesForAccessRequests([]);
    renderRecordDetail();
    return (await screen.findByPlaceholderText(
      /Add a comment/,
    )) as HTMLTextAreaElement;
  }

  function postButton(): HTMLButtonElement {
    return screen.getByRole("button", { name: /Post/ }) as HTMLButtonElement;
  }

  it("shows how many characters are left once 200 or fewer remain", async () => {
    const box = await composer();
    fireEvent.change(box, { target: { value: "a".repeat(3990) } });
    expect(screen.getByText("10 characters left")).toBeDefined();
    expect(postButton().disabled).toBe(false);
  });

  it("marks the text past the limit, says how much to remove, and will not post it", async () => {
    const box = await composer();
    fireEvent.change(box, {
      target: { value: "a".repeat(4000) + "overflow!" },
    });

    expect(screen.getByText("Remove 9 characters to post")).toBeDefined();
    expect(document.querySelector(".cmt-overflow")?.textContent).toBe(
      "overflow!",
    );
    expect(box.getAttribute("aria-invalid")).toBe("true");
    expect(postButton().disabled).toBe(true);

    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
    expect(
      mockFetchWithAuth.mock.calls.some(
        ([url, init]) =>
          url === `/api/entities/${RECORD_ID}/comments` &&
          (init as RequestInit | undefined)?.method === "POST",
      ),
    ).toBe(false);
  });

  it("does not split an emoji that straddles the limit", async () => {
    const box = await composer();
    // 3999 + 2 (the emoji is two UTF-16 units, as the API counts it) + 1 = 4002.
    fireEvent.change(box, {
      target: { value: "a".repeat(3999) + "\u{1F600}" + "b" },
    });
    expect(screen.getByText("Remove 2 characters to post")).toBeDefined();
    expect(document.querySelector(".cmt-overflow")?.textContent).toBe(
      "\u{1F600}b",
    );
  });

  it("counts the trimmed text, as the API does", async () => {
    const box = await composer();
    fireEvent.change(box, {
      target: { value: "  " + "a".repeat(4000) + "\n\n" },
    });
    expect(screen.queryByText(/to post$/)).toBeNull();
    expect(postButton().disabled).toBe(false);
  });

  it("shows the server's message and keeps the text when posting fails", async () => {
    const box = await composer();
    mockFetchWithAuth.mockImplementation((url: string, init?: unknown) => {
      if (
        url === `/api/entities/${RECORD_ID}/comments` &&
        (init as RequestInit | undefined)?.method === "POST"
      ) {
        return Promise.reject(new Error("Request validation failed"));
      }
      return Promise.resolve({ data: [] });
    });

    fireEvent.change(box, { target: { value: "hello" } });
    fireEvent.click(postButton());

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Request validation failed",
    );
    expect(box.value).toBe("hello");

    // Editing the text clears the message.
    fireEvent.change(box, { target: { value: "hello again" } });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // A validation failure's message is the generic "Request validation failed"; the reason is in
  // its per-field list (apps/api/src/lib/validator.ts).
  it("shows the field reason from a validation failure, not the generic message", async () => {
    const box = await composer();
    mockFetchWithAuth.mockImplementation((url: string, init?: unknown) => {
      if (
        url === `/api/entities/${RECORD_ID}/comments` &&
        (init as RequestInit | undefined)?.method === "POST"
      ) {
        return Promise.reject(
          Object.assign(new Error("Request validation failed"), {
            fields: [
              {
                field: "fileIds",
                code: "too_big",
                message: "Array must contain at most 10 element(s)",
              },
            ],
          }),
        );
      }
      return Promise.resolve({ data: [] });
    });

    fireEvent.change(box, { target: { value: "hello" } });
    fireEvent.click(postButton());

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Array must contain at most 10 element(s)",
    );
  });

  it("falls back to the error's own message when the field list is empty", async () => {
    const box = await composer();
    mockFetchWithAuth.mockImplementation((url: string, init?: unknown) => {
      if (
        url === `/api/entities/${RECORD_ID}/comments` &&
        (init as RequestInit | undefined)?.method === "POST"
      ) {
        return Promise.reject(
          Object.assign(new Error("Request validation failed"), {
            fields: [],
          }),
        );
      }
      return Promise.resolve({ data: [] });
    });

    fireEvent.change(box, { target: { value: "hello" } });
    fireEvent.click(postButton());

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Request validation failed",
    );
  });

  it("shows a fixed message when the failure is not an Error", async () => {
    const box = await composer();
    mockFetchWithAuth.mockImplementation((url: string, init?: unknown) => {
      if (
        url === `/api/entities/${RECORD_ID}/comments` &&
        (init as RequestInit | undefined)?.method === "POST"
      ) {
        return Promise.reject("network down");
      }
      return Promise.resolve({ data: [] });
    });

    fireEvent.change(box, { target: { value: "hello" } });
    fireEvent.click(postButton());

    expect((await screen.findByRole("alert")).textContent).toBe(
      "The comment could not be posted",
    );
  });

  // Mentioning someone without access opens a dialog first; the post happens from the dialog.
  // That path used to clear the box straight away and drop any error from the post.
  describe("when the comment mentions someone without access", () => {
    const NEW_USER = {
      userId: "u-new",
      email: "nina@example.com",
      displayName: "Nina New",
    };

    async function composerWithMention(
      post: () => Promise<unknown>,
    ): Promise<HTMLTextAreaElement> {
      clearUsersCache();
      mockRoutesForAccessRequests([]);
      const routes = mockFetchWithAuth.getMockImplementation();
      mockFetchWithAuth.mockImplementation((url: string, init?: unknown) => {
        if (url === "/api/users") {
          return Promise.resolve({ data: [NEW_USER] });
        }
        if (
          url === `/api/entities/${RECORD_ID}/comments` &&
          (init as RequestInit | undefined)?.method === "POST"
        ) {
          return post();
        }
        return routes ? routes(url, init) : Promise.resolve({ data: [] });
      });
      renderRecordDetail();
      const box = (await screen.findByPlaceholderText(
        /Add a comment/,
      )) as HTMLTextAreaElement;
      await waitFor(() => {
        fireEvent.change(box, { target: { value: "hi @Nin" } });
        expect(screen.getByText("Nina New")).toBeDefined();
      });
      fireEvent.keyDown(box, { key: "Enter" });
      fireEvent.click(postButton());
      await screen.findByRole("button", { name: /Grant & post/ });
      return box;
    }

    it("keeps the text and shows the error when the post fails", async () => {
      const box = await composerWithMention(() =>
        Promise.reject(new Error("The comment could not be saved")),
      );
      fireEvent.click(screen.getByRole("button", { name: /Grant & post/ }));

      expect((await screen.findByRole("alert")).textContent).toBe(
        "The comment could not be saved",
      );
      expect(box.value).toBe("hi @Nina New ");
    });

    it("keeps the text and posts nothing when the dialog is cancelled", async () => {
      const post = vi.fn(() => Promise.resolve({ data: {} }));
      const box = await composerWithMention(post);
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

      await waitFor(() => {
        expect(
          screen.queryByRole("button", { name: /Grant & post/ }),
        ).toBeNull();
      });
      expect(box.value).toBe("hi @Nina New ");
      expect(post).not.toHaveBeenCalled();
      expect(postButton().disabled).toBe(false);
    });

    it("clears the box once the post succeeds", async () => {
      const box = await composerWithMention(() =>
        Promise.resolve({ data: {} }),
      );
      fireEvent.click(screen.getByRole("button", { name: /Grant & post/ }));

      await waitFor(() => {
        expect(box.value).toBe("");
      });
      expect(screen.queryByRole("alert")).toBeNull();
    });
  });
});

describe("CustomerRecordDetail — only permitted transitions are offered (#1133)", () => {
  beforeEach(() => {
    mockProfileRoles = ["agent"];
    mockUserId = ADMIN_USER;
  });

  afterEach(() => {
    cleanup();
    mockFetchWithAuth.mockReset();
    mockProfileRoles = ["user"];
    mockUserId = OTHER_USER;
  });

  const workflowTransitions = [
    {
      id: "t-approve",
      fromState: "open",
      toState: "approved",
      label: "Approve",
      requiresComment: false,
      allowedRoles: ["approver"],
    },
    {
      id: "t-reject",
      fromState: "open",
      toState: "rejected",
      label: "Reject",
      requiresComment: false,
      allowedRoles: ["approver"],
    },
  ];

  type StepFixture = {
    id: string;
    label: string;
    status?: "ready" | "needs_input";
    requirements?: Array<Record<string, unknown>>;
  };

  function nextStepsAnswer(steps: StepFixture[]): Record<string, unknown> {
    return {
      state: { name: "open", label: "open", isFinal: false },
      steps: steps.map((s) => ({
        transitionId: s.id,
        label: s.label,
        toState: "approved",
        status: s.status ?? "ready",
        requirements: s.requirements ?? [],
        blockedBy: [],
      })),
      waitingOn: null,
    };
  }

  function mockRoutes(
    permitted: "fail" | typeof workflowTransitions,
    nextSteps: "fail" | StepFixture[] = [],
  ): void {
    mockFetchWithAuth.mockImplementation((url: string) => {
      if (url === `/api/entities/${RECORD_ID}/next-steps`) {
        return nextSteps === "fail"
          ? Promise.reject(new Error("boom"))
          : Promise.resolve({ data: nextStepsAnswer(nextSteps) });
      }
      if (url === `/api/entities/${RECORD_ID}`) {
        return Promise.resolve({
          data: {
            ...BASE_RECORD,
            workflowId: "wf-1",
            currentState: "open",
            assignedTo: null,
          },
        });
      }
      if (url === `/api/entities/${RECORD_ID}/transitions`) {
        return permitted === "fail"
          ? Promise.reject(new Error("boom"))
          : Promise.resolve({ data: permitted });
      }
      if (url.startsWith("/api/workflows/wf-1")) {
        return Promise.resolve({
          data: {
            states: ["open", "approved", "rejected"].map((name) => ({
              id: name,
              name,
              label: name,
              color: null,
              isTerminal: name !== "open",
            })),
            transitions: workflowTransitions,
            createdBy: OTHER_USER,
            assignedTo: [],
          },
        });
      }
      return Promise.resolve({ data: [] });
    });
  }

  // Wraps the routes so a POST to the transitions URL (the GET of the same URL is the permitted list) can be
  // answered separately.
  function withTransitionPost(
    post: (body: string) => Promise<unknown>,
  ): ReturnType<typeof vi.fn> {
    const base = mockFetchWithAuth.getMockImplementation();
    const posted = vi.fn(post);
    mockFetchWithAuth.mockImplementation((url: string, init?: unknown) => {
      const request = init as { method?: string; body?: string } | undefined;
      if (
        url === `/api/entities/${RECORD_ID}/transitions` &&
        request?.method === "POST"
      ) {
        return posted(request.body ?? "");
      }
      return base ? base(url, init) : Promise.resolve({ data: [] });
    });
    return posted;
  }

  it("takes a ready step with one click", async () => {
    const [approve] = workflowTransitions;
    if (!approve) throw new Error("fixture");
    mockRoutes([approve], [{ id: "t-approve", label: "Approve" }]);
    const posted = withTransitionPost(() => Promise.resolve({ data: {} }));
    renderRecordDetail();
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    await waitFor(() => {
      expect(posted).toHaveBeenCalledTimes(1);
    });
    expect(JSON.parse(posted.mock.calls[0]?.[0] as string)).toEqual({
      transitionId: "t-approve",
    });
  });

  it("opens the dialog, and takes nothing, for a step whose only requirement is a comment", async () => {
    const [approve] = workflowTransitions;
    if (!approve) throw new Error("fixture");
    mockRoutes(
      [approve],
      [
        {
          id: "t-approve",
          label: "Approve",
          status: "needs_input",
          requirements: [{ kind: "comment", satisfied: false }],
        },
      ],
    );
    const posted = withTransitionPost(() => Promise.resolve({ data: {} }));
    renderRecordDetail();
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    expect(await screen.findByText("Comment (required)")).toBeTruthy();
    expect(posted).not.toHaveBeenCalled();
  });

  it("says the changes were saved when the step is refused after the fields were saved", async () => {
    const [approve] = workflowTransitions;
    if (!approve) throw new Error("fixture");
    const needsReason: StepFixture = {
      id: "t-approve",
      label: "Approve",
      status: "needs_input",
      requirements: [
        {
          kind: "field",
          name: "reason",
          label: "Reason",
          fieldType: "text",
          satisfied: false,
        },
      ],
    };
    mockRoutes([approve], [needsReason]);
    const base = mockFetchWithAuth.getMockImplementation();
    let saved = false;
    mockFetchWithAuth.mockImplementation((url: string, init?: unknown) => {
      const request = init as { method?: string } | undefined;
      if (url === `/api/entities/${RECORD_ID}` && request?.method === "PATCH") {
        saved = true;
        return Promise.resolve({ data: {} });
      }
      // After the save the answer says the step is ready; the transition itself is then refused.
      if (url === `/api/entities/${RECORD_ID}/next-steps` && saved) {
        return Promise.resolve({
          data: nextStepsAnswer([{ id: "t-approve", label: "Approve" }]),
        });
      }
      if (
        url === `/api/entities/${RECORD_ID}/transitions` &&
        request?.method === "POST"
      ) {
        return Promise.reject(new Error("Transition conditions not met"));
      }
      return base ? base(url, init) : Promise.resolve({ data: [] });
    });
    renderRecordDetail();
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    const input = await screen.findByRole("textbox");
    fireEvent.change(input, { target: { value: "because" } });
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(
      await screen.findByText(
        /Your changes were saved, but the step was not taken\. Transition conditions not met/,
      ),
    ).toBeTruthy();
  });

  it("refetches the answer and says what changed when a step is refused", async () => {
    const [approve] = workflowTransitions;
    if (!approve) throw new Error("fixture");
    mockRoutes([approve], [{ id: "t-approve", label: "Approve" }]);
    withTransitionPost(() =>
      Promise.reject(new Error("Transition conditions not met")),
    );
    renderRecordDetail();
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    expect(
      await screen.findByText(/This record changed while you were looking/),
    ).toBeTruthy();
    const answerFetches = mockFetchWithAuth.mock.calls.filter(
      (c) => c[0] === `/api/entities/${RECORD_ID}/next-steps`,
    );
    expect(answerFetches.length).toBeGreaterThanOrEqual(2);
  });

  it("shows only the steps the next-steps answer returns, as buttons", async () => {
    const [approve] = workflowTransitions;
    if (!approve) throw new Error("fixture");
    mockRoutes([approve], [{ id: "t-approve", label: "Approve" }]);
    renderRecordDetail();
    expect(await screen.findByRole("button", { name: "Approve" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reject" })).toBeNull();
  });

  it("shows none when the viewer is permitted none", async () => {
    mockRoutes([]);
    renderRecordDetail();
    expect(await screen.findByTitle("No transitions available")).toBeTruthy();
  });

  it("says it could not load the actions, with a retry, and offers no unfiltered list", async () => {
    mockRoutes([], "fail");
    renderRecordDetail();
    expect(
      await screen.findByText("Couldn't load the actions for this record."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Reject" })).toBeNull();
  });
});

// docs/specs/demo-packs.md N14 (option D): sample records are dated into the past but their event log
// keeps the time they were loaded, so the History tab says so instead of looking like a fault.
describe("CustomerRecordDetail — sample-record history notice", () => {
  const DAY = 24 * 60 * 60 * 1000;

  function mockHistory(recordCreatedAt: string, eventAt: string): void {
    mockFetchWithAuth.mockReset();
    mockFetchWithAuth.mockImplementation((url: string) => {
      if (url === `/api/entities/${RECORD_ID}`) {
        return Promise.resolve({
          data: { ...BASE_RECORD, createdAt: recordCreatedAt },
        });
      }
      if (url.startsWith(`/api/entities/${RECORD_ID}/transitions/history`)) {
        return Promise.resolve({
          data: [
            {
              id: "ev-1",
              fromState: null,
              toState: "open",
              actorId: "system",
              comment: null,
              triggeredAt: eventAt,
              createdAt: eventAt,
              metadata: {},
            },
          ],
        });
      }
      return Promise.resolve({ data: [] });
    });
  }

  async function openHistory(): Promise<void> {
    renderRecordDetail();
    fireEvent.click(await screen.findByRole("button", { name: /history/i }));
  }

  beforeEach(() => {
    capturedRoomHandler = null;
  });
  afterEach(() => cleanup());

  it("shows the notice when the first recorded step is days after the record's own created date", async () => {
    mockHistory(
      new Date(Date.now() - 5 * DAY).toISOString(),
      new Date().toISOString(),
    );
    await openHistory();
    expect(
      await screen.findByText(/Sample record: the steps below were recorded/),
    ).toBeTruthy();
  });

  it("does not show it for a record whose history lines up with its dates", async () => {
    const now = new Date().toISOString();
    mockHistory(now, now);
    await openHistory();
    await waitFor(() =>
      expect(screen.queryByText(/No history yet|Loading history/)).toBeNull(),
    );
    expect(
      screen.queryByText(/Sample record: the steps below were recorded/),
    ).toBeNull();
  });
});

describe("CustomerRecordDetail — source_update performer attribution (R12)", () => {
  function mockSourceUpdateHistory(
    events: Array<{
      id: string;
      comment: string | null;
      metadata: Record<string, unknown>;
    }>,
  ): void {
    const now = new Date().toISOString();
    mockFetchWithAuth.mockReset();
    mockFetchWithAuth.mockImplementation((url: string) => {
      if (url === `/api/entities/${RECORD_ID}`) {
        return Promise.resolve({
          data: { ...BASE_RECORD, createdAt: now },
        });
      }
      if (url.startsWith(`/api/entities/${RECORD_ID}/transitions/history`)) {
        return Promise.resolve({
          data: events.map((ev) => ({
            id: ev.id,
            fromState: "open",
            toState: "open",
            actorId: "service:jira",
            comment: ev.comment,
            triggeredAt: now,
            createdAt: now,
            metadata: ev.metadata,
          })),
        });
      }
      return Promise.resolve({ data: [] });
    });
  }

  beforeEach(() => {
    capturedRoomHandler = null;
  });
  afterEach(() => {
    mockProfileRoles = ["user"];
    cleanup();
  });

  it("renders matched, unmatched, and [REDACTED] performer attribution for admins/agents", async () => {
    mockProfileRoles = ["admin"];
    mockSourceUpdateHistory([
      {
        id: "ev-matched",
        comment: "reported by Jira",
        metadata: {
          type: "source_update",
          performedByMatched: true,
          performedByUserId: "u-1",
          performedByName: "Alice Smith",
        },
      },
      {
        id: "ev-unmatched",
        comment: "reported by Jira",
        metadata: {
          type: "source_update",
          performedByMatched: false,
          performedByEmail: "ext@example.com",
        },
      },
      {
        id: "ev-redacted-matched",
        comment: "reported by Jira",
        metadata: {
          type: "source_update",
          performedByMatched: true,
          performedByUserId: "[REDACTED]",
          performedByName: "[REDACTED]",
        },
      },
      {
        id: "ev-redacted-unmatched",
        comment: "reported by Jira",
        metadata: {
          type: "source_update",
          performedByMatched: false,
          performedByEmail: "[REDACTED]",
        },
      },
    ]);

    renderRecordDetail();
    fireEvent.click(await screen.findByRole("button", { name: /history/i }));

    expect(
      await screen.findByText('"reported by Jira, performed by Alice Smith"'),
    ).toBeTruthy();
    expect(
      screen.getByText(
        '"reported by Jira, performed by ext@example.com (unmatched)"',
      ),
    ).toBeTruthy();
    expect(
      screen.getAllByText('"reported by Jira, performed by [REDACTED]"'),
    ).toHaveLength(2);
  });

  it("hides unmatched performer email from customer viewers", async () => {
    mockProfileRoles = ["user"];
    mockSourceUpdateHistory([
      {
        id: "ev-unmatched-customer",
        comment: "reported by Jira",
        metadata: {
          type: "source_update",
          performedByMatched: false,
          performedByEmail: "ext@example.com",
        },
      },
    ]);

    renderRecordDetail();
    fireEvent.click(await screen.findByRole("button", { name: /history/i }));

    expect(await screen.findByText('"reported by Jira"')).toBeTruthy();
    expect(screen.queryByText(/ext@example\.com/)).toBeNull();
  });
});
