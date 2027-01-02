import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import "../../i18n.js";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const mockFetchWithAuth =
  vi.fn<
    (url: string, init?: { method?: string; body?: string }) => Promise<unknown>
  >();
vi.mock("../../lib/api.js", () => ({
  API_URL: "/api",
  fetchWithAuth: (url: string, init?: { method?: string; body?: string }) =>
    mockFetchWithAuth(url, init),
}));
vi.mock("../../authProvider.js", () => ({
  userManager: {
    getUser: () =>
      Promise.resolve({
        profile: {
          sub: "u-1",
          "urn:zitadel:iam:org:project:roles": { admin: {} },
        },
      }),
  },
}));
vi.mock("../../entity-type-context.js", () => ({ useEntityTypes: vi.fn() }));
vi.mock("../../components/workflow-canvas.js", () => ({
  WorkflowCanvas: () => null,
  TRANSITION_OUTCOMES: [
    "approved",
    "returned",
    "rejected",
    "cancelled",
    "completed",
  ],
}));

const { clearUsersCache } = await import("../../lib/use-users.js");
const { WorkflowDetail } = await import("./detail.js");

const WORKFLOW = {
  id: "wf-1",
  name: "Support",
  entityTypeId: "et-1",
  initialState: "open",
  isActive: true,
  createdBy: "u-1",
  assignedTo: ["u-1", "u-2"],
  createdAt: "2026-01-01T00:00:00Z",
  states: [],
  transitions: [],
  maxChildDepth: 1,
  maxChildrenPerParent: 10,
  allowAutoGrantOnMention: false,
  allowStateOverride: false,
};

let refusal: Error | null = null;

describe("WorkflowDetail settings — a refused save", () => {
  beforeEach(() => {
    clearUsersCache();
    refusal = new Error("You may not change this workflow");
    mockFetchWithAuth.mockReset();
    mockFetchWithAuth.mockImplementation((url, init) => {
      if (init?.method === "PATCH")
        return refusal
          ? Promise.reject(refusal)
          : Promise.resolve({ data: WORKFLOW });
      if (url === "/api/workflows/slugs")
        return Promise.resolve({ data: [{ id: "wf-1", name: "Support" }] });
      if (url === "/api/workflows/wf-1")
        return Promise.resolve({ data: WORKFLOW });
      return Promise.resolve({ data: [] });
    });
  });

  afterEach(() => {
    cleanup();
  });

  async function renderSettings(): Promise<void> {
    render(
      <MemoryRouter initialEntries={["/workflows/support"]}>
        <Routes>
          <Route path="/workflows/:workflowSlug" element={<WorkflowDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByText("Save limits");
  }

  const saves: [string, () => HTMLElement][] = [
    ["sub-task limits", () => screen.getByText("Save limits")],
    ["workflow admins", () => screen.getByTitle("Remove admin")],
    ["active switch", () => screen.getByText("Deactivate Workflow")],
    [
      "auto-grant on mention",
      () => screen.getByLabelText(/Automatically grant read-only access/),
    ],
  ];

  it.each(saves)("says why the %s could not be saved", async (_name, el) => {
    await renderSettings();
    fireEvent.click(el());

    expect(
      await screen.findByText(/You may not change this workflow/),
    ).toBeTruthy();
  });

  it("says what is wrong with a limit that is out of range", async () => {
    refusal = Object.assign(new Error("Request validation failed"), {
      fields: [
        {
          field: "maxChildrenPerParent",
          message: "Too big: expected number to be <=100",
        },
      ],
    });
    await renderSettings();
    fireEvent.click(screen.getByText("Save limits"));

    expect(await screen.findByText(/expected number to be <=100/)).toBeTruthy();
  });

  it("takes the message away when the next try works", async () => {
    await renderSettings();
    fireEvent.click(screen.getByText("Save limits"));
    await screen.findByText(/You may not change this workflow/);

    refusal = null;
    fireEvent.click(await screen.findByText("Save limits"));
    await screen.findByText("Save limits");
    expect(screen.queryByText(/You may not change this workflow/)).toBeNull();
  });
});

describe("WorkflowDetail transitions — R6 outcome edit", () => {
  beforeEach(() => {
    clearUsersCache();
  });

  afterEach(() => {
    cleanup();
  });

  it("omits servicePermitted when editing a flagged transition's outcome to deciding so R6 auto-clears", async () => {
    const wfWithTransition = {
      ...WORKFLOW,
      states: [
        {
          id: "st-1",
          name: "open",
          label: "Open",
          color: null,
          isTerminal: false,
          slaHours: null,
          sortOrder: 0,
        },
        {
          id: "st-2",
          name: "review",
          label: "Review",
          color: null,
          isTerminal: false,
          slaHours: null,
          sortOrder: 1,
        },
      ],
      transitions: [
        {
          id: "tr-1",
          fromState: "open",
          toState: "review",
          label: "Send to review",
          allowedRoles: ["agent"],
          requiresComment: false,
          requiresFields: [],
          servicePermitted: true,
          outcome: null,
          deciding: false,
          sortOrder: 0,
        },
      ],
    };

    mockFetchWithAuth.mockReset();
    mockFetchWithAuth.mockImplementation((url, init) => {
      if (init?.method === "PATCH") {
        return Promise.resolve({ data: wfWithTransition.transitions[0] });
      }
      if (url === "/api/workflows/slugs") {
        return Promise.resolve({ data: [{ id: "wf-1", name: "Support" }] });
      }
      if (url === "/api/workflows/wf-1") {
        return Promise.resolve({ data: wfWithTransition });
      }
      return Promise.resolve({ data: [] });
    });

    render(
      <MemoryRouter initialEntries={["/workflows/support"]}>
        <Routes>
          <Route path="/workflows/:workflowSlug" element={<WorkflowDetail />} />
        </Routes>
      </MemoryRouter>,
    );

    const transitionsTab = await screen.findByRole("button", {
      name: /Transitions|Actions/i,
    });
    fireEvent.click(transitionsTab);

    const editBtn = await screen.findByTitle("Edit action");
    fireEvent.click(editBtn);

    const outcomeSelect = screen
      .getAllByRole("combobox")
      .find((el) =>
        Array.from(el.querySelectorAll("option")).some(
          (o) => o.getAttribute("value") === "approved",
        ),
      );
    expect(outcomeSelect).toBeTruthy();
    if (!outcomeSelect) throw new Error("expected outcome select");
    fireEvent.change(outcomeSelect, { target: { value: "approved" } });

    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));

    await vi.waitFor(() => {
      const patchCall = mockFetchWithAuth.mock.calls.find(
        ([url, init]) =>
          String(url).includes("/transitions/tr-1") && init?.method === "PATCH",
      );
      expect(patchCall).toBeTruthy();
      const body = JSON.parse(String(patchCall?.[1]?.body)) as Record<
        string,
        unknown
      >;
      expect(body.outcome).toBe("approved");
      expect("servicePermitted" in body).toBe(false);
    });
  });
});
