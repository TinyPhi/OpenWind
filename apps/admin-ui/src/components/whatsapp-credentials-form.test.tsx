import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  waitFor,
  fireEvent,
  cleanup,
} from "@testing-library/react";
import { i18n } from "../i18n.js";
import en from "../locales/en/common.json";

/**
 * Settings → Notifications (admin): the organisation's WhatsApp provider key
 * (write-only), sender number and template mapping (ADR-025 Decision 6).
 */

const state = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; body: unknown }>,
  fail: null as string | null,
  // What the API answers for a save; undefined = an API without the field.
  consentsBeforeKey: undefined as number | undefined,
}));

vi.mock("../lib/api.js", () => ({
  API_URL: "/api",
  fetchWithAuth: (url: string, options?: RequestInit) => {
    expect(url).toBe("/api/admin/whatsapp-settings/credentials");
    const body: unknown =
      options?.body !== undefined ? JSON.parse(String(options.body)) : null;
    state.calls.push({ method: options?.method ?? "GET", body });
    if (state.fail !== null) return Promise.reject(new Error(state.fail));
    return Promise.resolve({
      data: {
        enabled: false,
        serverAvailable: true,
        ...(options?.method === "PUT" && state.consentsBeforeKey !== undefined
          ? { consentsBeforeKey: state.consentsBeforeKey }
          : {}),
        credentials:
          options?.method === "DELETE"
            ? null
            : {
                provider: "nms",
                keySet: true,
                senderNumber: (body as { senderNumber: string }).senderNumber,
                templates: {},
                createdAt: "2026-12-01T00:00:00.000Z",
                updatedAt: "2026-12-02T00:00:00.000Z",
              },
      },
    });
  },
}));

const { WhatsAppCredentialsForm } =
  await import("./whatsapp-credentials-form.js");

// Built at runtime: obviously fake, never a credential-looking literal.
const FAKE_KEY = ["fake", "nms", "key"].join("-");

const SAVED = {
  provider: "nms",
  keySet: true as const,
  senderNumber: "+10000000001",
  templates: {
    "ticket.assigned": {
      templateId: "ticket_assigned_v2",
      language: "en",
      variables: ["ticket.short_id", "ticket.severity"],
      button: "ticket.link",
    },
  },
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-02T00:00:00.000Z",
};

beforeEach(() => {
  state.calls = [];
  state.fail = null;
  state.consentsBeforeKey = undefined;
});

afterEach(() => cleanup());

