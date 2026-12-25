/**
 * ADR-009: the connector outbound queue keeps retrying a down endpoint for about 25.6 hours (the ~27 hour
 * research reference). BullMQ and Redis are replaced: only the options the queue is built with are read, and
 * the total wait is computed from them, so the figure cannot drift from the comment again (#1626).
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

describe("connector outbound queue", () => {
  it("retries a down endpoint for about 25.6 hours in total", () => {
    const opts = built.get("connector-outbound") as
      | {
          defaultJobOptions?: {
            attempts?: number;
            backoff?: { type?: string; delay?: number };
          };
        }
      | undefined;
    const attempts = opts?.defaultJobOptions?.attempts ?? 0;
    const backoff = opts?.defaultJobOptions?.backoff;
    expect(backoff?.type).toBe("exponential");

    // N attempts have N - 1 waits, and BullMQ waits delay * 2^(n - 1) before retry n.
    let totalMs = 0;
    for (let retry = 1; retry < attempts; retry++) {
      totalMs += (backoff?.delay ?? 0) * 2 ** (retry - 1);
    }
    const hours = totalMs / 3_600_000;
    expect(hours).toBeGreaterThan(25.5);
    expect(hours).toBeLessThan(25.7);
  });
});
