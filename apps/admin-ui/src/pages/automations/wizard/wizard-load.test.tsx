import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import "../../../i18n.js";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const RULE_ID = "11111111-1111-4111-8111-111111111111";

const mockFetchWithAuth = vi.fn<(url: string) => Promise<unknown>>();
vi.mock("../../../lib/api.js", () => ({
  API_URL: "/api",
  fetchWithAuth: (url: string) => mockFetchWithAuth(url),
}));

const { AutomationWizard } = await import("./wizard.js");

function renderEdit(): void {
  render(
    <MemoryRouter initialEntries={[`/automations/${RULE_ID}/edit`]}>
      <Routes>
        <Route path="/automations" element={<p>Rule list</p>} />
        <Route path="/automations/:id/edit" element={<AutomationWizard />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("AutomationWizard — opening an existing rule", () => {
  beforeEach(() => {
    mockFetchWithAuth.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("shows the error and no form when the rule cannot be loaded", async () => {
    mockFetchWithAuth.mockImplementation((url) =>
      url === `/api/automation-rules/${RULE_ID}`
        ? Promise.reject(new Error("Not found"))
        : Promise.resolve({ data: [] }),
    );
    renderEdit();

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Failed to load rule",
    );
    expect(screen.queryByText(/Next/)).toBeNull();
    fireEvent.click(screen.getByText(/Back/));
    expect(await screen.findByText("Rule list")).toBeTruthy();
  });

  it("opens the wizard with the rule when it loads", async () => {
    mockFetchWithAuth.mockImplementation((url) =>
      Promise.resolve({
        data:
          url === `/api/automation-rules/${RULE_ID}`
            ? {
                name: "Escalate",
                triggerType: "entity.created",
                triggerConfig: {},
                actions: [],
              }
            : [],
      }),
    );
    renderEdit();

    expect(await screen.findByText("Edit Automation Rule")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
