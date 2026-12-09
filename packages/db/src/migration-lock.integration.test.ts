import { describe, it, expect, afterAll } from "vitest";
import postgres from "postgres";
import { withMigrationLock } from "./migration-lock.js";

// Real Postgres, one connection per runner as run-migrations.ts has. Runs wherever DATABASE_URL is
// set (CI's test job has a Postgres service); skipped without it.
const url = process.env["DATABASE_URL"];

describe.skipIf(!url)("the migration lock on a real database (#1311)", () => {
  const clients: postgres.Sql[] = [];
  const connect = (): postgres.Sql => {
    const c = postgres(url as string, { max: 1, prepare: false });
    clients.push(c);
    return c;
  };
  afterAll(async () => {
    await Promise.all(clients.map((c) => c.end({ timeout: 1 })));
  });

  it("makes a second runner wait until the first has finished", async () => {
    const first = connect();
    const second = connect();
    const events: string[] = [];
    let releaseFirst: () => void = () => undefined;
    const firstMayFinish = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const a = withMigrationLock(first, async () => {
      events.push("first start");
      await firstMayFinish;
      events.push("first end");
    });
    // Let the first take the lock before the second asks.
    await new Promise((r) => setTimeout(r, 150));
    const b = withMigrationLock(
      second,
      async () => {
        events.push("second start");
      },
      { pollMs: 25 },
    );
    await new Promise((r) => setTimeout(r, 300));
    expect(events).toEqual(["first start"]);

    releaseFirst();
    await Promise.all([a, b]);
    expect(events).toEqual(["first start", "first end", "second start"]);
  });

  it("is free again after a run, whether it succeeded or threw", async () => {
    const c = connect();
    await withMigrationLock(c, () => Promise.resolve());
    await expect(
      withMigrationLock(c, () => Promise.reject(new Error("failed run"))),
    ).rejects.toThrow("failed run");
    await expect(
      withMigrationLock(connect(), () => Promise.resolve("ran"), {
        timeoutMs: 500,
        pollMs: 25,
      }),
    ).resolves.toBe("ran");
  });
});
