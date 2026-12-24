import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";

const mockUsePermissions = vi.fn(
  (): { data: string[] | undefined; isLoading: boolean } => ({
    data: ["admin"],
    isLoading: false,
  }),
);
vi.mock("@refinedev/core", () => ({
  usePermissions: () => mockUsePermissions(),
}));

const mockFetchWithAuth = vi.fn(
  (_url: string): Promise<unknown> => Promise.resolve({ data: {} }),
);
vi.mock("../lib/api.js", () => ({
  API_URL: "/api",
  fetchWithAuth: (url: string) => mockFetchWithAuth(url),
}));

const { WorkflowRolesPanel } = await import("./workflow-roles-panel.js");

const report = {
  data: {
    verified: true,
    workflows: [
      {
        workflowId: "w-1",
        workflowName: "Vendor approval",
        roles: [
          { name: "it_security", holders: 0, status: "not_defined" },
          { name: "legal", holders: 2, status: "held" },
        ],
      },
      { workflowId: "w-2", workflowName: "No roles here", roles: [] },
    ],
  },
};

beforeEach(() => {
  mockUsePermissions.mockReturnValue({ data: ["admin"], isLoading: false });
  mockFetchWithAuth.mockResolvedValue(report);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("WorkflowRolesPanel", () => {
  it("shows each role a workflow names with who holds it and whether the project defines it", async () => {
    render(<WorkflowRolesPanel />);

    await screen.findByText("Vendor approval");
    expect(mockFetchWithAuth).toHaveBeenCalledWith("/api/admin/workflow-roles");
    expect(screen.getByText("it_security")).toBeTruthy();
    expect(screen.getByText("workflowRoles.statuses.not_defined")).toBeTruthy();
    expect(screen.getByText("legal")).toBeTruthy();
    expect(screen.getByText("workflowRoles.statuses.held")).toBeTruthy();
    expect(screen.queryByText("No roles here")).toBeNull();
  });

  it("renders nothing and never calls the endpoint for a caller who is not an admin", () => {
    mockUsePermissions.mockReturnValue({ data: ["agent"], isLoading: false });

    const { container } = render(<WorkflowRolesPanel />);

    expect(container.innerHTML).toBe("");
    expect(mockFetchWithAuth).not.toHaveBeenCalled();
  });

  it("says the roles were not checked when the identity provider could not be read", async () => {
    mockFetchWithAuth.mockResolvedValue({
      data: {
        verified: false,
        workflows: [
          {
            workflowId: "w-1",
            workflowName: "Vendor approval",
            roles: [{ name: "legal", holders: null, status: "unverified" }],
          },
        ],
      },
    });

    render(<WorkflowRolesPanel />);

    await screen.findByText("workflowRoles.unverified");
    expect(screen.getByText("workflowRoles.statuses.unverified")).toBeTruthy();
    expect(screen.getByText("—")).toBeTruthy();
  });

  it("says so when the roles in use could not be loaded", async () => {
    mockFetchWithAuth.mockRejectedValue(new Error("boom"));

    render(<WorkflowRolesPanel />);

    await waitFor(() =>
      expect(screen.getByText("workflowRoles.loadFailed")).toBeTruthy(),
    );
  });
});
