import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  waitFor,
  fireEvent,
  cleanup,
} from "@testing-library/react";
import { i18n } from "../i18n.js";

/**
 * Settings → Notifications: the admin's WhatsApp switch for the whole
 * organisation. The user's own section is stubbed; it has its own tests.
 */

const state = vi.hoisted(() => ({
  roles: ["admin"] as string[],
  orgEnabled: true,
  hasCredentials: true,
  serverAvailable: true,
  credentialsCanBeSaved: undefined as boolean | undefined,
  ticketName: false,
  puts: [] as unknown[],
  ticketNamePuts: [] as unknown[],
  // The API's message when the organisation switch fails to save.
  putError: null as string | null,
}));

vi.mock("../authProvider.js", () => ({
  userManager: {
    getUser: () =>
      Promise.resolve({
        profile: {
          "urn:zitadel:iam:org:project:roles": Object.fromEntries(
            state.roles.map((r) => [r, {}]),
          ),
        },
      }),
  },
}));

vi.mock("../components/whatsapp-alerts-section.js", () => ({
  WhatsAppAlertsSection: () => <p>user whatsapp section</p>,
}));

vi.mock("../lib/api.js", () => ({
  API_URL: "/api",
  fetchWithAuth: (url: string, options?: RequestInit) => {
    if (url === "/api/admin/whatsapp-settings") {
      if (options?.method === "PUT") {
        const body = JSON.parse(String(options.body)) as { enabled: boolean };
        state.puts.push(body);
        if (state.putError !== null) {
          return Promise.reject(new Error(state.putError));
        }
        state.orgEnabled = body.enabled;
      }
      return Promise.resolve({
        data: {
          enabled: state.orgEnabled && state.hasCredentials,
          serverAvailable: state.serverAvailable,
          credentialsCanBeSaved: state.credentialsCanBeSaved,
          credentials: state.hasCredentials
            ? {
                provider: "nms",
                keySet: true,
                senderNumber: "+10000000001",
                templates: {},
                createdAt: "2026-12-01T00:00:00.000Z",
                updatedAt: "2026-12-01T00:00:00.000Z",
              }
            : null,
        },
      });
    }
    if (url === "/api/admin/whatsapp-settings/ticket-name") {
      if (options?.method === "PUT") {
        const body = JSON.parse(String(options.body)) as { enabled: boolean };
        state.ticketNamePuts.push(body);
        state.ticketName = body.enabled;
      }
      return Promise.resolve({ data: { enabled: state.ticketName } });
    }
    if (url === "/api/admin/platform-settings") {
      return Promise.resolve({ data: { outboundNotificationsEnabled: true } });
    }
    return Promise.resolve({ data: [] });
  },
}));

const { Settings } = await import("./settings.js");

beforeEach(() => {
  state.roles = ["admin"];
  state.orgEnabled = true;
  state.hasCredentials = true;
  state.serverAvailable = true;
  state.credentialsCanBeSaved = undefined;
  state.ticketName = false;
  state.puts = [];
  state.ticketNamePuts = [];
  state.putError = null;
});

afterEach(() => cleanup());

async function openNotifications(): Promise<void> {
  render(<Settings />);
  fireEvent.click(await screen.findByRole("tab", { name: /notifications/i }));
}

describe("Settings → Notifications: WhatsApp for the organisation", () => {
  it("lets an admin turn WhatsApp off for everyone", async () => {
    await openNotifications();
    const toggle = (await screen.findByLabelText(
      "WhatsApp notifications for the organisation",
    )) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    fireEvent.click(toggle);
    await waitFor(() => expect(state.puts).toEqual([{ enabled: false }]));
    expect(
      await screen.findByText(
        "Off — no WhatsApp alerts or summaries for anyone. Users' consent is kept.",
      ),
    ).toBeTruthy();
  });

  it("shows the API's message and keeps the switch as it was when saving fails (review S-3)", async () => {
    state.putError = "Save the organisation's WhatsApp credentials first.";
    await openNotifications();
    const toggle = (await screen.findByLabelText(
      "WhatsApp notifications for the organisation",
    )) as HTMLInputElement;
    fireEvent.click(toggle);
    expect(
      await screen.findByText(
        "Save the organisation's WhatsApp credentials first.",
      ),
    ).toBeTruthy();
    expect(toggle.checked).toBe(true);
    // The message goes once the next change saves.
    state.putError = null;
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(
        screen.queryByText(
          "Save the organisation's WhatsApp credentials first.",
        ),
      ).toBeNull(),
    );
  });

  it("cannot be turned on before the organisation's credentials are saved", async () => {
    state.hasCredentials = false;
    await openNotifications();
    const toggle = (await screen.findByLabelText(
      "WhatsApp notifications for the organisation",
    )) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(toggle.disabled).toBe(true);
    expect(
      screen.getByRole("form", { name: "WhatsApp provider settings" }),
    ).toBeTruthy();
  });

  it("hides the provider form when the server cannot encrypt a key (#1796)", async () => {
    state.serverAvailable = false;
    state.hasCredentials = false;
    state.credentialsCanBeSaved = false;
    await openNotifications();
    expect(
      await screen.findByText("WhatsApp isn't set up on this server yet."),
    ).toBeTruthy();
    expect(
      screen.queryByRole("form", { name: "WhatsApp provider settings" }),
    ).toBeNull();
  });

  it("is not shown to a user who is not an admin", async () => {
    state.roles = ["agent"];
    await openNotifications();
    expect(await screen.findByText("user whatsapp section")).toBeTruthy();
    expect(
      screen.queryByLabelText("WhatsApp notifications for the organisation"),
    ).toBeNull();
    expect(
      screen.queryByRole("form", { name: "WhatsApp provider settings" }),
    ).toBeNull();
  });
});

