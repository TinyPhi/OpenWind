import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import "../../i18n.js";
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const mockFetchWithAuth = vi.fn(
  (..._args: unknown[]): Promise<unknown> => Promise.resolve(null),
);
vi.mock("../../lib/api.js", () => ({
  API_URL: "/api",
  fetchWithAuth: (...args: unknown[]) => mockFetchWithAuth(...args),
}));

const mockShowAlert = vi.fn((_message: string): void => undefined);
vi.mock("../../components/global-alert-dialog.js", () => ({
  showAlert: (message: string) => mockShowAlert(message),
}));

interface EntityTypeContextValue {
  entityTypes: { id: string; name: string; plural: string }[];
  modules: unknown[];
  getTypeBySlug: (slug: string) => unknown;
  getTypeById: (id: string) => unknown;
  reload: () => void;
}
const mockUseEntityTypes = vi.fn(
  (): EntityTypeContextValue => ({
    entityTypes: [],
    modules: [],
    getTypeBySlug: () => undefined,
    getTypeById: () => undefined,
    reload: () => undefined,
  }),
);
vi.mock("../../entity-type-context.js", () => ({
  useEntityTypes: () => mockUseEntityTypes(),
}));

const { clearUsersCache } = await import("../../lib/use-users.js");
const { ScheduleRulesPage } = await import("./index.js");

const ENTITY_TYPE_A = {
  id: "et-1",
  name: "ticket",
  plural: "Tickets",
  icon: null,
  moduleId: null,
};

const WORKFLOW_A = { id: "wf-1", name: "Ticket Workflow" };
const USER_A = { userId: "u-1", displayName: "Jane Doe" };
const TEAM_A = { id: "team-1", name: "Platform Team" };

const RULE_A = {
  id: "rule-1",
  name: "Weekly Standup",
  description: null,
  cronExpr: "0 9 * * 1",
  cronHuman: "At 09:00 on Monday",
  timezone: "UTC",
  status: "active",
  entityTypeId: "et-1",
  workflowId: "wf-1",
  catchUp: false,
  nextFireAt: "2026-09-22T09:00:00Z",
  template: {
    title: "Weekly Standup",
    teamId: "team-1",
    due_days: 2,
    remark: "Auto-created weekly standup ticket.",
  },
};

// Every refresh() fetches rules, workflows, users (via fetchUsersShared, cached
// on subsequent refreshes), and teams — route by URL so cached refreshes don't
// shift sequential mock queues.
let currentRulesData: unknown = [];
function queueRefresh(rulesData: unknown): void {
  currentRulesData = rulesData;
  mockFetchWithAuth.mockImplementation((url: unknown, init?: unknown) => {
    const u = String(url);
    const method = (init as { method?: string } | undefined)?.method;
    if (
      u.startsWith("/api/admin/schedule-rules") &&
      (!method || method === "GET")
    ) {
      return Promise.resolve({ data: currentRulesData });
    }
    if (u.startsWith("/api/workflows")) {
      return Promise.resolve({ data: [WORKFLOW_A] });
    }
    if (u.startsWith("/api/users")) {
      return Promise.resolve({ data: [USER_A] });
    }
    if (u.startsWith("/api/admin/teams")) {
      return Promise.resolve({ data: [TEAM_A] });
    }
    return Promise.resolve({ data: {} });
  });
}

function renderPage(): ReturnType<typeof render> {
  return render(
    <MemoryRouter>
      <ScheduleRulesPage />
    </MemoryRouter>,
  );
}