describe("WhatsAppCredentialsForm", () => {
  it("saves the first key, sender and templates, then clears the key field", async () => {
    const onSaved = vi.fn();
    render(<WhatsAppCredentialsForm credentials={null} onSaved={onSaved} />);
    expect(screen.getByText(/No key saved/)).toBeTruthy();

    const key = screen.getByLabelText("NMS project key") as HTMLInputElement;
    expect(key.type).toBe("password");
    fireEvent.change(key, { target: { value: FAKE_KEY } });
    fireEvent.change(screen.getByLabelText(/Sender number/), {
      target: { value: "+10000000001" },
    });
    fireEvent.change(screen.getByLabelText("Ticket assigned: template name"), {
      target: { value: "ticket_assigned_v2" },
    });
    fireEvent.change(screen.getByLabelText("Ticket assigned: language"), {
      target: { value: "en" },
    });
    fireEvent.change(screen.getByLabelText("Ticket assigned: values"), {
      target: { value: "ticket.short_id, ticket.severity" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(state.calls).toEqual([
      {
        method: "PUT",
        body: {
          apiKey: FAKE_KEY,
          senderNumber: "+10000000001",
          templates: {
            "ticket.assigned": {
              templateId: "ticket_assigned_v2",
              language: "en",
              variables: ["ticket.short_id", "ticket.severity"],
            },
          },
        },
      },
    ]);
    expect(key.value).toBe("");
  });

  it("never shows the saved key and keeps it when the field is left blank", async () => {
    render(<WhatsAppCredentialsForm credentials={SAVED} onSaved={vi.fn()} />);
    const key = screen.getByLabelText("NMS project key") as HTMLInputElement;
    expect(key.value).toBe("");
    expect(key.placeholder).toMatch(/leave blank to keep/);
    expect(screen.getByText(/Key saved/)).toBeTruthy();
    expect(
      (
        screen.getByLabelText(
          "Ticket assigned: button value",
        ) as HTMLInputElement
      ).value,
    ).toBe("ticket.link");

    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(state.calls).toHaveLength(1));
    expect(state.calls[0]?.body).not.toHaveProperty("apiKey");
    expect(state.calls[0]?.body).toMatchObject({
      senderNumber: "+10000000001",
      templates: { "ticket.assigned": { button: "ticket.link" } },
    });
  });

  it("asks before removing, then removes", async () => {
    const onSaved = vi.fn();
    render(<WhatsAppCredentialsForm credentials={SAVED} onSaved={onSaved} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    expect(state.calls).toEqual([]);
    fireEvent.click(
      screen.getByRole("button", { name: "Remove key and settings" }),
    );
    await waitFor(() =>
      expect(onSaved).toHaveBeenCalledWith(
        expect.objectContaining({ credentials: null }),
      ),
    );
    expect(state.calls).toEqual([{ method: "DELETE", body: null }]);
  });

  it("warns before removing that numbers stay opted in at NMS", () => {
    render(<WhatsAppCredentialsForm credentials={SAVED} onSaved={vi.fn()} />);
    expect(
      screen.queryByText(/can no longer opt numbers out at NMS/),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    expect(
      screen.getByText(
        "After you remove the key, OpenWind can no longer opt numbers out at NMS: numbers already opted in stay opted in there.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(
      screen.queryByText(/can no longer opt numbers out at NMS/),
    ).toBeNull();
    expect(state.calls).toEqual([]);
  });

  it("shows the API's message when saving fails", async () => {
    state.fail = "senderNumber: must be an international number like +91…";
    render(<WhatsAppCredentialsForm credentials={SAVED} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "must be an international number",
    );
  });
});

describe("WhatsAppCredentialsForm after a new key is saved (#1407)", () => {
  async function saveNewKey(): Promise<void> {
    fireEvent.change(screen.getByLabelText("NMS project key"), {
      target: { value: FAKE_KEY },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Saved.")).toBeTruthy();
  }

  it.each([
    [1, "1 person turned WhatsApp alerts on earlier."],
    [3, "3 people turned WhatsApp alerts on earlier."],
  ])(
    "warns that %i consent(s) may need renewing",
    async (consents, opening) => {
      state.consentsBeforeKey = consents;
      render(<WhatsAppCredentialsForm credentials={SAVED} onSaved={vi.fn()} />);
      expect(screen.queryByRole("alert")).toBeNull();
      await saveNewKey();
      expect(screen.getByRole("alert").textContent).toBe(
        `${opening} If this key belongs to a different NMS project than before, they may not get alerts. To fix that, WhatsApp must first be on for the organisation; then each of them turns their alerts off and on again in Settings → Notifications.`,
      );
    },
  );

  it.each([[0], [undefined]])(
    "shows no warning when the API answers %s",
    async (consents) => {
      state.consentsBeforeKey = consents;
      render(<WhatsAppCredentialsForm credentials={SAVED} onSaved={vi.fn()} />);
      await saveNewKey();
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  it("drops the warning when the credentials are then removed", async () => {
    state.consentsBeforeKey = 3;
    render(<WhatsAppCredentialsForm credentials={SAVED} onSaved={vi.fn()} />);
    await saveNewKey();
    expect(screen.getByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Remove key and settings" }),
    );
    expect(await screen.findByText(/^Removed\./)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

/** The same texts, each wrapped in brackets, so a text still written in the code stands out. */
function bracketed(texts: object): object {
  return Object.fromEntries(
    Object.entries(texts).map(([key, text]) => [
      key,
      typeof text === "string" ? `[${text}]` : bracketed(text as object),
    ]),
  );
}

/** Every text a person reads or hears in the form that does not come from the translations. */
function untranslated(form: HTMLElement): string[] {
  const found: string[] = [];
  const walker = document.createTreeWalker(form, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) found.push(walker.currentNode.textContent ?? "");
  for (const el of [form, ...form.querySelectorAll("*")]) {
    for (const name of ["aria-label", "placeholder", "title", "alt"]) {
      const value = el.getAttribute(name);
      if (value) found.push(value);
    }
  }
  return found.filter((text) => text.trim() && !/^\[.*\]$/s.test(text));
}

describe("WhatsAppCredentialsForm in another language (#1412)", () => {
  beforeEach(async () => {
    i18n.addResourceBundle("de", "common", {
      whatsappSettings: bracketed(en.whatsappSettings),
    });
    await i18n.changeLanguage("de");
  });

  afterEach(async () => {
    cleanup();
    await i18n.changeLanguage("en");
    i18n.removeResourceBundle("de", "common");
  });

  it("has no English text left in the code, before and after a key is saved", async () => {
    render(<WhatsAppCredentialsForm credentials={null} onSaved={vi.fn()} />);
    expect(untranslated(screen.getByRole("form"))).toEqual([]);
    cleanup();

    render(<WhatsAppCredentialsForm credentials={SAVED} onSaved={vi.fn()} />);
    const form = screen.getByRole("form");
    expect(untranslated(form)).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "[Save changes]" }));
    expect(await screen.findByText("[Saved.]")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "[Remove…]" }));
    expect(untranslated(form)).toEqual([]);
    fireEvent.click(
      screen.getByRole("button", { name: "[Remove key and settings]" }),
    );
    expect(
      await screen.findByText(
        "[Removed. WhatsApp is off for the organisation.]",
      ),
    ).toBeTruthy();
  });
});

describe("WhatsAppCredentialsForm template hint (#1412)", () => {
  it("still shows the {{1}} and {{2}} placeholders as they are", () => {
    render(<WhatsAppCredentialsForm credentials={null} onSaved={vi.fn()} />);
    expect(
      screen.getByText(
        "The approved template for each alert. Leave the name blank to not send that alert. Values fill {{1}}, {{2}}… in order.",
      ),
    ).toBeTruthy();
  });
});
