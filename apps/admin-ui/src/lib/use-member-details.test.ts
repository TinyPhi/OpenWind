import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api.js", () => ({ API_URL: "", fetchWithAuth: vi.fn() }));

const api = await import("./api.js");
const fetchWithAuth = vi.mocked(api.fetchWithAuth);
const { useMemberDetailsVisible } = await import("./use-member-details.js");

beforeEach(() => {
  fetchWithAuth.mockReset();
});

describe("useMemberDetailsVisible", () => {
  it("is false only when the setting says so", async () => {
    fetchWithAuth.mockResolvedValue({ data: { memberDetailsVisible: false } });
    const { result } = renderHook(() => useMemberDetailsVisible());
    await waitFor(() => expect(result.current).toBe(false));
  });

  it("stays true when the settings cannot be read", async () => {
    fetchWithAuth.mockImplementation(() => Promise.reject(new Error("down")));
    const { result } = renderHook(() => useMemberDetailsVisible());
    await waitFor(() => expect(fetchWithAuth).toHaveBeenCalled());
    expect(result.current).toBe(true);
  });

  it("skips the fetch when enabled is false", () => {
    const { result } = renderHook(() =>
      useMemberDetailsVisible({ enabled: false }),
    );
    expect(fetchWithAuth).not.toHaveBeenCalled();
    expect(result.current).toBe(true);
  });
});
