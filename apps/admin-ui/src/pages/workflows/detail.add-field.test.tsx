import "../../i18n.js";
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  cleanup,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const posted: { url: string; body: unknown }[] = [];

vi.mock("../../lib/api.js", () => ({
  API_URL: "/api",
  fetchWithAuth: (url: string, init?: RequestInit): Promise<unknown> => {
    if (init?.method === "POST") {
      posted.push({ url, body: JSON.parse(init.body as string) as unknown });
      return Promise.resolve({ data: {} });
    }
    if (url === "/api/workflows/slugs")
      return Promise.resolve({ data: [{ id: "wf-1", name: "Onboarding" }] });
    if (url === "/api/workflows/wf-1")
      return Promise.resolve({
        data: {
          id: "wf-1",
          name: "Onboarding",
          entityTypeId: "et-1",
          initialState: "open",
          isActive: true,
          createdBy: "u-1",
          assignedTo: [],
          states: [],
          transitions: [],
        },
      });
    return Promise.resolve({ data: [] });
  },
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
vi.mock("../../entity-type-context.js", () => ({
  useEntityTypes: () => ({ entityTypes: [], refetch: vi.fn() }),
}));

const { WorkflowDetail } = await import("./detail.js");

afterEach(() => {
  cleanup();
});

describe("WorkflowDetail — adding a choice-list field", () => {
  it("sends the options with the field", async () => {
    render(
      <MemoryRouter initialEntries={["/workflows/onboarding"]}>
        <Routes>
          <Route path="/workflows/:workflowSlug" element={<WorkflowDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(
      await screen.findByText("Details to Collect", {
        selector: "button, button *",
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /add detail/i }));

    // In the add form the label comes first, then the key.
    const [label, name] = screen.getAllByRole<HTMLInputElement>("textbox");
    if (!label || !name) throw new Error("the add form did not open");
    fireEvent.change(label, { target: { value: "Priority" } });
    fireEvent.change(name, { target: { value: "priority" } });
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "enum" },
    });
    fireEvent.change(screen.getByPlaceholderText("Option 1"), {
      target: { value: "Very High" },
    });
    const form = label.closest("form");
    if (!form) throw new Error("no form around the label input");
    fireEvent.submit(form);

    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({
      url: "/api/entity-types/et-1/fields",
      body: {
        fieldType: "enum",
        config: { options: [{ label: "Very High", value: "very_high" }] },
      },
    });
  });
});
