import { describe, it, expect } from "vitest";
import {
  WHATSAPP_ALERTS_TTL_SECONDS,
  WHATSAPP_FLUSH_JOB_OPTIONS,
  WHATSAPP_FLUSH_MAX_WAIT_MS,
  whatsAppFlushBackoff,
} from "./whatsapp-flush-options.js";

const RETRIES = WHATSAPP_FLUSH_JOB_OPTIONS.attempts - 1;

/** Every wait of a job that fails on each attempt, in seconds. */
function waits(retryAfterMs?: number): number[] {
  return Array.from(
    { length: RETRIES },
    (_, i) => whatsAppFlushBackoff(i + 1, retryAfterMs) / 1000,
  );
}

const total = (values: number[]): number => values.reduce((a, b) => a + b, 0);

describe("whatsapp flush retry rules (#1409)", () => {
  it("wait 5 s, doubling up to 15 minutes, about 36 minutes in all", () => {
    expect(waits()).toEqual([5, 10, 20, 40, 80, 160, 320, 640, 900]);
    expect(total(waits())).toBe(2_175);
  });

  it("wait as long as NMS asked when that is longer than the usual wait", () => {
    expect(whatsAppFlushBackoff(1, 120_000)).toBe(120_000);
  });

  it("keep the usual wait when NMS asked for a shorter one", () => {
    expect(whatsAppFlushBackoff(5, 1_000)).toBe(80_000);
  });

  it("never wait longer than the cap, whatever NMS asks", () => {
    expect(whatsAppFlushBackoff(1, 86_400_000)).toBe(
      WHATSAPP_FLUSH_MAX_WAIT_MS,
    );
  });

  it("finish long before the collected alerts expire, even when every wait is the longest", () => {
    const longest = total(waits(WHATSAPP_FLUSH_MAX_WAIT_MS));
    expect(longest).toBe(8_100);
    expect(longest).toBeLessThan(WHATSAPP_ALERTS_TTL_SECONDS / 2);
  });
});
