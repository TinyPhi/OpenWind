import { describe, it, expect, vi, afterEach } from "vitest";
import {
  render,
  screen,
  waitFor,
  cleanup,
  fireEvent,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const mockUsePermissions = vi.fn(
  (): { data: string[] | undefined; isLoading: boolean } => ({
    data: ["admin"],
    isLoading: false,
  }),
);
vi.mock("@refinedev/core", () => ({
  usePermissions: () => mockUsePermissions(),
}));

const mockNavigate = vi.fn();
vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual("react-router-dom");
  return { ...actual, useNavigate: () => mockNavigate };
});

const mockFetchWithAuth = vi.fn(
  (_url: string): Promise<unknown> => Promise.resolve({ data: [] }),
);
vi.mock("../lib/api.js", () => ({
  API_URL: "/api",
  fetchWithAuth: (url: string) => mockFetchWithAuth(url),
}));

const { ApiKeyExpiryBanner } = await import("./api-key-expiry-banner.js");

const DAY = 24 * 60 * 60 * 1000;

function key(
  name: string,
  daysLeft: number | null,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: name,
    name,
    scopes: [],
    scopesFormat: "action",
    applicationName: null,
    applicationDescription: null,
    applicationContactEmail: null,
    rotatedFrom: null,
    createdAt: "2026-01-01T00:00:00Z",
    createdBy: "u-1",
    expiresAt:
      daysLeft === null
        ? null
        : new Date(Date.now() + daysLeft * DAY).toISOString(),
    revokedAt: null,
    ...extra,
  };
}

function renderBanner(): ReturnType<typeof render> {
  return render(
    <MemoryRouter>
      <ApiKeyExpiryBanner />
    </MemoryRouter>,
  );
}

describe("ApiKeyExpiryBanner (#1254)", () => {
  afterEach(() => {
    cleanup();
    mockFetchWithAuth.mockReset();
    mockFetchWithAuth.mockResolvedValue({ data: [] });
    mockNavigate.mockReset();
    mockUsePermissions.mockReset();
    mockUsePermissions.mockReturnValue({ data: ["admin"], isLoading: false });
  });

  it("names the keys that expire within 14 days and links to the API Keys page", async () => {
    mockFetchWithAuth.mockResolvedValue({
      data: [key("billing-sync", 3), key("far-away", 90), key("never", null)],
    });
    renderBanner();
    const banner = await screen.findByRole("status");
    expect(banner.textContent).toContain(
      "1 API key expires within 14 days: billing-sync",
    );
    expect(banner.textContent).not.toContain("far-away");
    fireEvent.click(screen.getByRole("button", { name: "Review API keys" }));
    expect(mockNavigate).toHaveBeenCalledWith("/api-keys");
  });

  it("asks the server for the keys that expire within 14 days instead of a page of all keys (#1311)", async () => {
    mockFetchWithAuth.mockResolvedValue({ data: [key("billing-sync", 3)] });
    renderBanner();
    await screen.findByRole("status");
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(1);
    expect(mockFetchWithAuth.mock.calls[0]?.[0]).toMatch(
      /\/api-keys\?expiringWithinDays=14$/,
    );
  });

  it("uses the shared warning style, not colours of its own", async () => {
    mockFetchWithAuth.mockResolvedValue({ data: [key("billing-sync", 3)] });
    renderBanner();
    const banner = await screen.findByRole("status");
    expect(banner.className).toContain("alert-warning");
    expect(banner.getAttribute("style") ?? "").not.toMatch(/hsla?\(/);
  });

  it("shows the first three names, soonest first, and counts the rest", async () => {
    mockFetchWithAuth.mockResolvedValue({
      data: [key("e", 12), key("b", 2), key("d", 9), key("a", 1), key("c", 5)],
    });
    renderBanner();
    const banner = await screen.findByRole("status");
    expect(banner.textContent).toContain(
      "5 API keys expire within 14 days: a, b, c and 2 more",
    );
  });

  it("shows nothing when no active key is close to expiry", async () => {
    mockFetchWithAuth.mockResolvedValue({
      data: [
        key("revoked", 3, { revokedAt: "2026-06-01T00:00:00Z" }),
        key("expired", -2),
        key("far", 60),
      ],
    });
    renderBanner();
    await waitFor(() => expect(mockFetchWithAuth).toHaveBeenCalled());
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("never fetches the key list for a non-admin", async () => {
    mockUsePermissions.mockReturnValue({ data: ["agent"], isLoading: false });
    renderBanner();
    await Promise.resolve();
    expect(mockFetchWithAuth).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("does not fetch while the roles are still loading", async () => {
    mockUsePermissions.mockReturnValue({ data: undefined, isLoading: true });
    renderBanner();
    await Promise.resolve();
    expect(mockFetchWithAuth).not.toHaveBeenCalled();
  });

  it("shows nothing when the key list fails to load", async () => {
    mockFetchWithAuth.mockRejectedValue(new Error("boom"));
    renderBanner();
    await waitFor(() => expect(mockFetchWithAuth).toHaveBeenCalled());
    await Promise.resolve();
    expect(screen.queryByRole("status")).toBeNull();
  });
});
