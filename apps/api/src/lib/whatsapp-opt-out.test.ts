import { describe, it, expect, vi, beforeEach } from "vitest";
import type * as NotificationsModule from "@platform/notifications";

const { state, nms, log } = vi.hoisted(() => ({
  state: { available: true },
  nms: { optOut: vi.fn() },
  log: { warn: vi.fn() },
}));

vi.mock("@platform/logger", () => ({ logger: log }));

vi.mock("@platform/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof NotificationsModule>();
  return {
    ...actual,
    getNmsWhatsAppClient: () => (state.available ? nms : null),
  };
});

const { NmsError } = await import("@platform/notifications");
const { optOutWhatsAppNumber } = await import("./whatsapp-opt-out.js");

const TENANT = "11111111-1111-4111-8111-111111111111";
const PHONE = "+919876543210";

beforeEach(() => {
  state.available = true;
  nms.optOut.mockReset().mockResolvedValue(undefined);
  log.warn.mockReset();
});

describe("optOutWhatsAppNumber", () => {
  it("opts the number out at NMS", async () => {
    await optOutWhatsAppNumber(TENANT, PHONE, { userId: "u", reason: "x" });
    expect(nms.optOut).toHaveBeenCalledWith(PHONE);
  });

  it("does nothing when WhatsApp is not set up", async () => {
    state.available = false;
    await optOutWhatsAppNumber(TENANT, PHONE, { userId: "u", reason: "x" });
    expect(nms.optOut).not.toHaveBeenCalled();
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
