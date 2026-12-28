import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const execute = vi.fn();
const ping = vi.fn();
const warn = vi.fn();

vi.mock("@platform/db", () => ({ db: { execute } }));
vi.mock("@platform/redis", () => ({ getRedis: () => ({ ping }) }));
vi.mock("@platform/logger", () => ({ logger: { warn } }));

async function load() {
  vi.resetModules();
  return (await import("./readiness.js")).isReady;
}

describe("isReady", () => {
  beforeEach(() => {
    execute.mockReset().mockResolvedValue([]);
    ping.mockReset().mockResolvedValue("PONG");
    warn.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is ready when Postgres and Redis both answer", async () => {
    const isReady = await load();
    await expect(isReady()).resolves.toBe(true);
  });

  it.each([
    ["postgres", execute],
    ["redis", ping],
  ])("is not ready when %s fails, and logs which", async (name, dep) => {
    dep.mockRejectedValue(new Error("down"));
    const isReady = await load();
    await expect(isReady()).resolves.toBe(false);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ dependency: name }),
      "Readiness probe failed",
    );
  });

  it("gives up on a dependency that never answers, without queueing more probes", async () => {
    vi.useFakeTimers();
    execute.mockReturnValue(new Promise(() => {}));
    const isReady = await load();
    const first = isReady();
    const second = isReady();
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(first).resolves.toBe(false);
    await expect(second).resolves.toBe(false);
    const third = isReady();
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(third).resolves.toBe(false);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("probes again once the previous probe has settled", async () => {
    execute.mockRejectedValueOnce(new Error("down"));
    const isReady = await load();
    await expect(isReady()).resolves.toBe(false);
    await expect(isReady()).resolves.toBe(true);
    expect(execute).toHaveBeenCalledTimes(2);
  });
});
