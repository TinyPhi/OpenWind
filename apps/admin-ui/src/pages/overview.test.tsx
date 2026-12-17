import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import i18next from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import en from "../locales/en/common.json";

// A plain function, not vi.fn: vitest tracks the promises a mock returns, and a rejected one it
// tracks is reported as an unhandled rejection even though the page handles it.
const calls: string[] = [];
let impl: (url: string) => Promise<unknown> = () => Promise.resolve(undefined);
vi.mock("../lib/api.js", () => ({
  API_URL: "/api",
  fetchWithAuth: (url: string) => {
    calls.push(url);
    return impl(url);
  },
}));
const resolveWith = (value: unknown): void => {
  impl = () => Promise.resolve(value);
};
const rejectWith = (err: unknown): void => {
  impl = () => Promise.reject(err);
};

const { Overview, changeVersus } = await import("./overview.js");

const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({
  lng: "en",
  resources: { en: { translation: en } },
  interpolation: { escapeValue: false },
});

function overview(extra: Record<string, unknown> = {}): { data: unknown } {
  return {
    data: {
      days: 30,
      workflowId: null,
      workflows: [{ id: "w1", name: "Helpdesk" }],
      kpis: {
        open: 7,
        overdue: 2,
        created: { current: 12, previous: 10 },
        resolved: { current: 9, previous: 0 },
        avgResolutionHours: 36,
      },
      series: [
        { day: "2026-12-08", created: 2, resolved: 1 },
        { day: "2026-12-09", created: 1, resolved: 0 },
      ],
      byState: [
        { label: "Open", color: "#3b82f6", isTerminal: false, count: 5 },
        { label: "Resolved", color: "#10b981", isTerminal: true, count: 9 },
      ],
      bySeverity: [{ severity: "high", count: 3 }],
      aging: [
        { bucket: "under_1d", count: 4 },
        { bucket: "1_to_3d", count: 0 },
        { bucket: "3_to_7d", count: 2 },
        { bucket: "7_to_14d", count: 0 },
        { bucket: "over_14d", count: 1 },
      ],
      workload: [{ userId: "u1", name: "Asha", count: 4 }],
      ...extra,
    },
  };
}

function show(): void {
  render(
    <I18nextProvider i18n={i18n}>
      <Overview />
    </I18nextProvider>,
  );
}

beforeEach(() => {
  calls.length = 0;
  resolveWith(undefined);
});
afterEach(cleanup);

const tile = (label: string): HTMLElement =>
  screen.getByText(label, { selector: ".overview-tile-label" })
    .parentElement as HTMLElement;

describe("changeVersus", () => {
  it("is a whole-number percentage, and null when there is nothing before", () => {
    expect(changeVersus(12, 10)).toBe(20);
    expect(changeVersus(5, 10)).toBe(-50);
    expect(changeVersus(3, 0)).toBeNull();
    expect(changeVersus(0, 0)).toBeNull();
  });
});

describe("Overview", () => {
  it("loads once for 30 days and shows the tiles with the change against the previous period", async () => {
    resolveWith(overview());
    show();
    await screen.findByText("Average time to resolve");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toBe("/api/dashboard/overview?days=30");
    expect(within(tile("Open")).getByText("7")).toBeTruthy();
    expect(within(tile("Overdue")).getByText("2")).toBeTruthy();
    expect(within(tile("Created")).getByText("12")).toBeTruthy();
    expect(
      within(tile("Created")).getByText("+20% vs previous 30 days"),
    ).toBeTruthy();
    expect(
      within(tile("Resolved")).getByText("Nothing to compare yet"),
    ).toBeTruthy();
    expect(
      within(tile("Average time to resolve")).getByText("36 h"),
    ).toBeTruthy();
  });

  it("shows a long average in days and a missing one as a dash", async () => {
    resolveWith(
      overview({
        kpis: {
          open: 1,
          overdue: 0,
          created: { current: 0, previous: 0 },
          resolved: { current: 0, previous: 0 },
          avgResolutionHours: 60,
        },
      }),
    );
    show();
    expect(await screen.findByText("2.5 d")).toBeTruthy();
    cleanup();
    resolveWith(
      overview({
        kpis: {
          open: 1,
          overdue: 0,
          created: { current: 0, previous: 0 },
          resolved: { current: 0, previous: 0 },
          avgResolutionHours: null,
        },
      }),
    );
    show();
    expect(
      await screen.findAllByText("No activity in either period"),
    ).toHaveLength(2);
    expect(within(tile("Average time to resolve")).getByText("—")).toBeTruthy();
  });

  it("describes each chart in words for a screen reader", async () => {
    resolveWith(overview());
    show();
    await screen.findByText("Average time to resolve");
    const labels = screen
      .getAllByRole("img")
      .map((el) => el.getAttribute("aria-label"));
    expect(labels).toContain(
      "Created and resolved per day. 12 created and 9 resolved in the last 30 days",
    );
    expect(labels).toContain("Records by state. Open 5, Resolved 9");
    expect(labels).toContain("Open by severity. High 3");
    expect(labels).toContain("Open work by person. Asha 4");
  });

  it("asks again when the period changes", async () => {
    resolveWith(overview());
    show();
    await screen.findByText("Average time to resolve");
    fireEvent.change(screen.getByLabelText("Period"), {
      target: { value: "7" },
    });
    await waitFor(() =>
      expect(calls.at(-1)).toBe("/api/dashboard/overview?days=7"),
    );
  });

  it("offers a workflow filter only when there is more than one", async () => {
    resolveWith(overview());
    show();
    await screen.findByText("Average time to resolve");
    expect(screen.queryByLabelText("Workflow")).toBeNull();
    cleanup();
    resolveWith(
      overview({
        workflows: [
          { id: "w1", name: "Helpdesk" },
          { id: "w2", name: "Housekeeping" },
        ],
      }),
    );
    show();
    const select = await screen.findByLabelText("Workflow");
    fireEvent.change(select, { target: { value: "w2" } });
    await waitFor(() =>
      expect(calls.at(-1)).toBe(
        "/api/dashboard/overview?days=30&workflowId=w2",
      ),
    );
  });

  it("says so when there are no records", async () => {
    resolveWith(overview({ byState: [] }));
    show();
    expect(await screen.findByText(/No records to show yet/)).toBeTruthy();
  });

  it("tells a customer the overview is not for them", async () => {
    rejectWith(Object.assign(new Error("Forbidden"), { status: 403 }));
    show();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("The overview is for admins and agents.");
  });

  it("shows a failure with a retry that asks again", async () => {
    rejectWith(new Error("boom"));
    show();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("The overview could not be loaded.");
    resolveWith(overview());
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    await screen.findByText("Average time to resolve");
    expect(calls).toHaveLength(2);
  });
});
