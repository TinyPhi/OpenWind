import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import "../../i18n.js";

// The board keeps one move dialog. What was typed for one card must not be offered, or sent, for the next.

type Init = { method?: string; body?: string } | undefined;
const mockFetch = vi.fn(
  (_url: string, _init?: Init): Promise<unknown> =>
    Promise.resolve({ data: [] }),
);
vi.mock("../../lib/api.js", () => ({
  API_URL: "/api",
  fetchWithAuth: (url: string, init?: Init) => mockFetch(url, init),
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

function record(id: string, fields: Record<string, unknown>): unknown {
  const now = new Date().toISOString();
  return { id, currentState: "open", fields, createdAt: now, updatedAt: now };
}

function mockBoard(): void {
  mockFetch.mockImplementation((url) => {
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
          states: [
            { id: "s-1", name: "open", label: "Open", color: null },
            { id: "s-2", name: "closed", label: "Closed", color: null },
          ],
          transitions: [
            {
              id: "tr-1",
              fromState: "open",
              toState: "closed",
              label: "Close",
              requiresComment: true,
              requiresFields: ["resolution"],
            },
          ],
        },
      });
    }
    if (url.includes("/entity-types/et-1/fields")) {
      return Promise.resolve({
        data: [
          {
            id: "f-1",
            name: "resolution",
            label: "Resolution",
            fieldType: "text",
            config: {},
          },
        ],
      });
    }
    if (url.includes("/entities?entityTypeId=et-1")) {
      return Promise.resolve({
        data: [record("card-1", {}), record("card-2", { resolution: "Known" })],
      });
    }
    return Promise.resolve({ data: [] });
  });
}

async function renderBoard(): Promise<HTMLElement> {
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
  return container;
}

/** Drops a card on the "Closed" column, as the browser would after a drag. */
function dropOnClosed(container: HTMLElement, recordId: string): void {
  const header = [...container.querySelectorAll(".kb-col-header")].find((h) =>
    h.textContent.includes("Closed"),
  );
  const column = header?.parentElement;
  if (!column) throw new Error("Closed column not found");
  fireEvent.drop(column, { dataTransfer: { getData: () => recordId } });
}

const commentBox = (): Promise<HTMLTextAreaElement> =>
  waitFor(() => {
    const el = document.querySelector<HTMLTextAreaElement>(
      ".tm-modal .tm-textarea",
    );
    if (!el) throw new Error("comment box not shown");
    return el;
  });
const resolutionBox = (): HTMLInputElement | null =>
  document.querySelector<HTMLInputElement>(".tm-modal input[type='text']");

describe("WorkflowRecords — the move dialog starts fresh for every card", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockBoard();
  });
  afterEach(() => cleanup());

  it("does not offer the previous card's comment and values for the next card", async () => {
    const container = await renderBoard();

    dropOnClosed(container, "card-1");
    fireEvent.change(await commentBox(), { target: { value: "About card 1" } });
    const box = resolutionBox();
    if (!box) throw new Error("resolution box not shown");
    fireEvent.change(box, { target: { value: "Card 1 only" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(document.querySelector(".tm-modal")).toBeNull());

    dropOnClosed(container, "card-2");
    expect((await commentBox()).value).toBe("");
    // The record's own value, not what was typed for card 1.
    expect(resolutionBox()?.value).toBe("Known");
  });

  it("shows the value that was saved when only the move itself was refused", async () => {
    const answer = mockFetch.getMockImplementation();
    mockFetch.mockImplementation((url, init) =>
      url.endsWith("/transitions")
        ? Promise.reject(new Error("Not allowed yet"))
        : (answer?.(url, init) ?? Promise.resolve({ data: [] })),
    );
    const container = await renderBoard();

    dropOnClosed(container, "card-2");
    fireEvent.change(await commentBox(), { target: { value: "Done" } });
    const box = resolutionBox();
    if (!box) throw new Error("resolution box not shown");
    fireEvent.change(box, { target: { value: "New" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() =>
      expect(screen.getByText(/Not allowed yet/)).toBeTruthy(),
    );
    const sent = mockFetch.mock.calls.find(
      ([, init]) => init?.method === "PATCH",
    );
    expect(sent?.[0]).toBe("/api/entities/card-2");
    expect(sent?.[1]?.body).toBe(
      JSON.stringify({ fields: { resolution: "New" } }),
    );

    dropOnClosed(container, "card-2");
    await commentBox();
    expect(resolutionBox()?.value).toBe("New");
  });
});
