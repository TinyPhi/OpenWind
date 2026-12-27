import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
} from "@testing-library/react";

const mockFetchWithAuth = vi.fn();
const mockFetchRawWithAuth = vi.fn();

const mockT = (key: string, opts?: Record<string, string>): string =>
  opts ? `${key}:${JSON.stringify(opts)}` : key;

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: mockT }),
}));

vi.mock("../lib/api.js", () => ({
  API_URL: "/api",
  fetchWithAuth: (...args: unknown[]): unknown => mockFetchWithAuth(...args),
  fetchRawWithAuth: (...args: unknown[]): unknown =>
    mockFetchRawWithAuth(...args),
}));

import { OutboundDataRegisterSection } from "./outbound-data-register-section.js";

describe("OutboundDataRegisterSection (T21 / RG6)", () => {
  beforeEach(() => {
    mockFetchWithAuth.mockReset();
    mockFetchRawWithAuth.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders entries as plain text, marks missing legal basis, and handles notice include", async () => {
    mockFetchWithAuth
      .mockResolvedValueOnce({
        data: [
          {
            id: "11111111-1111-4111-8111-111111111111",
            flowKind: "connector",
            flowId: "22222222-2222-4222-8222-222222222222",
            recipientName: "<script>alert(1)</script> Connector",
            recipientHosts: ["api.example.com"],
            categories: ["free_text_note"],
            dataSubjects: ["Tenant users"],
            purpose: "Writing status notes back to the source system",
            receiverKeepsCopy: true,
            legalBasis: null,
            legalBasisNote: null,
            transferCountry: null,
            transferSafeguard: null,
            adminNote: null,
            status: "active",
            supersedesId: null,
            createdBy: "user-admin",
            createdByKind: "user",
            createdAt: "2026-12-26T00:00:00.000Z",
            retiredBy: null,
            retiredAt: null,
            retireReason: null,
          },
        ],
      })
      .mockResolvedValueOnce({
        data: [
          {
            id: "33333333-3333-4333-8333-333333333333",
            flowKind: "connector",
            flowId: "22222222-2222-4222-8222-222222222222",
            category: "work_contact_email",
            notifiedAt: "2026-12-26T00:00:00.000Z",
            recipientName: "CRM Sync",
          },
        ],
      })
      .mockResolvedValueOnce({ data: {} })
      .mockResolvedValueOnce({ data: [] })
      .mockResolvedValueOnce({ data: [] });

    render(<OutboundDataRegisterSection />);

    // Rendered as plain text (no HTML injection)
    expect(
      await screen.findByText("<script>alert(1)</script> Connector"),
    ).toBeTruthy();
    expect(screen.getByText("dataRegister.legalBasisMissing")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "dataRegister.includeButton" }),
    );
    await waitFor(() => {
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        "/api/outbound-data-register/notices/33333333-3333-4333-8333-333333333333/include",
        { method: "POST" },
      );
    });
  });

  it("opens details form and posts legal basis as a new version", async () => {
    mockFetchWithAuth
      .mockResolvedValueOnce({
        data: [
          {
            id: "11111111-1111-4111-8111-111111111111",
            flowKind: "connector",
            flowId: "22222222-2222-4222-8222-222222222222",
            recipientName: "ERP Connector",
            recipientHosts: ["erp.example.com"],
            categories: ["free_text_note"],
            dataSubjects: ["Tenant users"],
            purpose: "Writing status notes back to the source system",
            receiverKeepsCopy: true,
            legalBasis: null,
            legalBasisNote: null,
            transferCountry: null,
            transferSafeguard: null,
            adminNote: null,
            status: "active",
            supersedesId: null,
            createdBy: "user-admin",
            createdByKind: "user",
            createdAt: "2026-12-26T00:00:00.000Z",
            retiredBy: null,
            retiredAt: null,
            retireReason: null,
          },
        ],
      })
      .mockResolvedValueOnce({ data: [] })
      .mockResolvedValueOnce({ data: {} })
      .mockResolvedValueOnce({ data: [] })
      .mockResolvedValueOnce({ data: [] });

    render(<OutboundDataRegisterSection />);
    fireEvent.click(
      await screen.findByRole("button", { name: "dataRegister.recordDetails" }),
    );
    fireEvent.change(screen.getByLabelText("dataRegister.legalBasisLabel"), {
      target: { value: "legitimate_interests" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "dataRegister.saveDetails" }),
    );

    await waitFor(() => {
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        "/api/outbound-data-register/11111111-1111-4111-8111-111111111111/details",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            legalBasis: "legitimate_interests",
            legalBasisNote: null,
            transferCountry: null,
            transferSafeguard: null,
            adminNote: null,
          }),
        }),
      );
    });
  });
});
