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
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1_000;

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
  try {
    return await fn();
  } finally {
    await client`SELECT pg_advisory_unlock(hashtextextended(${MIGRATION_LOCK_NAME}, 0))`.catch(
      () => undefined,
    );
  }
}
