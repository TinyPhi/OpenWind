import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import "../i18n.js";

// A `date` field holds a plain day (YYYY-MM-DD). The ticket page and the board card must show that day
// in every timezone, without a time.

const DAY = "2026-10-05";
const localDay = (): string => new Date(2026, 9, 5).toLocaleDateString();

const FIELDS = [
  {
    id: "f-1",
    name: "start_on",
    label: "Start on",
    fieldType: "date",
    isRequired: false,
    isSystem: false,
    config: {},
  },
];
const TICKET = {
  id: "rec-1",
  entityTypeId: "et-1",
  workflowId: null,
  currentState: null,
  fields: { start_on: DAY },
  createdAt: "2026-09-01T12:00:00.000Z",
  updatedAt: "2026-09-01T12:00:00.000Z",
  assignedTo: null,
  dueDate: null,
  createdBy: "admin-1",
};

vi.mock("../lib/api.js", () => ({
  API_URL: "/api",
  fetchWithAuth: (url: string): Promise<unknown> => {
    if (url === "/api/entities/rec-1") return Promise.resolve({ data: TICKET });
    if (url.includes("/entity-types/et-1/fields")) {
      return Promise.resolve({ data: FIELDS });
    }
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
    if (url.includes("/entities?entityTypeId=et-1")) {
      return Promise.resolve({ data: [TICKET] });
    }
    return Promise.resolve({ data: [] });
  },
}));

vi.mock("../authProvider.js", () => ({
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

vi.mock("../lib/notifications-client.js", () => ({
  subscribeToTicketRoom: () => () => undefined,
}));

const { CustomerRecordDetail } = await import("./customer/record-detail.js");
const { WorkflowRecords } = await import("./records/workflow-records.js");

function renderAt(path: string): HTMLElement {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="/records/:typeSlug/:id"
          element={<CustomerRecordDetail />}
        />
        <Route
          path="/workflows/:workflowSlug/records"
          element={<WorkflowRecords />}
        />
      </Routes>
    </MemoryRouter>,
  ).container;
}

describe.each(["America/New_York", "Asia/Kolkata"])(
  "date fields for a viewer in %s",
  (tz) => {
    beforeEach(() => {
      vi.stubEnv("TZ", tz);
    });
    afterEach(() => {
      cleanup();
      vi.unstubAllEnvs();
    });

    it("shows the plain day on the ticket page", async () => {
      const container = renderAt("/records/ticket/rec-1");
      await waitFor(() => {
        const shown = [...container.querySelectorAll("span")].map(
          (s) => s.textContent,
        );
        expect(shown).toContain(localDay());
      });
    });

    it("shows the plain day on the board card", async () => {
      const container = renderAt("/workflows/leave/records");
      await waitFor(() =>
        expect(container.querySelector(".kb-card")?.textContent).toContain(
          localDay(),
        ),
      );
    });
  },
);
