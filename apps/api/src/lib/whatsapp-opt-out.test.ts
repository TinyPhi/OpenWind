import { describe, it, expect, vi, beforeEach } from "vitest";
import type * as NotificationsModule from "@platform/notifications";

const { state, nms, log } = vi.hoisted(() => ({
  state: { available: true, unreadable: false },
  nms: { optOut: vi.fn() },
  log: { warn: vi.fn() },
}));

vi.mock("@platform/logger", () => ({ logger: log }));

vi.mock("@platform/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof NotificationsModule>();
  return {
    ...actual,
    // The organisation's own key; null = off on the server or no key saved.
    loadWhatsAppSender: (tenantId: string) =>
      state.unreadable
        ? Promise.reject(new Error(`transit unavailable for ${tenantId}`))
        : Promise.resolve(
            state.available ? { client: nms, templates: {} } : null,
          ),
  };
});

const { NmsError } = await import("@platform/notifications");
const { optOutWhatsAppNumber } = await import("./whatsapp-opt-out.js");

const TENANT = "11111111-1111-4111-8111-111111111111";
const PHONE = "+919876543210";

beforeEach(() => {
  state.available = true;
  state.unreadable = false;
  nms.optOut.mockReset().mockResolvedValue(undefined);
  log.warn.mockReset();
});

describe("optOutWhatsAppNumber", () => {
  it("opts the number out at NMS", async () => {
    await optOutWhatsAppNumber(TENANT, PHONE, { userId: "u", reason: "x" });
    expect(nms.optOut).toHaveBeenCalledWith(PHONE);
  });

  it("does nothing at NMS when WhatsApp is not set up", async () => {
    state.available = false;
    await optOutWhatsAppNumber(TENANT, PHONE, { userId: "u", reason: "x" });
    expect(nms.optOut).not.toHaveBeenCalled();
  });

  it("logs the skipped opt-out with the reason and the masked number only (ADR-025 Decision 5)", async () => {
    state.available = false;
    await optOutWhatsAppNumber(TENANT, PHONE, {
      userId: "u",
      reason: "erased",
    });
    expect(log.warn).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(log.warn.mock.calls[0]);
    expect(logged).toContain("+91******3210");
    expect(logged).toContain("erased");
    expect(logged).toContain("no_sender");
    expect(logged).not.toContain(PHONE);
  });

  it("never throws when the organisation's key cannot be read", async () => {
    state.unreadable = true;
    await expect(
      optOutWhatsAppNumber(TENANT, PHONE, { userId: "u", reason: "erased" }),
    ).resolves.toBeUndefined();
    expect(nms.optOut).not.toHaveBeenCalled();
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain(PHONE);
  });

  it("never throws, and logs only the masked number", async () => {
    nms.optOut.mockRejectedValue(new NmsError("UPSTREAM", 503));
    await expect(
      optOutWhatsAppNumber(TENANT, PHONE, { userId: "u", reason: "erased" }),
    ).resolves.toBeUndefined();
    expect(log.warn).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(log.warn.mock.calls[0]);
    expect(logged).toContain("+91******3210");
    expect(logged).not.toContain(PHONE);
  });
});
