import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFetchWithAuth = vi.fn();
vi.mock("./api.js", () => ({
  API_URL: "/api",
  fetchWithAuth: (url: string): unknown => mockFetchWithAuth(url),
}));

const { fetchAllPages } = await import("./fetch-all-pages.js");

describe("fetchAllPages", () => {
  beforeEach(() => {
    mockFetchWithAuth.mockReset();
  });

  it("follows the cursor until the last page", async () => {
    mockFetchWithAuth
      .mockResolvedValueOnce({
        data: [{ id: "a" }, { id: "b" }],
        meta: { hasMore: true, nextCursor: "b" },
      })
      .mockResolvedValueOnce({
        data: [{ id: "c" }],
        meta: { hasMore: false, nextCursor: null },
      });

    await expect(fetchAllPages("/admin/teams")).resolves.toEqual([
      { id: "a" },
      { id: "b" },
      { id: "c" },
    ]);
    expect(mockFetchWithAuth.mock.calls).toEqual([
      ["/api/admin/teams?limit=100"],
      ["/api/admin/teams?limit=100&cursor=b"],
    ]);
  });

  it("lists a row once when a page repeats it", async () => {
    mockFetchWithAuth
      .mockResolvedValueOnce({
        data: [{ id: "a" }, { id: "b" }],
        meta: { nextCursor: "b" },
      })
      .mockResolvedValueOnce({
        data: [{ id: "a" }, { id: "c" }],
        meta: { nextCursor: null },
      });

    await expect(fetchAllPages("/admin/teams")).resolves.toEqual([
      { id: "a" },
      { id: "b" },
      { id: "c" },
    ]);
  });

  it("rejects when a later page fails, rather than returning a partial list", async () => {
    mockFetchWithAuth
      .mockResolvedValueOnce({ data: [{ id: "a" }], meta: { nextCursor: "a" } })
      .mockRejectedValueOnce(new Error("Request failed (500)"));

    await expect(fetchAllPages("/admin/teams")).rejects.toThrow(
      "Request failed (500)",
    );
  });

  it("stops when the server returns the same page again", async () => {
    mockFetchWithAuth.mockResolvedValue({
      data: [{ id: "a" }, { id: "b" }],
      meta: { nextCursor: "b" },
    });

    await expect(fetchAllPages("/admin/teams")).rejects.toThrow(
      "makes no progress",
    );
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(2);
  });
});
