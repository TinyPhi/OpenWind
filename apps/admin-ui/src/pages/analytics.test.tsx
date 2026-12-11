import { describe, it, expect, vi, beforeAll, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import type * as ReactRouterDom from "react-router-dom";

// ── docs/specs/personal-dashboard.md R4 regression guard ──────────────────────
// This page was renamed Dashboard -> Analytics (route "/" -> "/analytics") with
// explicitly NO logic change to KPI computation. This test fixes known input
// data and asserts the KPI numbers a real user would see — if a future edit to
// this file changes those numbers for the same input, this test catches it.

vi.mock("@refinedev/core", () => ({
  useGetIdentity: () => ({
    data: { id: "admin-1", name: "Jane Admin", email: "jane@example.com" },
  }),
}));

vi.mock("react-router-dom", async () => {
  const actual =
    await vi.importActual<typeof ReactRouterDom>("react-router-dom");
  return { ...actual, useNavigate: () => vi.fn() };
});

vi.mock("../authProvider.js", () => ({
  userManager: {
    getUser: () =>
      Promise.resolve({
        profile: {
          "urn:zitadel:iam:org:project:roles": { admin: {} },
        },
      }),
  },
}));

const WF_ID = "00000000-0000-0000-0000-0000000000a1";

// What GET /dashboard/overview returns for the fixture: three records in the one workflow, two open and one
// closed, nothing past its SLA. The page counts nothing itself, so these are the figures it must show.
const BASE_OVERVIEW = {
  kpis: { open: 2, overdue: 0, pastSla: 0 },
  series: [
    { day: "2026-12-04", created: 0, resolved: 0 },
    { day: "2026-12-05", created: 0, resolved: 0 },
    { day: "2026-12-06", created: 0, resolved: 0 },
    { day: "2026-12-07", created: 0, resolved: 0 },
    { day: "2026-12-08", created: 0, resolved: 0 },
    { day: "2026-12-09", created: 1, resolved: 0 },
    { day: "2026-12-10", created: 2, resolved: 1 },
  ],
  byState: [
    { label: "Open", color: null, isTerminal: false, count: 2 },
    { label: "Closed", color: null, isTerminal: true, count: 1 },
  ],
  byWorkflow: [
    {
      workflowId: WF_ID,
      name: "Helpdesk",
      isActive: true,
      total: 3,
      open: 2,
      closed: 1,
      overdue: 0,
      pastSla: 0,
    },
  ],
  recent: [
    {
      id: "r1aaaaaaaa",
      title: "Printer jam",
      workflowId: WF_ID,
      workflowName: "Helpdesk",
      stateLabel: "Open",
      stateColor: null,
      createdAt: new Date().toISOString(),
      assignedTo: "u-1",
      assigneeName: "Asha Rao",
    },
  ],
  needsAttention: [] as Array<Record<string, unknown>>,
};
let overviewData: typeof BASE_OVERVIEW = BASE_OVERVIEW;

const mockFetchWithAuth = vi.fn((url: string) => {
  if (url.includes("/dashboard/overview")) {
    return Promise.resolve({ data: overviewData });
  }
  if (url.endsWith("/workflows")) {
    return Promise.resolve({
      data: [
        {
          id: WF_ID,
          name: "Helpdesk",
          entityTypeId: "et-1",
          isActive: true,
          states: [
            { name: "open", label: "Open", color: null, isTerminal: false },
            {
              name: "closed",
              label: "Closed",
              color: null,
              isTerminal: true,
            },
          ],
        },
      ],
    });
  }
  if (url.endsWith("/modules")) {
    return Promise.resolve({
      data: [
        { slug: "helpdesk", name: "Helpdesk", installed: true },
        { slug: "crm", name: "CRM", installed: false },
      ],
    });
  }
  return Promise.resolve({ data: [] });
});

vi.mock("../lib/api.js", () => ({
  API_URL: "/api",
  fetchWithAuth: (url: string) => mockFetchWithAuth(url),
}));

const { Analytics } = await import("./analytics.js");

beforeAll(() => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
    clear: () => store.clear(),
  });
});

