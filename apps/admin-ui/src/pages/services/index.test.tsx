import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { i18n } from "../../i18n.js";
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
} from "@testing-library/react";

const mockFetchWithAuth = vi.fn(
  (..._args: unknown[]): Promise<unknown> => Promise.resolve(null),
);
vi.mock("../../lib/api.js", () => ({
  API_URL: "/api",
  fetchWithAuth: (...args: unknown[]) => mockFetchWithAuth(...args),
}));

const mockShowAlert = vi.fn((_message: string): void => undefined);
vi.mock("../../components/global-alert-dialog.js", () => ({
  showAlert: (message: string) => mockShowAlert(message),
}));

const { ServicesPage } = await import("./index.js");

const TEAM_A = {
  id: "team-1",
  name: "Platform On-Call",
  description: null,
  createdAt: "2026-01-01T00:00:00Z",
};

const SERVICE_A = {
  id: "svc-1",
  name: "Payments API",
  description: "Handles payments",
  teamId: "team-1",
  createdAt: "2026-01-01T00:00:00Z",
};

function renderPage(): ReturnType<typeof render> {
  return render(<ServicesPage />);
}

describe("ServicesPage", () => {
  beforeEach(() => {
    mockFetchWithAuth.mockReset();
    mockShowAlert.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders the service list with its resolved team name", async () => {
    mockFetchWithAuth.mockResolvedValueOnce({ data: [SERVICE_A] });
    mockFetchWithAuth.mockResolvedValueOnce({ data: [TEAM_A] });
    renderPage();

    await waitFor(() => expect(screen.getByText("Payments API")).toBeTruthy());
    expect(screen.getByText("Platform On-Call")).toBeTruthy();
  });

  it("lists services, and offers teams, after the first page too", async () => {
    mockFetchWithAuth.mockImplementation((...args: unknown[]) => {
      const url = String(args[0]);
      if (url.includes("cursor=svc-1"))
        return Promise.resolve({
          data: [{ ...SERVICE_A, id: "svc-2", name: "Newest", teamId: "t2" }],
        });
      if (url.includes("cursor=team-1"))
        return Promise.resolve({
          data: [{ ...TEAM_A, id: "t2", name: "Late Team" }],
        });
      return Promise.resolve(
        url.includes("/admin/services")
          ? { data: [SERVICE_A], meta: { nextCursor: "svc-1" } }
          : { data: [TEAM_A], meta: { nextCursor: "team-1" } },
      );
    });
    renderPage();

    expect(await screen.findByText("Newest")).toBeTruthy();
    expect(screen.getByText("Late Team")).toBeTruthy();
  });

  it("shows an empty state when there are no services", async () => {
    mockFetchWithAuth.mockResolvedValueOnce({ data: [] });
    mockFetchWithAuth.mockResolvedValueOnce({ data: [] });
    renderPage();

    await waitFor(() =>
      expect(screen.getByText("No services yet")).toBeTruthy(),
    );
  });

  it("sends null for a description and team that were cleared on an edit", async () => {
    mockFetchWithAuth.mockResolvedValueOnce({ data: [SERVICE_A] });
    mockFetchWithAuth.mockResolvedValueOnce({ data: [TEAM_A] });
    renderPage();
    fireEvent.click(await screen.findByLabelText("Edit Service"));
    fireEvent.change(screen.getByPlaceholderText("What this service does"), {
      target: { value: "" },
    });
    fireEvent.change(screen.getByDisplayValue("Platform On-Call"), {
      target: { value: "" },
    });
    mockFetchWithAuth.mockResolvedValue({ data: [] });
    fireEvent.click(screen.getByText("Save changes"));

    await waitFor(() =>
      expect(
        mockFetchWithAuth.mock.calls.some(
          (c) => (c[1] as { method?: string } | undefined)?.method === "PATCH",
        ),
      ).toBe(true),
    );
    const call = mockFetchWithAuth.mock.calls.find(
      (c) => (c[1] as { method?: string } | undefined)?.method === "PATCH",
    );
    expect(call?.[0]).toBe("/api/admin/services/svc-1");
    expect(
      JSON.parse((call?.[1] as { body: string }).body) as unknown,
    ).toMatchObject({ description: null, teamId: null });
  });

  it("opens the create modal and posts a new service", async () => {
    mockFetchWithAuth.mockResolvedValueOnce({ data: [] });
    mockFetchWithAuth.mockResolvedValueOnce({ data: [TEAM_A] });
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("No services yet")).toBeTruthy(),
    );

    fireEvent.click(screen.getByText("New Service"));
    fireEvent.change(screen.getByPlaceholderText("e.g. Payments API"), {
      target: { value: "Billing API" },
    });

    mockFetchWithAuth.mockResolvedValueOnce({ data: SERVICE_A });
    mockFetchWithAuth.mockResolvedValueOnce({ data: [SERVICE_A] });
    mockFetchWithAuth.mockResolvedValueOnce({ data: [TEAM_A] });
    fireEvent.click(screen.getByText("Create service"));

    await waitFor(() =>
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        "/api/admin/services",
        expect.objectContaining({ method: "POST" }),
      ),
    );
  });

  it("reads the New Service button from the translations", async () => {
    i18n.addResource("de", "common", "services.newService", "Neuer Dienst");
    await i18n.changeLanguage("de");
    try {
      mockFetchWithAuth.mockResolvedValue({ data: [] });
      renderPage();
      expect(await screen.findByText("Neuer Dienst")).toBeTruthy();
    } finally {
      cleanup();
      await i18n.changeLanguage("en");
      i18n.removeResourceBundle("de", "common");
    }
  });
});
