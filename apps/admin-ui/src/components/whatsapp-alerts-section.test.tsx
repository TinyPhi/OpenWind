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

const { WhatsAppAlertsSection } = await import("./whatsapp-alerts-section.js");

const USER_ID = "386221886528290819";
let pref: WhatsAppPreference;
let activity: unknown[];
let putBodies: unknown[];
let summaryBodies: unknown[];

beforeEach(() => {
  pref = {
    available: true,
    orgEnabled: true,
    enabled: true,
    profilePhone: "+918744810119",
    phone: "+918744810119",
    updatedAt: null,
    senderNumber: "+919217842375",
    policy: { version: "1", text: "Policy text" },
    agreedPolicyVersion: "1",
    declinedPolicyVersion: null,
    consentRequired: false,
    consentStored: true,
    optOutAvailable: true,
    summary: null,
    defaultSummaryCron: "0 10 * * 1",
    summaryTimezone: "Asia/Kolkata",
  };
  activity = [];
  putBodies = [];
  summaryBodies = [];
  mockFetchWithAuth.mockImplementation((url, options) => {
    if (url === "/api/preferences/whatsapp/activity") {
      return Promise.resolve({ data: activity });
    }
    if (url === "/api/preferences/whatsapp/summary") {
      const body = JSON.parse(
        String(options?.body),
      ) as WhatsAppPreference["summary"];
      summaryBodies.push(body);
      pref = { ...pref, summary: body };
      return Promise.resolve({ data: pref });
    }
    if (options?.method === "PUT") {
      const body = JSON.parse(String(options.body)) as {
        enabled: boolean;
        policyVersion?: string;
      };
      putBodies.push(body);
      pref = body.enabled
        ? {
            ...pref,
            enabled: true,
            consentStored: true,
            phone: pref.profilePhone,
            agreedPolicyVersion: body.policyVersion ?? pref.agreedPolicyVersion,
          }
        : { ...pref, enabled: false, phone: null, consentStored: false };
      activity = [
        {
          id: `a${putBodies.length}`,
          at: "2026-10-29T10:42:00.000Z",
          event: body.enabled ? "enabled" : "disabled",
          phone: body.enabled ? "+91*******0119" : null,
          actorId: USER_ID,
          actorName: "Bob Tester",
        },
        ...activity,
      ];
      return Promise.resolve({ data: pref });
    }
    return Promise.resolve({ data: pref });
  });
});

afterEach(() => {
  cleanup();
  mockFetchWithAuth.mockReset();
});