describe("Settings → Notifications: ticket name in WhatsApp alerts (ADR-025 OQ-5)", () => {
  it("shows the option off by default and lets an admin turn it on", async () => {
    await openNotifications();
    const toggle = (await screen.findByLabelText(
      "Include the ticket name in WhatsApp alerts",
    )) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(
      screen.getByText(
        "Off — alerts show only the ticket's short id, alert type and severity.",
      ),
    ).toBeTruthy();
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(state.ticketNamePuts).toEqual([{ enabled: true }]),
    );
  });

  it("cannot be changed while WhatsApp is off for the organisation", async () => {
    state.orgEnabled = false;
    await openNotifications();
    const toggle = (await screen.findByLabelText(
      "Include the ticket name in WhatsApp alerts",
    )) as HTMLInputElement;
    expect(toggle.disabled).toBe(true);
  });

  it("is not shown to a user who is not an admin", async () => {
    state.roles = ["agent"];
    await openNotifications();
    expect(await screen.findByText("user whatsapp section")).toBeTruthy();
    expect(
      screen.queryByLabelText("Include the ticket name in WhatsApp alerts"),
    ).toBeNull();
  });
});

describe("Settings → Notifications: WhatsApp rows in another language (#1412)", () => {
  beforeEach(async () => {
    i18n.addResourceBundle("de", "common", {
      whatsappSettings: {
        orgTitle: "[orgTitle]",
        orgServerUnavailable: "[orgServerUnavailable]",
        orgNeedsProvider: "[orgNeedsProvider]",
        orgOn: "[orgOn]",
        orgOff: "[orgOff]",
        orgSaveFailed: "[orgSaveFailed]",
        ticketName: "[ticketName]",
        ticketNameOn: "[ticketNameOn]",
        ticketNameOff: "[ticketNameOff]",
      },
    });
    await i18n.changeLanguage("de");
  });

  afterEach(async () => {
    cleanup();
    await i18n.changeLanguage("en");
    i18n.removeResourceBundle("de", "common");
  });

  it("shows the switch rows from the translations, on and off", async () => {
    await openNotifications();
    const org = await screen.findByLabelText("[orgTitle]");
    expect(screen.getByText("[orgTitle]")).toBeTruthy();
    expect(screen.getByText("[orgOn]")).toBeTruthy();

    const ticketName = await screen.findByLabelText("[ticketName]");
    expect(screen.getByText("[ticketName]")).toBeTruthy();
    expect(screen.getByText("[ticketNameOff]")).toBeTruthy();
    fireEvent.click(ticketName);
    expect(await screen.findByText("[ticketNameOn]")).toBeTruthy();

    fireEvent.click(org);
    expect(await screen.findByText("[orgOff]")).toBeTruthy();
  });

  it("says from the translations that saving failed when the API gives no message", async () => {
    state.putError = "";
    await openNotifications();
    fireEvent.click(await screen.findByLabelText("[orgTitle]"));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "[orgSaveFailed]",
    );
  });

  it("says from the translations why the organisation switch is unavailable", async () => {
    state.hasCredentials = false;
    await openNotifications();
    expect(await screen.findByText("[orgNeedsProvider]")).toBeTruthy();
    cleanup();

    state.serverAvailable = false;
    await openNotifications();
    expect(await screen.findByText("[orgServerUnavailable]")).toBeTruthy();
  });
});
