import type React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  waitFor,
  cleanup,
  fireEvent,
} from "@testing-library/react";
import { MemoryRouter, Routes, Route, useLocation } from "react-router-dom";
import "../../i18n.js";

const fetchWithAuth =
  vi.fn<(url: string, opts?: RequestInit | undefined) => Promise<unknown>>();
vi.mock("../../lib/api.js", () => ({
  fetchWithAuth: (url: string, opts?: RequestInit): unknown =>
    fetchWithAuth(url, opts),
  API_URL: "/api",
}));

vi.mock("../../entity-type-context.js", () => ({
  useEntityTypes: () => ({
    entityTypes: [
      {
        id: "et-1",
        name: "ticket",
        plural: "Tickets",
        icon: null,
        moduleId: null,
      },
    ],
    modules: [],
    getTypeBySlug: () => ({
      id: "et-1",
      name: "ticket",
      plural: "Tickets",
      icon: null,
      moduleId: null,
    }),
    getTypeById: () => ({
      id: "et-1",
      name: "ticket",
      plural: "Tickets",
      icon: null,
      moduleId: null,
    }),
    reload: () => {},
  }),
}));

vi.mock("../../hooks/use-file-upload.js", () => ({
  useFileUpload: () => ({
    stagedFiles: [],
    addFiles: vi.fn(),
    removeFile: vi.fn(),
    pendingCount: 0,
    cleanFileIds: [],
  }),
}));

const { clearUsersCache } = await import("../../lib/use-users.js");
const { CustomerRecordCreate } = await import("./record-create.js");

const FIELDS = [
  {
    id: "f-title",
    name: "title",
    label: "Title",
    fieldType: "text",
    isRequired: true,
    isSystem: false,
    config: {},
  },
];

const FIELDS_WITH_OPTIONAL = [
  ...FIELDS,
  {
    id: "f-notes",
    name: "notes",
    label: "Notes",
    fieldType: "text",
    isRequired: false,
    isSystem: false,
    config: {},
  },
];

function renderAt(
  state: Record<string, unknown>,
  fields = FIELDS,
  teams: Array<{ id: string; name: string }> = [TEST_TEAM],
): ReturnType<typeof render> {
  fetchWithAuth.mockImplementation((url: string) => {
    if (url.includes("/fields")) return Promise.resolve({ data: fields });
    if (url.includes("/workflows")) return Promise.resolve({ data: [] });
    if (url.includes("/admin/teams")) return Promise.resolve({ data: teams });
    if (url.includes("/users")) return Promise.resolve({ data: [TEST_USER] });
    return Promise.reject(new Error(`unexpected fetch: ${url}`));
  });

  return render(
    <MemoryRouter
      initialEntries={[{ pathname: "/records/tickets/new", state }]}
    >
      <Routes>
        <Route
          path="/records/:typeSlug/new"
          element={<CustomerRecordCreate />}
        />
      </Routes>
    </MemoryRouter>,
  );
}

function titleInput(): HTMLInputElement {
  const label = screen.getByText("Title");
  const group = label.closest(".portal-field-group");
  if (!group) throw new Error("field group not found");
  const input = group.querySelector("input");
  if (!input) throw new Error("input not found");
  return input;
}

// assignedTo/dueDate/remark are mandatory (platform-wide invariant) as of
// the tracking-only mandatory-fields sync -- fill all three before
// submitting in tests unrelated to that guard itself.
const TEST_USER = {
  userId: "u-1",
  displayName: "Test Assignee",
  loginName: "test-assignee",
  email: "assignee@example.com",
};

// docs/specs/team-assign-oncall-fallback.md R1 fixture.
const TEST_TEAM = { id: "team-1", name: "Platform Engineering" };