describe("ScheduleRulesPage", () => {
  beforeEach(() => {
    mockFetchWithAuth.mockReset();
    mockShowAlert.mockReset();
    clearUsersCache();
    mockUseEntityTypes.mockReturnValue({
      entityTypes: [ENTITY_TYPE_A],
      modules: [],
      getTypeBySlug: () => undefined,
      getTypeById: () => ENTITY_TYPE_A,
      reload: () => undefined,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("renders the rule list with humanized cron and workflow name", async () => {
    queueRefresh([RULE_A]);
    renderPage();

    await waitFor(() =>
      expect(screen.getByText("Weekly Standup")).toBeTruthy(),
    );
    expect(screen.getByText(/At 09:00 on Monday/)).toBeTruthy();
    expect(screen.getByText("Ticket Workflow")).toBeTruthy();
  });

  it("lists the rules after the first page, so a rule saved last still appears", async () => {
    const newest = { ...RULE_A, id: "rule-2", name: "Newest Rule" };
    mockFetchWithAuth.mockImplementation((...args: unknown[]) => {
      const url = String(args[0]);
      if (!url.startsWith("/api/admin/schedule-rules")) {
        return Promise.resolve({ data: [] });
      }
      return Promise.resolve(
        url.includes("cursor=rule-1")
          ? { data: [newest], meta: { hasMore: false, nextCursor: null } }
          : { data: [RULE_A], meta: { hasMore: true, nextCursor: "rule-1" } },
      );
    });
    renderPage();

    expect(await screen.findByText("Newest Rule")).toBeTruthy();
    expect(screen.getByText("Weekly Standup")).toBeTruthy();
  });

  it("shows an empty state when there are no rules", async () => {
    queueRefresh([]);
    renderPage();

    await waitFor(() =>
      expect(screen.getByText("No schedule rules yet")).toBeTruthy(),
    );
  });

  it("opens the create modal, walks the 2-step wizard (scheduling -> ticket template), and posts a new rule with a computed cron expression", async () => {
    queueRefresh([]);
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("No schedule rules yet")).toBeTruthy(),
    );

    fireEvent.click(screen.getByText("New Rule"));

    // Step 1: Scheduling -- no raw cron textbox; a Repeats toggle + day/time
    // pickers compute the equivalent cron expression instead.
    expect(screen.queryByLabelText(/Cron Expression/)).toBeNull();
    fireEvent.change(screen.getByPlaceholderText("e.g. Weekly Standup"), {
      target: { value: "Monthly Review" },
    });
    fireEvent.click(screen.getByText("monthly"));
    fireEvent.change(screen.getByLabelText("Day of month"), {
      target: { value: "1" },
    });
    fireEvent.change(screen.getByLabelText("Time"), {
      target: { value: "09:00" },
    });
    fireEvent.click(screen.getByText("Next: Ticket template →"));

    // Step 2: Ticket template.
    await waitFor(() =>
      expect(
        screen.getByPlaceholderText("e.g. Weekly standup — {{date}}"),
      ).toBeTruthy(),
    );
    fireEvent.change(
      screen.getByPlaceholderText("e.g. Weekly standup — {{date}}"),
      {
        target: { value: "Monthly Review — {{month}}" },
      },
    );
    // Mandate fields -- defaults to Team mode; pick the team, due-days
    // offset, and remark (all required client-side before submit).
    const teamSelect = screen.getByText("Select a team…").closest("select");
    if (!teamSelect) throw new Error("team select not found");
    fireEvent.change(teamSelect, { target: { value: TEAM_A.id } });
    fireEvent.change(screen.getByLabelText(/Due — days after creation/), {
      target: { value: "3" },
    });
    fireEvent.change(screen.getByLabelText(/Remark/), {
      target: { value: "Auto-created by the monthly review rule." },
    });

    mockFetchWithAuth.mockResolvedValueOnce({ data: RULE_A });
    queueRefresh([RULE_A]);
    fireEvent.click(screen.getByText("Create rule"));

    function findPostCall(): unknown[] | undefined {
      return mockFetchWithAuth.mock.calls.find(
        (call) =>
          call[0] === "/api/admin/schedule-rules" &&
          (call[1] as { method?: string } | undefined)?.method === "POST",
      );
    }
    await waitFor(() => expect(findPostCall()).toBeTruthy());
    const postInit = findPostCall()?.[1] as { method: string; body: string };
    expect(postInit.method).toBe("POST");
    const postBody = JSON.parse(postInit.body) as {
      cronExpr: string;
      entityTypeId?: unknown;
    };
    expect(postBody.cronExpr).toBe("0 9 1 * *");
    // 2026-09-22 incident: the client used to guess entityTypeId from a
    // possibly-paginated entity-types list and could silently send the
    // wrong one -- it must never be sent at all now; the server resolves
    // the tenant's "ticket" entity type itself.
    expect(postBody.entityTypeId).toBeUndefined();
  });

  it("prefills the frequency picker from an existing rule's cron expression when editing", async () => {
    queueRefresh([RULE_A]); // RULE_A.cronExpr = "0 9 * * 1" (weekly, Monday, 09:00)
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("Weekly Standup")).toBeTruthy(),
    );

    fireEvent.click(screen.getByLabelText("Edit rule"));

    await waitFor(() =>
      expect(screen.getByDisplayValue("Weekly Standup")).toBeTruthy(),
    );
    const daySelect = screen.getByLabelText("Day") as HTMLSelectElement;
    expect(daySelect.value).toBe("1");
    const timeInput = screen.getByLabelText("Time") as HTMLInputElement;
    expect(timeInput.value).toBe("09:00");
    expect(
      screen.queryByText(/cannot be represented by this picker/),
    ).toBeNull();
  });

  it("warns when an existing cron expression cannot be represented by the picker", async () => {
    const advancedRule = {
      ...RULE_A,
      cronExpr: "0 9 * * 1,3,5",
      cronHuman: "At 09:00 on Monday, Wednesday, and Friday",
    };
    queueRefresh([advancedRule]);
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("Weekly Standup")).toBeTruthy(),
    );

    fireEvent.click(screen.getByLabelText("Edit rule"));

    const warning = await screen.findByRole("alert");
    expect(warning.className).toContain("alert-warning");
    expect(warning.textContent).toContain("0 9 * * 1,3,5");
    expect(warning.textContent).toContain(
      "cannot be represented by this picker and will be replaced on save",
    );
  });

  it("keeps the unsupported-cron warning visible after picker interaction", async () => {
    const advancedRule = {
      ...RULE_A,
      cronExpr: "0 9 * * 1,3,5",
      cronHuman: "At 09:00 on Monday, Wednesday, and Friday",
    };
    queueRefresh([advancedRule]);
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("Weekly Standup")).toBeTruthy(),
    );

    fireEvent.click(screen.getByLabelText("Edit rule"));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "cannot be represented by this picker",
    );

    fireEvent.click(screen.getByText("monthly"));

    expect(screen.getByLabelText("Day of month")).toBeTruthy();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert").textContent).toContain(
      "cannot be represented by this picker",
    );
  });

  it("warns immediately when catch-up is enabled on an existing rule", async () => {
    queueRefresh([RULE_A]);
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("Weekly Standup")).toBeTruthy(),
    );

    fireEvent.click(screen.getByLabelText("Edit rule"));
    const catchUpCheckbox = await screen.findByLabelText(
      "Catch up on missed fires (worker was down)",
    );
    expect(screen.queryByRole("alert")).toBeNull();

    fireEvent.click(catchUpCheckbox);
    expect(screen.getByRole("alert").textContent).toContain(
      "Catch-up will create one ticket for each missed fire since the rule was last active.",
    );

    fireEvent.click(catchUpCheckbox);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("sends null for a description and workflow that were cleared on an edit", async () => {
    queueRefresh([{ ...RULE_A, description: "Every week" }]);
    renderPage();
    fireEvent.click(await screen.findByLabelText("Edit rule"));
    fireEvent.change(await screen.findByDisplayValue("Every week"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByTitle("Clear"));
    fireEvent.click(screen.getByText("Next: Ticket template →"));
    mockFetchWithAuth.mockResolvedValue({ data: [] });
    fireEvent.click(await screen.findByText("Save changes"));

    await waitFor(() =>
      expect(
        mockFetchWithAuth.mock.calls.some(
          (c) => (c[1] as { method?: string } | undefined)?.method === "PATCH",
        ),
      ).toBe(true),
    );
    const call = mockFetchWithAuth.mock.calls.find(
      (c) => (c[1] as { method?: string } | undefined)?.method === "PATCH",
    );
    expect(call?.[0]).toBe("/api/admin/schedule-rules/rule-1");
    expect(
      JSON.parse((call?.[1] as { body: string }).body) as unknown,
    ).toMatchObject({ description: null, workflowId: null });
  });

  it("computes a weekly cron expression from the frequency picker on save", async () => {
    queueRefresh([RULE_A]);
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("Weekly Standup")).toBeTruthy(),
    );

    fireEvent.click(screen.getByLabelText("Edit rule"));
    await waitFor(() => expect(screen.getByLabelText("Day")).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Day"), {
      target: { value: "5" }, // Friday
    });
    fireEvent.change(screen.getByLabelText("Time"), {
      target: { value: "14:30" },
    });
    fireEvent.click(screen.getByText("Next: Ticket template →"));

    await waitFor(() => expect(screen.getByText("Save changes")).toBeTruthy());
    mockFetchWithAuth.mockResolvedValueOnce({ data: RULE_A });
    queueRefresh([RULE_A]);
    fireEvent.click(screen.getByText("Save changes"));

    await waitFor(() =>
      expect(
        mockFetchWithAuth.mock.calls.some(
          (call) => call[0] === "/api/admin/schedule-rules/rule-1",
        ),
      ).toBe(true),
    );
    const patchCall = mockFetchWithAuth.mock.calls.find(
      (call) => call[0] === "/api/admin/schedule-rules/rule-1",
    );
    const patchInit = patchCall?.[1] as { method: string; body: string };
    expect(patchInit.method).toBe("PATCH");
    expect((JSON.parse(patchInit.body) as { cronExpr: string }).cronExpr).toBe(
      "30 14 * * 5",
    );
  });

  it.each([
    ["fractional", "1.5"],
    ["negative", "-1"],
    ["above the maximum", "3651"],
  ])("rejects a %s due-days value before saving", async (_case, value) => {
    queueRefresh([RULE_A]);
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("Weekly Standup")).toBeTruthy(),
    );

    fireEvent.click(screen.getByLabelText("Edit rule"));
    await waitFor(() => expect(screen.getByLabelText("Day")).toBeTruthy());
    fireEvent.click(screen.getByText("Next: Ticket template →"));

    const dueDaysInput = screen.getByLabelText(
      /Due — days after creation/,
    ) as HTMLInputElement;
    expect(dueDaysInput.step).toBe("1");
    expect(dueDaysInput.max).toBe("3650");
    fireEvent.change(dueDaysInput, { target: { value } });

    expect(
      screen.getByText(
        "Due after (days) must be a whole number between 0 and 3650.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByText("Save changes"));
    expect(
      mockFetchWithAuth.mock.calls.some(
        (call) =>
          call[0] === "/api/admin/schedule-rules/rule-1" &&
          (call[1] as { method?: string } | undefined)?.method === "PATCH",
      ),
    ).toBe(false);
  });

  it("submits a valid due-days value in the PATCH request", async () => {
    queueRefresh([RULE_A]);
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("Weekly Standup")).toBeTruthy(),
    );

    fireEvent.click(screen.getByLabelText("Edit rule"));
    await waitFor(() => expect(screen.getByLabelText("Day")).toBeTruthy());
    fireEvent.click(screen.getByText("Next: Ticket template →"));

    fireEvent.change(screen.getByLabelText(/Due — days after creation/), {
      target: { value: "5" },
    });
    mockFetchWithAuth.mockResolvedValueOnce({ data: RULE_A });
    queueRefresh([RULE_A]);
    fireEvent.click(screen.getByText("Save changes"));

    const findPatchCall = (): unknown[] | undefined =>
      mockFetchWithAuth.mock.calls.find(
        (call) =>
          call[0] === "/api/admin/schedule-rules/rule-1" &&
          (call[1] as { method?: string } | undefined)?.method === "PATCH",
      );
    await waitFor(() => expect(findPatchCall()).toBeTruthy());
    const patchInit = findPatchCall()?.[1] as { body: string };
    const patchBody = JSON.parse(patchInit.body) as {
      template: { due_days: number };
    };
    expect(patchBody.template.due_days).toBe(5);
  });

  it("lets you search and pick a workflow from a searchable dropdown", async () => {
    queueRefresh([]);
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("No schedule rules yet")).toBeTruthy(),
    );

    fireEvent.click(screen.getByText("New Rule"));
    fireEvent.click(screen.getByText("Search and select a workflow…"));
    fireEvent.change(screen.getByPlaceholderText("Search…"), {
      target: { value: "Ticket" },
    });
    fireEvent.click(screen.getByText("Ticket Workflow"));

    expect(screen.getAllByText("Ticket Workflow").length).toBeGreaterThan(0);
  });

  it("offers common timezones as a picker instead of a free-text IANA input", async () => {
    queueRefresh([]);
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("No schedule rules yet")).toBeTruthy(),
    );

    fireEvent.click(screen.getByText("New Rule"));

    const tzSelect = screen.getByLabelText(/Timezone/) as HTMLSelectElement;
    expect(tzSelect.tagName).toBe("SELECT");
    fireEvent.change(tzSelect, { target: { value: "Europe/London" } });
    expect(tzSelect.value).toBe("Europe/London");
  });

  it("defaults a new rule to UTC fallback when no tenant timezone is set (#1158)", async () => {
    queueRefresh([]);
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("No schedule rules yet")).toBeTruthy(),
    );

    fireEvent.click(screen.getByText("New Rule"));

    expect((screen.getByLabelText(/Timezone/) as HTMLSelectElement).value).toBe(
      "UTC",
    );
  });

  it("defaults a new rule to tenant default timezone when configured (#1158)", async () => {
    queueRefresh([]);
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("No schedule rules yet")).toBeTruthy(),
    );

    mockFetchWithAuth.mockResolvedValueOnce({
      data: { defaultTimezone: "America/New_York" },
    });
    fireEvent.click(screen.getByText("New Rule"));

    await waitFor(() =>
      expect(
        (screen.getByLabelText(/Timezone/) as HTMLSelectElement).value,
      ).toBe("America/New_York"),
    );
  });

  it("keeps UTC on an existing rule saved with it", async () => {
    queueRefresh([RULE_A]);
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("Weekly Standup")).toBeTruthy(),
    );

    fireEvent.click(screen.getByLabelText("Edit rule"));

    expect(
      ((await screen.findByLabelText(/Timezone/)) as HTMLSelectElement).value,
    ).toBe("UTC");
  });

  it("does not overwrite user-selected timezone in create modal when tenant settings resolves late (G3)", async () => {
    queueRefresh([]);
    let resolveSettings: (val: unknown) => void = () => {};
    const settingsPromise = new Promise((resolve) => {
      resolveSettings = resolve;
    });

    renderPage();
    await waitFor(() =>
      expect(screen.getByText("No schedule rules yet")).toBeTruthy(),
    );

    mockFetchWithAuth.mockReturnValueOnce(settingsPromise);
    fireEvent.click(screen.getByText("New Rule"));
    const tzSelect = screen.getByLabelText(/Timezone/) as HTMLSelectElement;
    expect(tzSelect.value).toBe("UTC");

    // User explicitly changes timezone before fetch resolves
    fireEvent.change(tzSelect, { target: { value: "Europe/London" } });
    expect(tzSelect.value).toBe("Europe/London");

    // Fetch resolves late with tenant default
    resolveSettings({ data: { defaultTimezone: "America/New_York" } });
    await Promise.resolve();

    // Must NOT overwrite the user's manual selection
    expect(tzSelect.value).toBe("Europe/London");
  });

  it("preserves an existing timezone that is not in the picker options", async () => {
    const customTimezoneRule = {
      ...RULE_A,
      timezone: "Pacific/Auckland",
    };
    queueRefresh([customTimezoneRule]);
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("Weekly Standup")).toBeTruthy(),
    );

    fireEvent.click(screen.getByLabelText("Edit rule"));
    const timezoneSelect = (await screen.findByLabelText(
      /Timezone/,
    )) as HTMLSelectElement;
    expect(timezoneSelect.value).toBe("Pacific/Auckland");

    fireEvent.click(screen.getByText("Next: Ticket template →"));
    mockFetchWithAuth.mockResolvedValueOnce({ data: customTimezoneRule });
    queueRefresh([customTimezoneRule]);
    fireEvent.click(await screen.findByText("Save changes"));

    const findPatchCall = (): unknown[] | undefined =>
      mockFetchWithAuth.mock.calls.find(
        (call) =>
          call[0] === "/api/admin/schedule-rules/rule-1" &&
          (call[1] as { method?: string } | undefined)?.method === "PATCH",
      );
    await waitFor(() => expect(findPatchCall()).toBeTruthy());
    const patchInit = findPatchCall()?.[1] as { body: string };
    expect((JSON.parse(patchInit.body) as { timezone: string }).timezone).toBe(
      "Pacific/Auckland",
    );
  });

  it("says what pausing does for a rule with catch-up on, and names no record type", async () => {
    queueRefresh([{ ...RULE_A, catchUp: true }]);
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("Weekly Standup")).toBeTruthy(),
    );

    fireEvent.click(screen.getByLabelText("Pause rule"));
    expect(screen.getByText(/Catch-up is on/)).toBeTruthy();
    expect(screen.getByRole("alertdialog").textContent).not.toMatch(/ticket/i);
  });

  it("toggles pause/resume on a rule", async () => {
    queueRefresh([RULE_A]);
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("Weekly Standup")).toBeTruthy(),
    );

    fireEvent.click(screen.getByLabelText("Pause rule"));
    expect(screen.getByText("Pause schedule rule?")).toBeTruthy();
    expect(
      mockFetchWithAuth.mock.calls.some(
        (c) => (c[1] as { method?: string } | undefined)?.method === "PATCH",
      ),
    ).toBe(false);

    mockFetchWithAuth.mockResolvedValueOnce({ data: {} });
    queueRefresh([{ ...RULE_A, status: "paused" }]);
    fireEvent.click(screen.getByRole("button", { name: "Pause rule" }));

    await waitFor(() =>
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        "/api/admin/schedule-rules/rule-1",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ status: "paused" }),
        }),
      ),
    );
  });

  it("resumes a paused rule straight away, without a warning", async () => {
    queueRefresh([{ ...RULE_A, status: "paused" }]);
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("Weekly Standup")).toBeTruthy(),
    );

    mockFetchWithAuth.mockResolvedValueOnce({ data: {} });
    queueRefresh([RULE_A]);
    fireEvent.click(screen.getByLabelText("Resume rule"));

    expect(screen.queryByText("Pause schedule rule?")).toBeNull();
    await waitFor(() =>
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        "/api/admin/schedule-rules/rule-1",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ status: "active" }),
        }),
      ),
    );
  });

  it("warns before deleting and only deletes on confirm", async () => {
    queueRefresh([RULE_A]);
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("Weekly Standup")).toBeTruthy(),
    );

    expect(screen.queryByLabelText("Archive rule")).toBeNull();
    fireEvent.click(screen.getByLabelText("Delete rule"));
    expect(screen.getByText("Delete schedule rule?")).toBeTruthy();
    expect(screen.getByText(/This cannot be undone/)).toBeTruthy();
    expect(
      mockFetchWithAuth.mock.calls.some(
        (c) => (c[1] as { method?: string } | undefined)?.method === "DELETE",
      ),
    ).toBe(false);

    mockFetchWithAuth.mockResolvedValueOnce({ data: {} });
    queueRefresh([]);
    fireEvent.click(screen.getByText("Delete"));
    await waitFor(() =>
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        "/api/admin/schedule-rules/rule-1",
        expect.objectContaining({ method: "DELETE" }),
      ),
    );
  });

  it("has no archive button, and cannot pause an already archived rule", async () => {
    queueRefresh([{ ...RULE_A, status: "archived" }]);
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("Weekly Standup")).toBeTruthy(),
    );

    expect(screen.queryByLabelText("Archive rule")).toBeNull();
    expect(
      (screen.getByLabelText("Pause rule") as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});
