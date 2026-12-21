import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  waitFor,
  fireEvent,
  cleanup,
} from "@testing-library/react";

/**
 * Settings → Notifications (admin): the organisation's WhatsApp provider key
 * (write-only), sender number and template mapping (ADR-025 Decision 6).
 */

const state = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; body: unknown }>,
  fail: null as string | null,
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
        "After you remove the key, OpenWind can no longer opt numbers out at NMS. Numbers already opted in stay opted in there until you opt them out in the NMS portal.",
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