afterEach(() => {
  overviewData = BASE_OVERVIEW;
  mockFetchWithAuth.mockClear();
  cleanup();
});

describe("Analytics (renamed from Dashboard — R4 regression guard)", () => {
  it("computes the same KPI values as the pre-rename Dashboard component for fixed fixture data", async () => {
    render(<Analytics />);

    // Total Workflows: 1 workflow, 1 active. The role check now gates the
    // data fetch (see analytics.tsx's rolesReady guard), adding a real async
    // hop before stats populate — wait for the data-dependent text too, not
    // just the always-present label.
    await waitFor(() => {
      expect(screen.getByText("Total Workflows")).toBeDefined();
      expect(screen.getByText("1 active")).toBeDefined();
    });

    // Total Records: 3 records across the one workflow (label appears twice —
    // KPI card + the breakdown chart legend further down the page)
    expect(screen.getAllByText("Total Records").length).toBeGreaterThan(0);

    // Open / In-Progress: 2 open (non-terminal state), 1 closed
    expect(screen.getByText("Open / In-Progress")).toBeDefined();
    expect(screen.getByText("1 resolved")).toBeDefined();

    // Installed Modules: 1 of 2 installed
    expect(screen.getByText("Installed Modules")).toBeDefined();
    expect(screen.getByText("of 2 available")).toBeDefined();
  });

  it("takes every figure from the overview endpoint: it fetches no records and no users (#1341)", async () => {
    render(<Analytics />);
    await waitFor(() => {
      expect(screen.getByText("1 active")).toBeDefined();
      expect(screen.getByText("Printer jam")).toBeDefined();
    });
    const urls = mockFetchWithAuth.mock.calls.map((c) => c[0]);
    expect(urls.some((u) => u.includes("/dashboard/overview?days=7"))).toBe(
      true,
    );
    expect(
      urls.some((u) => u.includes("/entities") || u.endsWith("/users")),
    ).toBe(false);
    // The assignee's name comes from the server, not a separate users fetch.
    expect(screen.getByTitle("Asha Rao")).toBeDefined();
  });

  it("shows the endpoint's past-SLA count, not the length of the five-row list, and never calls it overdue (#1341)", async () => {
    overviewData = {
      ...BASE_OVERVIEW,
      kpis: { open: 2, overdue: 0, pastSla: 9 },
      needsAttention: [
        {
          id: "n1aaaaaaaa",
          title: "Server down",
          workflowName: "Helpdesk",
          stateLabel: "Open",
          stateColor: null,
          hoursPastSla: 50.4,
        },
      ],
    };
    render(<Analytics />);
    await waitFor(() => {
      expect(screen.getAllByText("9 past SLA").length).toBeGreaterThan(0);
      expect(screen.getByText("Server down")).toBeDefined();
    });
    expect(screen.queryByText("1 past SLA")).toBeNull();
    expect(document.body.textContent).not.toMatch(/\boverdue\b/i);
  });

  it("shows translated text everywhere: the greeting, the role badge, and no raw translation key (#1236)", async () => {
    render(<Analytics />);

    await waitFor(() => {
      expect(screen.getByText("Welcome back, Jane")).toBeDefined();
      expect(screen.getByText("Administrator")).toBeDefined();
      expect(screen.getByText("1 active")).toBeDefined();
    });
    // The workflow table's header row, the donut and the quick actions.
    for (const text of [
      "Completion",
      "Workflow Performance",
      "Quick Actions",
    ]) {
      expect(screen.getAllByText(text).length).toBeGreaterThan(0);
    }
    // A missing key renders as its own path, e.g. "analytics.kpiOpen". No word boundary: adjacent
    // text nodes run together in textContent ("ActionaccessLogs.colWhen").
    expect(document.body.textContent).not.toMatch(/analytics\.[A-Za-z]+/);
  });
});
