/**
 * How long connectorOutboundQueue keeps retrying, worked out from the options the queue is built with
 * and BullMQ's own backoff (#1626). BullMQ's Queue and Redis are replaced, so nothing connects.
 */
import { Backoffs, type BackoffOptions, type MinimalJob } from "bullmq";
import { describe, it, expect, vi } from "vitest";
import "./queues.js";

const { built } = vi.hoisted(() => ({
  built: new Map<string, unknown>(),
}));

vi.mock("@platform/telemetry", () => ({
  Queue: class {
    constructor(name: string, opts: unknown) {
      built.set(name, opts);
    }
  },
}));

vi.mock("ioredis", () => ({ default: class {} }));

vi.mock("@platform/config", () => ({
  env: { REDIS_URL: "redis://localhost:6379" },
}));

describe("connectorOutboundQueue", () => {
  it("waits about 25.6 hours in total before a delivery is given up", async () => {
    const { attempts, backoff } = (
      built.get("connector-outbound") as {
        defaultJobOptions: { attempts: number; backoff: BackoffOptions };
      }
    ).defaultJobOptions;

    let totalMs = 0;
    // The last failed attempt has no wait after it, so there is one wait fewer than attempts.
    for (let failed = 1; failed < attempts; failed++) {
      totalMs +=
        (await Backoffs.calculate(
          backoff,
          failed,
          new Error("down"),
          {} as MinimalJob,
        )) ?? 0;
    }

    expect(totalMs).toBe(92_115_000);
    expect(totalMs / 3_600_000).toBeCloseTo(25.6, 1);
  });
});
