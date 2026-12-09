/**
 * One migration run at a time (issue #1311, from the review of #1281).
 *
 * The compose `migrate` service and `bootstrap` both run `run-migrations.ts`, so on a fresh setup two
 * runners can start together. Drizzle applies the pending files in one transaction, but two runners
 * that both see them as pending would both try to apply them: one fails with "relation already
 * exists" half way through its own transaction, and `syncModuleCatalog` and the reporting key sync
 * can interleave. A session-level advisory lock taken before anything else makes the second runner
 * wait for the first, then find nothing pending.
 *
 * The lock is tied to one connection, so the client must hold exactly one (`max: 1`, as
 * run-migrations.ts does); a pooled client could take the lock on one backend and run the work on
 * another. If that connection drops, Postgres releases the lock and the run fails with the drop.
 */
import type postgres from "postgres";

/** A fixed, documented key, so a runbook can name it: `SELECT * FROM pg_locks WHERE locktype = 'advisory'`. */
export const MIGRATION_LOCK_NAME = "openwind:run-migrations";

export type MigrationLockOptions = {
  /** How often to retry while another run holds the lock. */
  pollMs?: number;
  /** Give up and fail, naming the cause, after this long. A migration that is stuck should not hang a deploy. */
  timeoutMs?: number;
  /** Told once when the run has to wait, and then every ten seconds. */
  log?: (message: string) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

const DEFAULT_POLL_MS = 1_000;
/** A long first run (a big backfill) needs a longer wait for the second: set it per run, see run-migrations.ts. */
export const DEFAULT_TIMEOUT_MS = 10 * 60 * 1_000;

export class MigrationLockReleaseError extends Error {
  constructor(detail: string) {
    super(
      `The migration lock was not released (${detail}). The migrations themselves finished. If the connection goes through ` +
        `PgBouncer in transaction pooling mode, the lock stays on a pooled backend and every later run will wait: ` +
        `point MIGRATION_DATABASE_URL at Postgres directly, and clear a stuck lock with SELECT pg_terminate_backend(pid) ` +
        `FROM pg_locks WHERE locktype = 'advisory' AND granted.`,
    );
    this.name = "MigrationLockReleaseError";
  }
}

/**
 * The lock belongs to one connection, so a transaction-pooling proxy cannot be used: it can send the
 * lock and the unlock to different backends. PgBouncer's conventional port is refused, with the fix.
 */
export function assertDirectConnection(url: string): void {
  let port = "";
  try {
    port = new URL(url).port;
  } catch {
    return; // not a URL we can read; leave it to the driver to report
  }
  if (port === "6432") {
    throw new Error(
      "The migration connection is on port 6432 (PgBouncer). Migrations take a session advisory lock that a " +
        "transaction pooler cannot hold: set MIGRATION_DATABASE_URL to Postgres directly (port 5432).",
    );
  }
}

export class MigrationLockTimeoutError extends Error {
  constructor(waitedMs: number) {
    super(
      `Another migration run has held the migration lock for ${Math.round(waitedMs / 1000)} s. ` +
        `Wait for it to finish, or find it with: SELECT pid, query_start, left(query, 80) FROM pg_stat_activity ` +
        `WHERE pid IN (SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND granted).`,
    );
    this.name = "MigrationLockTimeoutError";
  }
}

async function tryLock(client: postgres.Sql): Promise<boolean> {
  const [row] = await client<{ locked: boolean }[]>`
    SELECT pg_try_advisory_lock(hashtextextended(${MIGRATION_LOCK_NAME}, 0)) AS locked`;
  return row?.locked === true;
}

/** Runs `fn` while holding the migration lock on `client`'s one connection. */
export async function withMigrationLock<T>(
  client: postgres.Sql,
  fn: () => Promise<T>,
  options: MigrationLockOptions = {},
): Promise<T> {
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const log = options.log ?? ((): void => undefined);
  const sleep =
    options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const now = options.now ?? Date.now;

  const started = now();
  let lastTold = -Infinity;
  while (!(await tryLock(client))) {
    const waited = now() - started;
    if (waited >= timeoutMs) throw new MigrationLockTimeoutError(waited);
    if (waited - lastTold >= 10_000) {
      log("Another migration run is in progress; waiting for it to finish.");
      lastTold = waited;
    }
    await sleep(pollMs);
  }
  let result: T;
  try {
    result = await fn();
  } catch (err) {
    await release(client, log).catch(() => undefined);
    throw err;
  }
  // The run succeeded; a lock that could not be released is reported, because it would make every
  // later run wait (a pooled connection, #1311) rather than failing quietly.
  await release(client, log);
  return result;
}

async function release(
  client: postgres.Sql,
  log: (message: string) => void,
): Promise<void> {
  try {
    const [row] = await client<{ unlocked: boolean }[]>`
      SELECT pg_advisory_unlock(hashtextextended(${MIGRATION_LOCK_NAME}, 0)) AS unlocked`;
    if (row?.unlocked !== true) {
      const message =
        "pg_advisory_unlock reported the lock was not held on this connection";
      log(message);
      throw new MigrationLockReleaseError(message);
    }
  } catch (err) {
    if (err instanceof MigrationLockReleaseError) throw err;
    const message = `unlocking failed: ${err instanceof Error ? err.message : String(err)}`;
    log(message);
    throw new MigrationLockReleaseError(message);
  }
}
