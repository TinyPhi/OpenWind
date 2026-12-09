import { describe, it, expect, vi } from "vitest";
import {
  MIGRATION_LOCK_NAME,
  MigrationLockReleaseError,
  MigrationLockTimeoutError,
  assertDirectConnection,
  withMigrationLock,
} from "./migration-lock.js";

/** A stand-in for the one-connection postgres client: answers try-lock from a queue and records unlocks. */
function fakeClient(
  answers: boolean[],
  unlock: "ok" | "not-held" | "error" = "ok",
): {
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
      if (unlock === "error")
        return Promise.reject(new Error("connection reset"));
      return Promise.resolve([{ unlocked: unlock === "ok" }]);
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

  it("fails loudly when the lock was not held at release, because every later run would wait (G2, S1)", async () => {
    const c = fakeClient([true], "not-held");
    const log = vi.fn();
    const fn = vi.fn(() => Promise.resolve("done"));
    const attempt = withMigrationLock(c.client, fn, { log });
    await expect(attempt).rejects.toBeInstanceOf(MigrationLockReleaseError);
    await expect(attempt).rejects.toThrow(/PgBouncer/);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(log.mock.calls.map((x) => String(x[0])).join(" ")).toContain(
      "not held on this connection",
    );
  });

  it("reports an unlock that errors instead of swallowing it (S1)", async () => {
    const c = fakeClient([true], "error");
    const log = vi.fn();
    await expect(
      withMigrationLock(c.client, () => Promise.resolve(1), { log }),
    ).rejects.toBeInstanceOf(MigrationLockReleaseError);
    expect(log.mock.calls.map((x) => String(x[0])).join(" ")).toContain(
      "connection reset",
    );
  });

  it("keeps the migration's own error when it failed and the unlock also failed", async () => {
    const c = fakeClient([true], "not-held");
    const log = vi.fn();
    await expect(
      withMigrationLock(c.client, () => Promise.reject(new Error("boom")), {
        log,
      }),
    ).rejects.toThrow("boom");
    expect(log).toHaveBeenCalled();
  });

  describe("assertDirectConnection (G2)", () => {
    it("refuses PgBouncer's port and says how to fix it", () => {
      expect(() =>
        assertDirectConnection(
          "postgresql://app_user:x@localhost:6432/platform",
        ),
      ).toThrow(/MIGRATION_DATABASE_URL/);
    });

    it("accepts a direct Postgres URL, a URL with no port, and one it cannot parse", () => {
      for (const url of [
        "postgresql://migration_user:x@localhost:5432/platform",
        "postgres://migration_user:x@postgres/platform",
        "not a url",
      ]) {
        expect(() => assertDirectConnection(url), url).not.toThrow();
      }
    });
  });
});