async function fillMandatoryFields(pickUser = true): Promise<void> {
  if (pickUser) {
    fireEvent.click(screen.getByText("Unassigned"));
    const option = await screen.findByText(TEST_USER.displayName);
    fireEvent.click(option);
  }

  const dueDateLabel = screen.getByText("Due Date");
  const dueDateGroup = dueDateLabel.closest(".portal-field-group");
  if (!dueDateGroup) throw new Error("due date field group not found");
  const dueDateInput = dueDateGroup.querySelector("input");
  if (!dueDateInput) throw new Error("due date input not found");
  fireEvent.change(dueDateInput, { target: { value: "2026-01-01T09:00" } });

  const remarkLabel = screen.getByText("Remark");
  const remarkGroup = remarkLabel.closest(".portal-field-group");
  if (!remarkGroup) throw new Error("remark field group not found");
  const remarkInput = remarkGroup.querySelector("textarea");
  if (!remarkInput) throw new Error("remark input not found");
  fireEvent.change(remarkInput, { target: { value: "a remark" } });
}

describe("CustomerRecordCreate — hosted ticket-create handoff prefill", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearUsersCache();
  });

  afterEach(() => {
    cleanup();
  });

  // spec R1/T4 -- prefillFields seeds fieldValues once the field schema loads.
  it("seeds fieldValues from routeState.prefillFields, keyed by field name", async () => {
    renderAt({
      entityTypeId: "et-1",
      workflowId: "wf-1",
      prefillFields: { title: "Client dinner" },
    });

    await waitFor(() => {
      expect(titleInput().value).toBe("Client dinner");
    });
  });

  // spec R3/T7 -- landing on a pre-filled form must never itself create the
  // ticket; only an explicit user submit may call the create endpoint.
  it("does not call POST /entities on mount, even with prefillFields present", async () => {
    renderAt({
      entityTypeId: "et-1",
      workflowId: "wf-1",
      prefillFields: { title: "Client dinner" },
    });

    await waitFor(() => {
      expect(titleInput().value).toBe("Client dinner");
    });
    expect(fetchWithAuth).not.toHaveBeenCalledWith(
      "/api/entities",
      expect.objectContaining({ method: "POST" }),
    );
  });

  // No prefillFields at all -- existing behavior (empty form) must be unaffected.
  it("with no prefillFields, fieldValues stays empty as before", async () => {
    renderAt({ entityTypeId: "et-1", workflowId: "wf-1" });

    await waitFor(() => {
      expect(screen.getByText("Title")).toBeDefined();
    });
    expect(titleInput().value).toBe("");
  });
});

describe("CustomerRecordCreate — Mandate/Other tabs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearUsersCache();
  });

  afterEach(() => {
    cleanup();
  });

  it("shows required custom fields (title) on the Mandate tab and optional ones only on Other", async () => {
    renderAt(
      { entityTypeId: "et-1", workflowId: "wf-1" },
      FIELDS_WITH_OPTIONAL,
    );

    await waitFor(() => {
      expect(screen.getByText("Mandate")).toBeDefined();
    });

    expect(screen.getByText("Title")).toBeDefined();
    expect(screen.queryByText("Notes")).toBeNull();

    fireEvent.click(screen.getByText("Other"));
    await waitFor(() => {
      expect(screen.getByText("Notes")).toBeDefined();
    });
    expect(screen.queryByText("Title")).toBeNull();
  });

  // docs/specs/team-assign-oncall-fallback.md R2 -- team_id is a real,
  // optional entity field (excluded from the generic Other-tab list) once
  // this ships, so the fixture below simulates that shape directly.
  it("never shows team_id in the Other tab, even though it's a real optional field", async () => {
    const FIELDS_WITH_TEAM_ID = [
      ...FIELDS,
      {
        id: "f-team-id",
        name: "team_id",
        label: "Team",
        fieldType: "text",
        isRequired: false,
        isSystem: false,
        config: { virtual: true },
      },
    ];
    renderAt({ entityTypeId: "et-1", workflowId: "wf-1" }, FIELDS_WITH_TEAM_ID);

    await waitFor(() => {
      expect(screen.getByText("Mandate")).toBeDefined();
    });

    fireEvent.click(screen.getByText("Other"));
    await waitFor(() => {
      expect(
        screen.getByText("No other fields defined for this entity type."),
      ).toBeDefined();
    });
  });

  // docs/specs/mandatory-ticket-fields.md R2: an engine-written (readOnly) field, like tender's
  // submitted_at, is never filled in by hand.
  it("leaves a read-only field out of the form", async () => {
    renderAt({ entityTypeId: "et-1", workflowId: "wf-1" }, [
      ...FIELDS,
      {
        id: "f-submitted",
        name: "submitted_at",
        label: "Submitted At",
        fieldType: "datetime",
        isRequired: false,
        isSystem: true,
        config: { readOnly: true },
      },
    ]);

    await waitFor(() => {
      expect(screen.getByText("Mandate")).toBeDefined();
    });
    fireEvent.click(screen.getByText("Other"));
    await waitFor(() => {
      expect(
        screen.getByText("No other fields defined for this entity type."),
      ).toBeDefined();
    });
    expect(screen.queryByText("Submitted At")).toBeNull();
  });
});