describe("WhatsAppAlertsSection (each user's own setting)", () => {
  it("says so when an admin turned WhatsApp off for the organisation", async () => {
    pref = { ...pref, available: false, orgEnabled: false };
    render(<WhatsAppAlertsSection />);
    expect(
      await screen.findByText(
        "Your administrator turned WhatsApp notifications off for the organisation.",
      ),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Summary frequency")).toBeNull();
  });

  it.each([
    [
      "an admin turned WhatsApp off",
      { orgEnabled: false, optOutAvailable: true },
      /and asks the WhatsApp service to stop messaging your number/,
    ],
    [
      "the organisation's credentials were removed",
      { orgEnabled: true, optOutAvailable: false, senderNumber: null },
      /^OpenWind stops sending you WhatsApp alerts and the ticket summary\. Your alerts in OpenWind and by email continue\.$/,
    ],
  ])(
    "lets a user with a stored consent withdraw while unavailable because %s (ADR-025 Decision 4)",
    async (_label, patch, dialogText) => {
      pref = {
        ...pref,
        ...patch,
        available: false,
        enabled: false,
        phone: null,
        consentStored: true,
      };
      render(<WhatsAppAlertsSection />);
      fireEvent.click(await screen.findByRole("button", { name: "Turn off" }));
      expect(await screen.findByText("Turn off WhatsApp alerts?")).toBeTruthy();
      // Promises an opt-out at NMS only when one can reach it, and never
      // "turn on again at any time" while WhatsApp is unavailable.
      expect(screen.getByText(dialogText)).toBeTruthy();
      expect(screen.queryByText(/on again at any time/)).toBeNull();
      const confirm = screen
        .getAllByRole("button", { name: "Turn off" })
        .at(-1) as HTMLButtonElement;
      fireEvent.click(confirm);
      await waitFor(() => expect(putBodies).toEqual([{ enabled: false }]));
      await waitFor(() =>
        expect(screen.queryByRole("button", { name: "Turn off" })).toBeNull(),
      );
      expect(
        await screen.findByText(
          "WhatsApp alerts are off. Your alerts in OpenWind and by email continue.",
        ),
      ).toBeTruthy();
    },
  );

  it("offers no Turn off while unavailable when no consent is stored", async () => {
    pref = {
      ...pref,
      available: false,
      orgEnabled: false,
      enabled: false,
      phone: null,
      consentStored: false,
    };
    render(<WhatsAppAlertsSection />);
    expect(
      await screen.findByText(
        "Your administrator turned WhatsApp notifications off for the organisation.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Turn off" })).toBeNull();
  });

  it("offers the summary picker even before the user's alerts are on", async () => {
    pref = { ...pref, enabled: false, phone: null };
    render(<WhatsAppAlertsSection />);
    expect(await screen.findByLabelText("Summary frequency")).toBeTruthy();
  });

  it("says so when WhatsApp isn't set up on the server", async () => {
    pref.available = false;
    render(<WhatsAppAlertsSection />);
    expect(
      await screen.findByText(
        "WhatsApp alerts aren't set up on this server yet.",
      ),
    ).toBeTruthy();
  });

  it("shows alerts as on, with the policy version agreed to", async () => {
    render(<WhatsAppAlertsSection />);
    expect(
      await screen.findByText(
        "On — you can turn WhatsApp alerts off at any time.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(/You agreed to the communication policy \(version 1\)/),
    ).toBeTruthy();
    expect(screen.queryByText(/organisation manages/)).toBeNull();
  });

  it("lets the user withdraw at any time (ADR-025 OQ-1 (a))", async () => {
    render(<WhatsAppAlertsSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Turn off" }));
    expect(await screen.findByText("Turn off WhatsApp alerts?")).toBeTruthy();
    expect(
      screen.getByText(/Your alerts in OpenWind and by email continue/),
    ).toBeTruthy();
    const confirm = screen
      .getAllByRole("button", { name: "Turn off" })
      .at(-1) as HTMLButtonElement;
    fireEvent.click(confirm);
    await waitFor(() => expect(putBodies).toEqual([{ enabled: false }]));
    expect(
      await screen.findByText(
        "Off — your alerts in OpenWind and by email continue.",
      ),
    ).toBeTruthy();
    expect(await screen.findByText("WhatsApp alerts turned off")).toBeTruthy();
  });

  it("lets a user who agreed to an older policy version withdraw, even with no profile number (#1220 review N-2)", async () => {
    // The policy moved to version 2; the consent to version 1, with its
    // number, is still stored and opted in at NMS.
    pref = {
      ...pref,
      enabled: false,
      phone: null,
      profilePhone: null,
      policy: { version: "2", text: "New policy text" },
      agreedPolicyVersion: "1",
      consentStored: true,
    };
    render(<WhatsAppAlertsSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Turn off" }));
    expect(await screen.findByText("Turn off WhatsApp alerts?")).toBeTruthy();
    const confirm = screen
      .getAllByRole("button", { name: "Turn off" })
      .at(-1) as HTMLButtonElement;
    fireEvent.click(confirm);
    await waitFor(() => expect(putBodies).toEqual([{ enabled: false }]));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Turn off" })).toBeNull(),
    );
  });

  it("asks a user who said No thanks to agree to the policy when turning on", async () => {
    pref = {
      ...pref,
      enabled: false,
      phone: null,
      agreedPolicyVersion: null,
      declinedPolicyVersion: "1",
    };
    render(<WhatsAppAlertsSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Turn on" }));
    expect(
      await screen.findByText(
        /By turning on, you agree to the company communication policy/,
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Read the policy" }));
    expect(screen.getByText("Policy text")).toBeTruthy();
    const confirm = screen
      .getAllByRole("button", { name: "Turn on" })
      .at(-1) as HTMLButtonElement;
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(putBodies).toEqual([{ enabled: true, policyVersion: "1" }]),
    );
  });

  it("shows the number from the user's profile, read-only", async () => {
    render(<WhatsAppAlertsSection />);
    expect(await screen.findByText("+918744810119")).toBeTruthy();
    expect(
      screen.getByText("Taken from your profile. Ask your admin to change it."),
    ).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("lets a user who turned alerts off turn them on again", async () => {
    pref = { ...pref, enabled: false, phone: null };
    render(<WhatsAppAlertsSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Turn on" }));
    expect(await screen.findByText("Turn on WhatsApp alerts?")).toBeTruthy();
    expect(screen.getByText("+919217842375")).toBeTruthy();
    // Already agreed to this version: no agreement note.
    expect(screen.queryByText(/By turning on, you agree/)).toBeNull();
    const confirm = screen
      .getAllByRole("button", { name: "Turn on" })
      .at(-1) as HTMLButtonElement;
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(putBodies).toEqual([{ enabled: true, policyVersion: "1" }]),
    );
    expect(
      await screen.findByText("WhatsApp alerts turned on for +91*******0119"),
    ).toBeTruthy();
    expect(screen.getByText(`Bob Tester/${USER_ID}`)).toBeTruthy();
  });

  it("tells the user to ask their admin when the profile has no number", async () => {
    pref = { ...pref, enabled: false, phone: null, profilePhone: null };
    render(<WhatsAppAlertsSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Turn on" }));
    expect(
      await screen.findByText(
        "Your profile has no WhatsApp number yet. Ask your admin to add it.",
      ),
    ).toBeTruthy();
    expect(putBodies).toEqual([]);
  });

  it("asks before moving alerts to a changed profile number", async () => {
    pref = { ...pref, phone: "+919000000001" };
    render(<WhatsAppAlertsSection />);
    expect(await screen.findByText("+919000000001")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use +918744810119" }));
    expect(
      await screen.findByText("Send WhatsApp alerts to your new number?"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use this number" }));
    await waitFor(() =>
      expect(putBodies).toEqual([{ enabled: true, policyVersion: "1" }]),
    );
  });

  it("lists the policy agreement in Activity", async () => {
    activity = [
      {
        id: "a1",
        at: "2026-10-30T09:00:00.000Z",
        event: "agreed",
        phone: "+918744810119",
        policyVersion: "1",
        actorId: USER_ID,
        actorName: "Bob Tester",
      },
    ];
    render(<WhatsAppAlertsSection />);
    expect(
      await screen.findByText("Agreed to the communication policy (version 1)"),
    ).toBeTruthy();
  });

  it("starts the summary picker on the organisation default and saves the user's choice", async () => {
    render(<WhatsAppAlertsSection />);
    const frequency = (await screen.findByLabelText(
      "Summary frequency",
    )) as HTMLSelectElement;
    expect(frequency.value).toBe("weekly");
    expect(
      (screen.getByLabelText("Summary day of the week") as HTMLSelectElement)
        .value,
    ).toBe("1");
    expect(
      (screen.getByLabelText("Summary time") as HTMLSelectElement).value,
    ).toBe("10:00");
    expect(
      screen.getByText(/Organisation default: every Monday at 10:00/),
    ).toBeTruthy();

    fireEvent.change(frequency, { target: { value: "daily" } });
    fireEvent.change(screen.getByLabelText("Summary time"), {
      target: { value: "09:00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(summaryBodies).toEqual([{ frequency: "daily", time: "09:00" }]),
    );
    expect(await screen.findByText("Summary schedule saved.")).toBeTruthy();
    expect(
      screen.getByText(/Your summary comes every day at 09:00/),
    ).toBeTruthy();
  });

  it("offers a monthly date from 1 to 28 only", async () => {
    render(<WhatsAppAlertsSection />);
    fireEvent.change(await screen.findByLabelText("Summary frequency"), {
      target: { value: "monthly" },
    });
    const days = screen.getByLabelText(
      "Summary day of the month",
    ) as HTMLSelectElement;
    expect(days.options).toHaveLength(28);
    expect(days.options[27]?.value).toBe("28");
  });
});
