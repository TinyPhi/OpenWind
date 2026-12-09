import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const mockFetchWithAuth = vi.fn<(url: string) => Promise<unknown>>();
vi.mock("../lib/api.js", () => ({
  API_URL: "/api",
  fetchWithAuth: (url: string) => mockFetchWithAuth(url),
}));

const { EntityRefValue } = await import("./entity-ref-value.js");
const { emitSessionEnd } = await import("../lib/session-events.js");

// Each case uses its own id: the component caches one lookup per id for the page session.
describe("EntityRefValue", () => {
  afterEach(() => {
    cleanup();
    mockFetchWithAuth.mockReset();
  });

  it("shows the referenced record's title instead of its id, keeping the id as a tooltip", async () => {
    mockFetchWithAuth.mockResolvedValue({
      data: { fields: { title: "City Trauma Centre" } },
    });
    render(<EntityRefValue id="ref-title-1" />);
    const el = await screen.findByText("City Trauma Centre");
    expect(el.getAttribute("title")).toBe("ref-title-1");
    expect(mockFetchWithAuth).toHaveBeenCalledWith("/api/entities/ref-title-1");
  });

  it("falls back to the id when the lookup fails or the record has no title", async () => {
    mockFetchWithAuth.mockRejectedValue(new Error("404"));
    render(<EntityRefValue id="ref-missing-2" />);
    expect(await screen.findByText("ref-missing-2")).toBeTruthy();
    cleanup();

    mockFetchWithAuth.mockResolvedValue({ data: { fields: {} } });
    render(<EntityRefValue id="ref-untitled-3" />);
    expect(await screen.findByText("ref-untitled-3")).toBeTruthy();
  });

  it("looks a record up once however many times it is shown", async () => {
    mockFetchWithAuth.mockResolvedValue({
      data: { fields: { title: "Dr. R. Tandon" } },
    });
    render(
      <>
        <EntityRefValue id="ref-shared-4" />
        <EntityRefValue id="ref-shared-4" />
      </>,
    );
    await waitFor(() =>
      expect(screen.getAllByText("Dr. R. Tandon")).toHaveLength(2),
    );
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(1);
  });

  it("forgets every title when the session ends, so the next person signed in is not served the last one's (#1311)", async () => {
    mockFetchWithAuth.mockResolvedValue({
      data: { fields: { title: "Confidential Case 17" } },
    });
    render(<EntityRefValue id="ref-session-5" />);
    await screen.findByText("Confidential Case 17");
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(1);
    cleanup();

    // Same id after sign-out: the next identity may not be allowed to see it at all.
    emitSessionEnd();
    mockFetchWithAuth.mockRejectedValue(new Error("403"));
    render(<EntityRefValue id="ref-session-5" />);
    expect(await screen.findByText("ref-session-5")).toBeTruthy();
    expect(screen.queryByText("Confidential Case 17")).toBeNull();
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(2);
  });
});
