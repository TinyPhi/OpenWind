import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  waitFor,
  fireEvent,
  cleanup,
} from "@testing-library/react";
import type { WhatsAppPreference } from "../lib/whatsapp-preference.js";

const mockFetchWithAuth =
  vi.fn<(url: string, options?: RequestInit) => Promise<unknown>>();
vi.mock("../lib/api.js", () => ({
  fetchWithAuth: (url: string, options?: RequestInit) =>
    mockFetchWithAuth(url, options),
  API_URL: "/api",
}));

const { WhatsAppConsentGate } = await import("./whatsapp-consent-gate.js");

let pref: WhatsAppPreference;
let consentBodies: unknown[];
let consentAnswer: { data?: WhatsAppPreference } | Error;

function agreed(): WhatsAppPreference {
  return {
    ...pref,
    enabled: true,
    phone: pref.profilePhone,
    agreedPolicyVersion: pref.policy.version,
    consentRequired: false,
    consentStored: true,
  };
}

beforeEach(() => {
  pref = {
    available: true,
    orgEnabled: true,
    enabled: false,
    profilePhone: "+918744810119",
    phone: null,
    updatedAt: null,
    senderNumber: "+919217842375",
    policy: { version: "1", text: "Company policy body text." },
    agreedPolicyVersion: null,
    declinedPolicyVersion: null,
    consentRequired: true,
    consentStored: false,
    optOutAvailable: true,
    summary: null,
    defaultSummaryCron: "0 10 * * 1",
    summaryTimezone: "Asia/Kolkata",
  };
  consentBodies = [];
  consentAnswer = { data: agreed() };
  mockFetchWithAuth.mockImplementation((url, options) => {
    if (url === "/api/preferences/whatsapp/consent") {
      consentBodies.push(JSON.parse(String(options?.body)));
      return consentAnswer instanceof Error
        ? Promise.reject(consentAnswer)
        : Promise.resolve(consentAnswer);
    }
    return Promise.resolve({ data: pref });
  });
});

afterEach(() => {
  cleanup();
  mockFetchWithAuth.mockReset();
});

function renderGate(): void {
  render(
    <WhatsAppConsentGate>
      <p>OpenWind app</p>
    </WhatsAppConsentGate>,
  );
}

describe("WhatsAppConsentGate", () => {
  it("covers OpenWind until the user agrees; Continue is disabled until the box is ticked", async () => {
    renderGate();
    expect(await screen.findByText("Communication consent")).toBeTruthy();
    const cont = screen.getByRole("button", {
      name: "Continue",
    }) as HTMLButtonElement;
    expect(cont.disabled).toBe(true);
    expect(screen.queryByRole("button", { name: /cancel/i })).toBeNull();

    fireEvent.click(screen.getByRole("checkbox"));
    expect(cont.disabled).toBe(false);
    fireEvent.click(cont);

    await waitFor(() =>
      expect(consentBodies).toEqual([{ agreed: true, policyVersion: "1" }]),
    );
    await waitFor(() =>
      expect(screen.queryByText("Communication consent")).toBeNull(),
    );
  });

  it("shows the company policy inside the same pop-up", async () => {
    renderGate();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Read the company communication policy",
      }),
    );
    expect(await screen.findByText("Company policy body text.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByRole("checkbox")).toBeTruthy();
  });

  it("does not show the pop-up once the current policy is agreed", async () => {
    pref = agreed();
    renderGate();
    expect(await screen.findByText("OpenWind app")).toBeTruthy();
    await waitFor(() => expect(mockFetchWithAuth).toHaveBeenCalled());
    expect(screen.queryByText("Communication consent")).toBeNull();
  });

  it("does not block OpenWind when the check itself fails", async () => {
    mockFetchWithAuth.mockRejectedValue(new Error("network"));
    renderGate();
    expect(await screen.findByText("OpenWind app")).toBeTruthy();
    expect(screen.queryByText("Communication consent")).toBeNull();
  });

  it("No thanks declines without the box ticked, and the pop-up closes", async () => {
    consentAnswer = {
      data: {
        ...pref,
        declinedPolicyVersion: pref.policy.version,
        consentRequired: false,
      },
    };
    renderGate();
    fireEvent.click(await screen.findByRole("button", { name: "No thanks" }));
    await waitFor(() =>
      expect(consentBodies).toEqual([{ agreed: false, policyVersion: "1" }]),
    );
    await waitFor(() =>
      expect(screen.queryByText("Communication consent")).toBeNull(),
    );
  });

  it("does not show the pop-up after No thanks to the current version", async () => {
    pref = {
      ...pref,
      declinedPolicyVersion: "1",
      consentRequired: false,
    };
    renderGate();
    expect(await screen.findByText("OpenWind app")).toBeTruthy();
    await waitFor(() => expect(mockFetchWithAuth).toHaveBeenCalled());
    expect(screen.queryByText("Communication consent")).toBeNull();
  });

  it("says that the user can say no and withdraw, not that the organisation decides", async () => {
    renderGate();
    expect(
      await screen.findByText(/you can say no, and you can turn WhatsApp/),
    ).toBeTruthy();
    expect(screen.queryByText(/organisation decides/)).toBeNull();
  });

  it("keeps asking, with the reason, when the WhatsApp service refuses the number", async () => {
    consentAnswer = new Error(
      "The WhatsApp service did not accept your number, so WhatsApp alerts stay off. Please try again.",
    );
    renderGate();
    fireEvent.click(await screen.findByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText(/did not accept your number/)).toBeTruthy();
    expect(screen.getByText("Communication consent")).toBeTruthy();
    expect(screen.getByRole("button", { name: "No thanks" })).toBeTruthy();
  });

  it("shows the error and asks again when saving fails", async () => {
    consentAnswer = new Error(
      "The communication policy changed. Please read it again.",
    );
    renderGate();
    fireEvent.click(await screen.findByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(
      await screen.findByText(
        "The communication policy changed. Please read it again.",
      ),
    ).toBeTruthy();
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(
      false,
    );
  });
});