// docs/specs/team-assign-oncall-fallback.md R1 -- User/Team assign-mode
// toggle, exactly one required.
describe("CustomerRecordCreate — User/Team assign-mode toggle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearUsersCache();
  });

  afterEach(() => {
    cleanup();
  });

  it("defaults to User mode, showing the UserPicker", async () => {
    renderAt({ entityTypeId: "et-1", workflowId: "wf-1" });

    await waitFor(() => {
      expect(screen.getByText("Unassigned")).toBeDefined();
    });
  });

  it("switches to Team mode, showing the team picker instead of the user picker", async () => {
    renderAt({ entityTypeId: "et-1", workflowId: "wf-1" });

    await waitFor(() => {
      expect(screen.getByText("Unassigned")).toBeDefined();
    });

    fireEvent.click(screen.getByText("Team"));

    await waitFor(() => {
      expect(screen.getByText("Select a team…")).toBeDefined();
    });
    expect(screen.queryByText("Unassigned")).toBeNull();
  });

  it("blocks submit in Team mode while Due Date and Remark are empty", async () => {
    renderAt({ entityTypeId: "et-1", workflowId: "wf-1" });

    await waitFor(() => {
      expect(screen.getByText("Title")).toBeDefined();
    });

    fireEvent.change(titleInput(), { target: { value: "Some ticket" } });
    fireEvent.click(screen.getByText("Team"));
    fireEvent.click(screen.getByText("Create Ticket"));

    await waitFor(() => {
      expect(
        screen.getByText("Due Date and Remark are required."),
      ).toBeDefined();
    });
    expect(fetchWithAuth).not.toHaveBeenCalledWith(
      "/api/entities",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("submits with teamId (not assignedTo) once Team mode is filled", async () => {
    renderAt({ entityTypeId: "et-1", workflowId: "wf-1" });

    await waitFor(() => {
      expect(screen.getByText("Title")).toBeDefined();
    });

    fetchWithAuth.mockImplementation((url: string, opts?: RequestInit) => {
      if (url.includes("/fields")) return Promise.resolve({ data: FIELDS });
      if (url.includes("/workflows")) return Promise.resolve({ data: [] });
      if (url.includes("/admin/teams"))
        return Promise.resolve({ data: [TEST_TEAM] });
      if (url.includes("/users")) return Promise.resolve({ data: [TEST_USER] });
      if (url === "/api/entities" && opts?.method === "POST") {
        return Promise.resolve({ data: { id: "new-ticket-1" } });
      }
      return Promise.reject(new Error(`unexpected fetch: ${url}`));
    });

    fireEvent.change(titleInput(), { target: { value: "Some ticket" } });
    fireEvent.click(screen.getByText("Team"));
    fireEvent.click(screen.getByText("Select a team…"));
    const teamOption = await screen.findByText(TEST_TEAM.name);
    fireEvent.click(teamOption);

    const dueDateLabel = screen.getByText("Due Date");
    const dueDateGroup = dueDateLabel.closest(".portal-field-group");
    if (!dueDateGroup) throw new Error("due date field group not found");
    const dueDateInput = dueDateGroup.querySelector("input");
    if (!dueDateInput) throw new Error("due date input not found");
    fireEvent.change(dueDateInput, { target: { value: "2026-01-01T09:00" } });

    const remarkLabel = screen.getByText("Remark");
    const remarkGroup = remarkLabel.closest(".portal-field-group");
    if (!remarkGroup) throw new Error("remark field group not found");
    const remarkInput = remarkGroup.querySelector("textarea");
    if (!remarkInput) throw new Error("remark input not found");
    fireEvent.change(remarkInput, { target: { value: "a remark" } });

    fireEvent.click(screen.getByText("Create Ticket"));

    await waitFor(() => {
      const call = fetchWithAuth.mock.calls.find(
        ([url, opts]) => url === "/api/entities" && opts?.method === "POST",
      );
      expect(call).toBeDefined();
      const body = JSON.parse(String(call?.[1]?.body)) as {
        assignedTo?: string;
        teamId?: string;
      };
      expect(body.teamId).toBe(TEST_TEAM.id);
      expect(body.assignedTo).toBeUndefined();
    });
  });
});

// assignedTo/dueDate are mandatory (platform-wide invariant, tracking-only
// mandatory-fields sync) -- client-side mirror of the server-side schema.
describe("CustomerRecordCreate — mandatory assignedTo/dueDate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearUsersCache();
  });

  afterEach(() => {
    cleanup();
  });

  it("blocks submit and never calls POST /entities when Due Date and Remark are empty", async () => {
    renderAt({ entityTypeId: "et-1", workflowId: "wf-1" });

    await waitFor(() => {
      expect(screen.getByText("Title")).toBeDefined();
    });

    fireEvent.change(titleInput(), { target: { value: "Some ticket" } });
    fireEvent.click(screen.getByText("Create Ticket"));

    await waitFor(() => {
      expect(
        screen.getByText("Due Date and Remark are required."),
      ).toBeDefined();
    });
    expect(fetchWithAuth).not.toHaveBeenCalledWith(
      "/api/entities",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("submits successfully once both are filled", async () => {
    renderAt({ entityTypeId: "et-1", workflowId: "wf-1" });

    await waitFor(() => {
      expect(screen.getByText("Title")).toBeDefined();
    });

    fetchWithAuth.mockImplementation((url: string, opts?: RequestInit) => {
      if (url.includes("/fields")) return Promise.resolve({ data: FIELDS });
      if (url.includes("/workflows")) return Promise.resolve({ data: [] });
      if (url.includes("/admin/teams"))
        return Promise.resolve({ data: [TEST_TEAM] });
      if (url.includes("/users")) return Promise.resolve({ data: [TEST_USER] });
      if (url === "/api/entities" && opts?.method === "POST") {
        return Promise.resolve({ data: { id: "new-ticket-1" } });
      }
      return Promise.reject(new Error(`unexpected fetch: ${url}`));
    });

    fireEvent.change(titleInput(), { target: { value: "Some ticket" } });
    await fillMandatoryFields();
    fireEvent.click(screen.getByText("Create Ticket"));

    await waitFor(() => {
      const call = fetchWithAuth.mock.calls.find(
        ([url, opts]) => url === "/api/entities" && opts?.method === "POST",
      );
      expect(call).toBeDefined();
      const body = JSON.parse(String(call?.[1]?.body)) as {
        assignedTo?: string;
        dueDate?: string;
      };
      expect(body.assignedTo).toBe(TEST_USER.userId);
      expect(body.dueDate).toBeTruthy();
    });
  });

  // Owner decision 2026-10-19: "Unassigned" is the default and a valid choice.
  it("creates an unassigned ticket when nobody is picked", async () => {
    renderAt({ entityTypeId: "et-1", workflowId: "wf-1" });

    await waitFor(() => {
      expect(screen.getByText("Title")).toBeDefined();
    });

    fetchWithAuth.mockImplementation((url: string, opts?: RequestInit) => {
      if (url.includes("/fields")) return Promise.resolve({ data: FIELDS });
      if (url.includes("/workflows")) return Promise.resolve({ data: [] });
      if (url.includes("/admin/teams"))
        return Promise.resolve({ data: [TEST_TEAM] });
      if (url.includes("/users")) return Promise.resolve({ data: [TEST_USER] });
      if (url === "/api/entities" && opts?.method === "POST") {
        return Promise.resolve({ data: { id: "new-ticket-1" } });
      }
      return Promise.reject(new Error(`unexpected fetch: ${url}`));
    });

    fireEvent.change(titleInput(), { target: { value: "Some ticket" } });
    await fillMandatoryFields(false);
    fireEvent.click(screen.getByText("Create Ticket"));

    await waitFor(() => {
      const call = fetchWithAuth.mock.calls.find(
        ([url, opts]) => url === "/api/entities" && opts?.method === "POST",
      );
      expect(call).toBeDefined();
      const body = JSON.parse(String(call?.[1]?.body)) as Record<
        string,
        unknown
      >;
      expect(body).not.toHaveProperty("assignedTo");
      expect(body).not.toHaveProperty("teamId");
    });
  });
});

// docs/specs/ticket-severity-and-tags.md R1/T12
describe("CustomerRecordCreate — severity field", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearUsersCache();
  });

  afterEach(() => {
    cleanup();
  });

  it("defaults to Medium and submits it unconditionally on create", async () => {
    renderAt({ entityTypeId: "et-1", workflowId: "wf-1" });

    await waitFor(() => {
      expect(screen.getByText("Medium")).toBeDefined();
    });

    fetchWithAuth.mockImplementation((url: string, opts?: RequestInit) => {
      if (url.includes("/fields")) return Promise.resolve({ data: FIELDS });
      if (url.includes("/workflows")) return Promise.resolve({ data: [] });
      if (url.includes("/admin/teams"))
        return Promise.resolve({ data: [TEST_TEAM] });
      if (url.includes("/users")) return Promise.resolve({ data: [TEST_USER] });
      if (url === "/api/entities" && opts?.method === "POST") {
        return Promise.resolve({ data: { id: "new-ticket-1" } });
      }
      return Promise.reject(new Error(`unexpected fetch: ${url}`));
    });

    fireEvent.change(titleInput(), { target: { value: "Some ticket" } });
    await fillMandatoryFields();
    fireEvent.click(screen.getByText("Create Ticket"));

    await waitFor(() => {
      const call = fetchWithAuth.mock.calls.find(
        ([url, opts]) => url === "/api/entities" && opts?.method === "POST",
      );
      expect(call).toBeDefined();
      const body = JSON.parse(String(call?.[1]?.body)) as {
        severity?: string;
      };
      expect(body.severity).toBe("medium");
    });
  });

  it("submits the changed severity when a different level is selected", async () => {
    renderAt({ entityTypeId: "et-1", workflowId: "wf-1" });

    await waitFor(() => {
      expect(screen.getByText("Medium")).toBeDefined();
    });

    fireEvent.click(screen.getByText("Medium"));
    const criticalOption = await screen.findByRole("button", {
      name: "Critical",
    });
    fireEvent.click(criticalOption);
    await waitFor(() => {
      expect(screen.getByText("Critical")).toBeDefined();
    });

    fetchWithAuth.mockImplementation((url: string, opts?: RequestInit) => {
      if (url.includes("/fields")) return Promise.resolve({ data: FIELDS });
      if (url.includes("/workflows")) return Promise.resolve({ data: [] });
      if (url.includes("/admin/teams"))
        return Promise.resolve({ data: [TEST_TEAM] });
      if (url.includes("/users")) return Promise.resolve({ data: [TEST_USER] });
      if (url === "/api/entities" && opts?.method === "POST") {
        return Promise.resolve({ data: { id: "new-ticket-1" } });
      }
      return Promise.reject(new Error(`unexpected fetch: ${url}`));
    });

    fireEvent.change(titleInput(), { target: { value: "Some ticket" } });
    await fillMandatoryFields();
    fireEvent.click(screen.getByText("Create Ticket"));

    await waitFor(() => {
      const call = fetchWithAuth.mock.calls.find(
        ([url, opts]) => url === "/api/entities" && opts?.method === "POST",
      );
      expect(call).toBeDefined();
      const body = JSON.parse(String(call?.[1]?.body)) as {
        severity?: string;
      };
      expect(body.severity).toBe("critical");
    });
  });
});

