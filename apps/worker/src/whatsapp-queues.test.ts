/**
 * ADR-025 Decision 4: the WhatsApp queues remove finished and failed jobs
 * after a while (as av-scan does), so alert data does not linger in Redis.
 * BullMQ and Redis are replaced: only the options each queue is built with
 * are read.
 */
import { describe, it, expect, vi } from "vitest";

const { built } = vi.hoisted(() => ({
  built: new Map<string, Record<string, unknown>>(),
}));

vi.mock("@platform/telemetry", () => ({
  Queue: class {
    constructor(name: string, opts: Record<string, unknown>) {
      built.set(name, opts);
    }
  },
}));

vi.mock("ioredis", () => ({ default: class {} }));

vi.mock("@platform/config", () => ({
  env: { REDIS_URL: "redis://localhost:6379" },
}));

await import("./queues.js");

describe("WhatsApp queues", () => {
  it.each([
    "notify-whatsapp",
    "notify-whatsapp-flush",
    "notify-whatsapp-summary",
  ])("%s removes finished jobs after 1h and failed ones after 7d", (name) => {
    const opts = built.get(name) as
      | { defaultJobOptions?: Record<string, unknown> }
      | undefined;
    expect(opts?.defaultJobOptions).toMatchObject({
      removeOnComplete: { age: 3_600 },
      removeOnFail: { age: 604_800 },
    });
  });

  it("notify-whatsapp-flush retries for longer than an outage of several minutes (#1409)", () => {
    const opts = built.get("notify-whatsapp-flush") as
      | { defaultJobOptions?: Record<string, unknown> }
      | undefined;
    expect(opts?.defaultJobOptions).toMatchObject({
      attempts: 10,
      backoff: { type: "custom" },
    });
  });
});
