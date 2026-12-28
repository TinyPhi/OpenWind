import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import "../../i18n.js";

// The board's date filter picks a day as the viewer sees it, so it must be compared as a local day.

vi.mock("../../lib/api.js", () => ({
  API_URL: "/api",
  fetchWithAuth: (url: string): Promise<unknown> => {
    if (url.endsWith("/workflows/slugs")) {
      return Promise.resolve({ data: [{ id: "wf-1", name: "Leave" }] });
    }
    if (url.endsWith("/workflows/wf-1")) {
      return Promise.resolve({
        data: {
          id: "wf-1",
          name: "Leave",
          entityTypeId: "et-1",
          createdBy: "admin-1",
          assignedTo: [],
          states: [],
          transitions: [],
        },
      });
    }
    if (url.includes("/entity-types/et-1/fields")) {
      return Promise.resolve({
        data: [
          {
            id: "f-1",
            name: "title",
            label: "Title",
            fieldType: "text",
            config: {},
          },
        ],
      });
    }
    if (url.includes("/entities?entityTypeId=et-1")) {
      // Local noon, so each record is on its own day for the viewer.
      return Promise.resolve({
        data: [4, 5].map((day) => ({
          id: `rec-${String(day)}`,
          currentState: null,
          fields: { title: `Created on the ${String(day)}th` },
          createdAt: new Date(2026, 9, day, 12).toISOString(),
          updatedAt: new Date(2026, 9, day, 12).toISOString(),
        })),
      });
    }
    return Promise.resolve({ data: [] });
  },
}));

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

const { WorkflowRecords } = await import("./workflow-records.js");

function find<T extends Element>(container: HTMLElement, selector: string): T {
  const el = container.querySelector<T>(selector);
  if (!el) throw new Error(`${selector} not found`);
  return el;
}

describe("WorkflowRecords — date filter", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
  });

  it.each(["America/New_York", "Asia/Kolkata"])(
    "shows the records of the chosen day for a viewer in %s",
    async (tz) => {
      vi.stubEnv("TZ", tz);
      const { container } = render(
        <MemoryRouter initialEntries={["/workflows/leave/records"]}>
          <Routes>
            <Route
              path="/workflows/:workflowSlug/records"
              element={<WorkflowRecords />}
            />
          </Routes>
        </MemoryRouter>,
      );
      await waitFor(() =>
        expect(container.querySelectorAll(".kb-card")).toHaveLength(2),
      );

      fireEvent.click(find(container, 'button[title="Filters"]'));
      if (!screen.queryByRole("option", { name: "Created at" })) {
        fireEvent.click(screen.getByRole("button", { name: /date/i }));
      }
      const field = screen
        .getByRole("option", { name: "Created at" })
        .closest("select");
      if (!field) throw new Error("date field select not found");
      fireEvent.change(field, { target: { value: "createdAt" } });
      fireEvent.change(find(container, ".kb-filter-date-input"), {
        target: { value: "2026-10-05" },
      });

      await waitFor(() => {
        const cards = [...container.querySelectorAll(".kb-card")];
        expect(cards.map((c) => c.textContent)).toEqual([
          expect.stringContaining("Created on the 5th"),
        ]);
      });
    },
  );
});
