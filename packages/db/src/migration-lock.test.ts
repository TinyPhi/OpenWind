import { describe, it, expect, vi } from "vitest";
import {
  MIGRATION_LOCK_NAME,
  MigrationLockTimeoutError,
  withMigrationLock,
} from "./migration-lock.js";

/** A stand-in for the one-connection postgres client: answers try-lock from a queue and records unlocks. */
function fakeClient(answers: boolean[]): {
  client: never;
  unlocks: number;
  tries: number;
} {
  const state = { unlocks: 0, tries: 0 };
  const queue = [...answers];
  const client = ((strings: TemplateStringsArray) => {
    const text = strings.join("?");
    if (text.includes("pg_try_advisory_lock")) {
      state.tries++;
      return Promise.resolve([{ locked: queue.shift() ?? false }]);
    }
    if (text.includes("pg_advisory_unlock")) {
      state.unlocks++;
      return Promise.resolve([{}]);
    }
    return Promise.reject(new Error(`unexpected query: ${text}`));
  }) as never;
  return Object.assign(state, { client });
}

describe("withMigrationLock (#1311)", () => {
  it("names a fixed lock", () => {
    expect(MIGRATION_LOCK_NAME).toBe("openwind:run-migrations");
  });

  it("runs straight away when nobody holds the lock, and releases it", async () => {
    const c = fakeClient([true]);
    const fn = vi.fn(() => Promise.resolve("done"));
    await expect(withMigrationLock(c.client, fn)).resolves.toBe("done");
    expect(fn).toHaveBeenCalledTimes(1);
    expect(c.tries).toBe(1);
    expect(c.unlocks).toBe(1);
  });

  it("waits while another run holds the lock, tells the operator, then runs", async () => {
    const c = fakeClient([false, false, true]);
    const log = vi.fn();
    const sleep = vi.fn(() => Promise.resolve());
    let clock = 0;
    const fn = vi.fn(() => Promise.resolve(1));
    await withMigrationLock(c.client, fn, {
      pollMs: 1000,
      log,
      sleep,
      now: () => (clock += 1000),
    });
    expect(c.tries).toBe(3);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).toContain("Another migration run");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("does not run the work, and says what to look at, when the lock is never released", async () => {
    const c = fakeClient([]);
    let clock = 0;
    const fn = vi.fn(() => Promise.resolve(1));
    const attempt = withMigrationLock(c.client, fn, {
      pollMs: 1000,
      timeoutMs: 5000,
      sleep: () => Promise.resolve(),
      now: () => (clock += 1000),
    });
    await expect(attempt).rejects.toBeInstanceOf(MigrationLockTimeoutError);
    await expect(attempt).rejects.toThrow(/pg_stat_activity/);
    expect(fn).not.toHaveBeenCalled();
    expect(c.unlocks).toBe(0);
  });

  it("releases the lock when the work throws, and passes the error on", async () => {
    const c = fakeClient([true]);
    await expect(
      withMigrationLock(c.client, () => Promise.reject(new Error("boom"))),
    ).rejects.toThrow("boom");
    expect(c.unlocks).toBe(1);
  });
});
