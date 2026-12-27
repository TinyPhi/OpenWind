import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OutboundDataRegisterSection } from "./outbound-data-register-section.js";

const fetchWithAuthMock = vi.fn<(...args: unknown[]) => Promise<unknown>>();
const fetchRawWithAuthMock = vi.fn<(...args: unknown[]) => Promise<Response>>();

const mockT = (key: string, opts?: Record<string, string>): string =>
  opts ? `${key}:${JSON.stringify(opts)}` : key;

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: mockT }),
}));

vi.mock("../lib/api.js", () => ({
  API_URL: "/api",
  fetchWithAuth: (...args: unknown[]): Promise<unknown> =>
    fetchWithAuthMock(...args),
  fetchRawWithAuth: (...args: unknown[]): Promise<Response> =>
    fetchRawWithAuthMock(...args),
}));

describe("OutboundDataRegisterSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchWithAuthMock.mockImplementation((url: unknown) => {
      if (typeof url === "string" && url.includes("/notices")) {
        return Promise.resolve({
          data: [
            {
              id: "notice-1",
              flowKind: "event_subscription",
              flowId: "flow-1",
              category: "evidence_link_url",
              notifiedAt: "2026-12-26T10:00:00.000Z",
            },
          ],
        });
      }
      return Promise.resolve({
        data: [
          {
            id: "entry-1",
            flowKind: "event_subscription",
            flowId: "flow-1",
            recipientName: "Partner App",
            recipientHosts: ["partner.example.com"],
            categories: ["work_contact_email", "legacy_cat"],
            deprecatedCategories: ["legacy_cat"],
            dataSubjects: ["The tenant's users"],
            purpose: "Routing work",
            receiverKeepsCopy: true,
            legalBasis: null,
            legalBasisRecorded: false,
            legalBasisNote: null,
            transferCountry: null,
            transferSafeguard: null,
            adminNote: "<img src=x onerror=alert(1)>",
            status: "active",
            supersedesId: null,
            createdBy: "user-1",
            createdByKind: "user",
            createdByDisplayName: "Alice",
            createdAt: "2026-12-26T10:00:00.000Z",
            retiredBy: null,
            retiredByKind: null,
            retiredAt: null,
            retireReason: null,
          },
        ],
      });
    });
  });

  it("renders entries, missing legal basis mark, deprecated category mark, and open notices", async () => {
    render(<OutboundDataRegisterSection />);

    expect(await screen.findByText("Partner App")).toBeTruthy();
    expect(screen.getByText("partner.example.com")).toBeTruthy();
    expect(screen.getByText("dataRegister.legalBasisNotRecorded")).toBeTruthy();
    expect(screen.getByText(/dataRegister\.noLongerSent/)).toBeTruthy();
    expect(screen.getByText("dataRegister.include")).toBeTruthy();
  });

  it("posts to include notice endpoint when Include is clicked", async () => {
    render(<OutboundDataRegisterSection />);
    const includeBtn = await screen.findByRole("button", {
      name: "dataRegister.include",
    });
    fireEvent.click(includeBtn);

    await waitFor(() => {
      expect(fetchWithAuthMock).toHaveBeenCalledWith(
        "/api/outbound-data-register/notices/notice-1/include",
        { method: "POST" },
      );
    });
  });
});