// The warning from POST /entities (#1022, #1040): shown on the record page, or in the global alert
// when a returnTo page is used, and never when nothing went wrong.
describe("CustomerRecordCreate — remark warning after create", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearUsersCache();
  });

  afterEach(() => {
    cleanup();
  });

  function Landing({ label }: { label: string }): React.ReactElement {
    const state = useLocation().state as { notice?: string } | null;
    return (
      <div>
        <span>{label}</span>
        <span data-testid="notice">{state?.notice ?? "none"}</span>
      </div>
    );
  }

  async function createTicket(
    state: Record<string, unknown>,
    postResponse: Record<string, unknown>,
  ): Promise<void> {
    fetchWithAuth.mockImplementation((url: string, opts?: RequestInit) => {
      if (url.includes("/fields")) return Promise.resolve({ data: FIELDS });
      if (url.includes("/workflows")) return Promise.resolve({ data: [] });
      if (url.includes("/admin/teams"))
        return Promise.resolve({ data: [TEST_TEAM] });
      if (url.includes("/users")) return Promise.resolve({ data: [TEST_USER] });
      if (url === "/api/entities" && opts?.method === "POST") {
        return Promise.resolve(postResponse);
      }
      return Promise.reject(new Error(`unexpected fetch: ${url}`));
    });
    render(
      <MemoryRouter
        initialEntries={[{ pathname: "/records/tickets/new", state }]}
      >
        <Routes>
          <Route
            path="/records/:typeSlug/new"
            element={<CustomerRecordCreate />}
          />
          <Route
            path="/records/:typeSlug/:id"
            element={<Landing label="record page" />}
          />
          <Route
            path="/handoff-done"
            element={<Landing label="return page" />}
          />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByText("Title")).toBeDefined();
    });
    fireEvent.change(titleInput(), { target: { value: "Some ticket" } });
    fireEvent.click(screen.getByText("Team"));
    fireEvent.click(screen.getByText("Select a team…"));
    fireEvent.click(await screen.findByText(TEST_TEAM.name));
    const dueDate = screen
      .getByText("Due Date")
      .closest(".portal-field-group")
      ?.querySelector("input");
    const remark = screen
      .getByText("Remark")
      .closest(".portal-field-group")
      ?.querySelector("textarea");
    if (!dueDate || !remark) throw new Error("form fields not found");
    fireEvent.change(dueDate, { target: { value: "2026-01-01T09:00" } });
    fireEvent.change(remark, { target: { value: "a remark" } });
    fireEvent.click(screen.getByText("Create Ticket"));
  }

  const WARNED = {
    data: { id: "new-ticket-1" },
    warnings: ["remark_comment_failed"],
  };

  it("hands the notice to the record page when the first comment failed", async () => {
    await createTicket({ entityTypeId: "et-1", workflowId: "wf-1" }, WARNED);
    await waitFor(() => {
      expect(screen.getByText("record page")).toBeDefined();
    });
    expect(screen.getByTestId("notice").textContent).toMatch(
      /remark could not be added as the first comment/,
    );
  });

  it("passes no notice when there is no warning", async () => {
    await createTicket(
      { entityTypeId: "et-1", workflowId: "wf-1" },
      { data: { id: "new-ticket-1" } },
    );
    await waitFor(() => {
      expect(screen.getByText("record page")).toBeDefined();
    });
    expect(screen.getByTestId("notice").textContent).toBe("none");
  });

  it("uses the global alert, not navigation state, when returnTo is set", async () => {
    const alerts: string[] = [];
    const onAlert = (e: Event): void => {
      alerts.push((e as CustomEvent<{ message: string }>).detail.message);
    };
    window.addEventListener("ui:alert-dialog", onAlert);
    try {
      await createTicket(
        {
          entityTypeId: "et-1",
          workflowId: "wf-1",
          returnTo: "/handoff-done",
        },
        WARNED,
      );
      await waitFor(() => {
        expect(screen.getByText("return page")).toBeDefined();
      });
      expect(screen.getByTestId("notice").textContent).toBe("none");
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toMatch(/remark could not be added/);
    } finally {
      window.removeEventListener("ui:alert-dialog", onAlert);
    }
  });

  it.each(["//evil.example", "/\\evil.example", "https://evil.example"])(
    "ignores a returnTo of %s that points off the app",
    async (returnTo) => {
      await createTicket(
        { entityTypeId: "et-1", workflowId: "wf-1", returnTo },
        { data: { id: "new-ticket-1" } },
      );
      await waitFor(() => {
        expect(screen.getByText("record page")).toBeDefined();
      });
    },
  );
});
