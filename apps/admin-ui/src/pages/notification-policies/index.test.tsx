import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import "../../i18n.js";
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
} from "@testing-library/react";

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

const { NotificationPoliciesPage } = await import("./index.js");

const TEAM_A = { id: "team-1", name: "Platform On-Call" };
const WORKFLOW_A = { id: "wf-1", name: "Ticket Workflow" };

const POLICY_A = {
  id: "policy-1",
  teamId: "team-1",
  workflowTypeId: null,
  severity: "critical",
  channels: ["email", "sms"],
  notifyBackup: true,
  notifyEscalationManager: false,
};

function renderPage(): ReturnType<typeof render> {
  return render(<NotificationPoliciesPage />);
}

describe("NotificationPoliciesPage", () => {
  beforeEach(() => {
    mockFetchWithAuth.mockReset();
    mockShowAlert.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders the policy list with resolved team name and channels", async () => {
    mockFetchWithAuth.mockResolvedValueOnce({ data: [POLICY_A] });
    mockFetchWithAuth.mockResolvedValueOnce({ data: [TEAM_A] });
    mockFetchWithAuth.mockResolvedValueOnce({ data: [WORKFLOW_A] });
    renderPage();

    await waitFor(() =>
      expect(
        screen
          .getAllByText("Platform On-Call")
          .some((el) => el.tagName === "TD"),
      ).toBe(true),
    );
    expect(screen.getByText("email, sms")).toBeTruthy();
    expect(
      screen.getAllByText("critical").some((el) => el.tagName === "TD"),
    ).toBe(true);
  });

  it("shows an empty state when there are no policies", async () => {
    mockFetchWithAuth.mockResolvedValueOnce({ data: [] });
    mockFetchWithAuth.mockResolvedValueOnce({ data: [] });
    mockFetchWithAuth.mockResolvedValueOnce({ data: [] });
    renderPage();

    await waitFor(() =>
      expect(screen.getByText("No notification policies yet")).toBeTruthy(),
    );
  });

  it("sends null for a team and workflow set back to any on an edit", async () => {
    mockFetchWithAuth.mockResolvedValueOnce({
      data: [{ ...POLICY_A, workflowTypeId: "wf-1" }],
    });
    mockFetchWithAuth.mockResolvedValueOnce({ data: [TEAM_A] });
    mockFetchWithAuth.mockResolvedValueOnce({ data: [WORKFLOW_A] });
    renderPage();
    fireEvent.click(await screen.findByLabelText("Edit Policy"));
    fireEvent.change(await screen.findByDisplayValue("Platform On-Call"), {
      target: { value: "" },
    });
    fireEvent.change(screen.getByDisplayValue("Ticket Workflow"), {
      target: { value: "" },
    });
    mockFetchWithAuth.mockResolvedValue({ data: [] });
    fireEvent.click(screen.getByText("Save changes"));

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
    expect(call?.[0]).toBe("/api/admin/notification-policies/policy-1");
    expect(
      JSON.parse((call?.[1] as { body: string }).body) as unknown,
    ).toMatchObject({ teamId: null, workflowTypeId: null });
  });

  it("opens the create modal and posts a new policy", async () => {
    mockFetchWithAuth.mockResolvedValueOnce({ data: [] });
    mockFetchWithAuth.mockResolvedValueOnce({ data: [TEAM_A] });
    mockFetchWithAuth.mockResolvedValueOnce({ data: [WORKFLOW_A] });
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("No notification policies yet")).toBeTruthy(),
    );

    fireEvent.click(screen.getByText("New Policy"));

    mockFetchWithAuth.mockResolvedValueOnce({ data: POLICY_A });
    mockFetchWithAuth.mockResolvedValueOnce({ data: [POLICY_A] });
    mockFetchWithAuth.mockResolvedValueOnce({ data: [TEAM_A] });
    mockFetchWithAuth.mockResolvedValueOnce({ data: [WORKFLOW_A] });
    fireEvent.click(screen.getByText("Create policy"));

    await waitFor(() =>
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        "/api/admin/notification-policies",
        expect.objectContaining({ method: "POST" }),
      ),
    );
  });

  it("resolves a preview without mutating the policy list", async () => {
    mockFetchWithAuth.mockResolvedValueOnce({ data: [POLICY_A] });
    mockFetchWithAuth.mockResolvedValueOnce({ data: [TEAM_A] });
    mockFetchWithAuth.mockResolvedValueOnce({ data: [WORKFLOW_A] });
    renderPage();
    await waitFor(() =>
      expect(
        screen
          .getAllByText("Platform On-Call")
          .some((el) => el.tagName === "TD"),
      ).toBe(true),
    );

    mockFetchWithAuth.mockResolvedValueOnce({
      data: {
        policyId: "policy-1",
        matchedAt: "team",
        channels: ["email"],
        notifyBackup: true,
        notifyEscalationManager: false,
        recipients: [],
      },
    });
    fireEvent.click(screen.getByText("Resolve"));

    await waitFor(() =>
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        expect.stringContaining("/api/admin/notification-policies/resolve?"),
      ),
    );
    await waitFor(() => expect(screen.getByText("team")).toBeTruthy());
  });
});
