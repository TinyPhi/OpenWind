import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  waitFor,
  fireEvent,
  cleanup,
} from "@testing-library/react";
import type { WhatsAppPreference } from "../lib/whatsapp-preference.js";
import {
  restoreEnglish,
  untranslated,
  switchToBracketedLanguage,
} from "./whatsapp-test-fixtures.js";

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

describe("WhatsAppAlertsSection in another language (#1412)", () => {
  afterEach(async () => {
    cleanup();
    await restoreEnglish();
  });

  it("changes the open screen when the language changes", async () => {
    render(<WhatsAppAlertsSection />);
    expect(await screen.findByText("Your WhatsApp number")).toBeTruthy();
    await switchToBracketedLanguage();
    expect(screen.getByText("[Your WhatsApp number]")).toBeTruthy();
    expect(
      screen.getByText(
        /\[Organisation default: \[every \[Monday\] at 10:00\]\.\]/,
      ),
    ).toBeTruthy();
    expect(untranslated()).toEqual([]);
  });

  it.each<[string, Partial<WhatsAppPreference>]>([
    ["on, number changed", { phone: "+919000000001" }],
    ["off", { enabled: false, phone: null, consentStored: false }],
    [
      "paused, no number",
      {
        enabled: false,
        phone: null,
        profilePhone: null,
        policy: { version: "2", text: "Policy text" },
      },
    ],
    ["off for the organisation", { available: false, orgEnabled: false }],
    ["not set up on the server", { available: false }],
    ["with an unreadable default schedule", { defaultSummaryCron: "bad" }],
    [
      "with a daily summary",
      { summary: { frequency: "daily", time: "09:00" } },
    ],
    [
      "with a monthly summary",
      { summary: { frequency: "monthly", time: "09:00", dayOfMonth: 1 } },
    ],
    ["with the summary off", { summary: { frequency: "off" } }],
  ])("has no English text left in the code: %s", async (_label, patch) => {
    await switchToBracketedLanguage();
    pref = { ...pref, ...patch };
    render(<WhatsAppAlertsSection />);
    expect(untranslated()).toEqual([]); // still loading
    await screen.findByText("[WhatsApp notifications]");
    expect(untranslated()).toEqual([]);
  });

  it("translates every activity line", async () => {
    await switchToBracketedLanguage();
    const at = "2026-10-30T09:00:00.000Z";
    activity = [
      { event: "agreed", policyVersion: "1" },
      { event: "agreed" },
      { event: "enabled", phone: "+91*******0119" },
      { event: "enabled" },
      { event: "disabled" },
      { event: "declined" },
      { event: "number_changed", phone: "+91*******0119" },
      { event: "number_changed" },
      { event: "updated" },
    ].map((row, i) => ({
      id: `a${i}`,
      at,
      phone: null,
      actorId: USER_ID,
      actorName: null,
      ...row,
    }));
    render(<WhatsAppAlertsSection />);
    expect(
      await screen.findByText(
        "[Agreed to the communication policy (version 1)]",
      ),
    ).toBeTruthy();
    expect(screen.getAllByRole("listitem")).toHaveLength(activity.length);
    expect(untranslated([new Date(at).toLocaleString()])).toEqual([]);
  });

  it("translates the turn-on dialog around the company's policy, and the messages", async () => {
    await switchToBracketedLanguage();
    pref = { ...pref, enabled: false, phone: null, agreedPolicyVersion: null };
    render(<WhatsAppAlertsSection />);
    fireEvent.click(await screen.findByRole("button", { name: "[Turn on]" }));
    expect(untranslated()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "[Read the policy]" }));
    expect(untranslated(["Policy text"])).toEqual([]);

    mockFetchWithAuth.mockRejectedValueOnce("no reason");
    fireEvent.click(
      screen
        .getAllByRole("button", { name: "[Turn on]" })
        .at(-1) as HTMLButtonElement,
    );
    expect(
      await screen.findByText("[Could not save. Please try again.]"),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "[Turn on]" }));
    fireEvent.click(
      screen
        .getAllByRole("button", { name: "[Turn on]" })
        .at(-1) as HTMLButtonElement,
    );
    expect(await screen.findByText("[WhatsApp alerts are on.]")).toBeTruthy();
    // The agreement recorded is the policy version, whatever the language.
    expect(putBodies).toEqual([{ enabled: true, policyVersion: "1" }]);
  });

  it("translates the dialog for a changed number", async () => {
    await switchToBracketedLanguage();
    pref = { ...pref, phone: "+919000000001" };
    render(<WhatsAppAlertsSection />);
    fireEvent.click(
      await screen.findByRole("button", { name: "[Use +918744810119]" }),
    );
    expect(
      screen.getByText("[Send WhatsApp alerts to your new number?]"),
    ).toBeTruthy();
    expect(untranslated()).toEqual([]);
  });

  it.each<[string, Partial<WhatsAppPreference>]>([
    ["opts out a known number", {}],
    ["opts out an unknown number", { phone: null }],
    ["cannot opt out", { optOutAvailable: false }],
  ])("translates the turn-off dialog: %s", async (_label, patch) => {
    await switchToBracketedLanguage();
    pref = { ...pref, ...patch };
    render(<WhatsAppAlertsSection />);
    fireEvent.click(await screen.findByRole("button", { name: "[Turn off]" }));
    expect(screen.getByText("[Turn off WhatsApp alerts?]")).toBeTruthy();
    expect(untranslated()).toEqual([]);
    fireEvent.click(
      screen
        .getAllByRole("button", { name: "[Turn off]" })
        .at(-1) as HTMLButtonElement,
    );
    expect(
      await screen.findByText(
        "[WhatsApp alerts are off. Your alerts in OpenWind and by email continue.]",
      ),
    ).toBeTruthy();
  });

  it("translates the message for a profile without a number", async () => {
    await switchToBracketedLanguage();
    pref = { ...pref, enabled: false, phone: null, profilePhone: null };
    render(<WhatsAppAlertsSection />);
    fireEvent.click(await screen.findByRole("button", { name: "[Turn on]" }));
    expect(
      await screen.findByText(
        "[Your profile has no WhatsApp number yet. Ask your admin to add it.]",
      ),
    ).toBeTruthy();
  });

  it("translates the load error", async () => {
    await switchToBracketedLanguage();
    mockFetchWithAuth.mockRejectedValueOnce(new Error("network"));
    render(<WhatsAppAlertsSection />);
    expect(
      await screen.findByText("[Could not load WhatsApp alert settings.]"),
    ).toBeTruthy();
  });

  it("translates the summary picker, and saves the same values", async () => {
    await switchToBracketedLanguage();
    render(<WhatsAppAlertsSection />);
    const frequency = await screen.findByLabelText("[Summary frequency]");
    fireEvent.change(screen.getByLabelText("[Summary day of the week]"), {
      target: { value: "3" },
    });
    mockFetchWithAuth.mockRejectedValueOnce("no reason");
    fireEvent.click(screen.getByRole("button", { name: "[Save]" }));
    expect(untranslated()).toEqual([]); // "Saving…"
    expect(
      await screen.findByText("[Could not save. Please try again.]"),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "[Save]" }));
    expect(await screen.findByText("[Summary schedule saved.]")).toBeTruthy();
    expect(summaryBodies).toEqual([
      { frequency: "weekly", time: "10:00", dayOfWeek: 3 },
    ]);
    expect(
      screen.getByText(
        /\[Your summary comes \[every \[Wednesday\] at 10:00\]\.\]/,
      ),
    ).toBeTruthy();

    fireEvent.change(frequency, { target: { value: "monthly" } });
    expect(screen.getByLabelText("[Summary day of the month]")).toBeTruthy();
    expect(untranslated()).toEqual([]);
  });
});
