import { Queue } from "@platform/telemetry";
import type { Redis } from "ioredis";
import { and, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@platform/db";
import { files, isTenantActive } from "@platform/db";
import { env } from "@platform/config";
import { logger } from "@platform/logger";
import { FileError } from "./errors.js";

const AV_SCAN_QUEUE = "av-scan";
export const DEFAULT_RESCAN_LIMIT = 500;
export const MAX_RESCAN_LIMIT = 5000;
/**
 * A rescan job waits this long before it can run. The job is queued BEFORE its file moves to `pending`, so the
 * delay is what makes that order safe: the job must not run while the file is still `unscanned`, because the
 * worker records a verdict only for a `pending` file and would drop it.
 */
export const RESCAN_JOB_DELAY_MS = 120_000;

export interface RescanResult {
  /** Files moved to `pending` with a scan job queued. */
  queued: number;
  /** Files left `unscanned` because their job or their move could not be done. */
  failed: number;
  /** Files of the tenant still `unscanned` after this run. */
  remaining: number;
}

/**
 * Queues a scan for a tenant's `unscanned` files (#1353): files stored while SKIP_AV_SCAN was true, which
 * a server that scans refuses to serve. Nothing else can scan them, because a scan is queued only at upload.
 *
 * Refused while SKIP_AV_SCAN is true: the files are served anyway, and a queue with no scanner behind it
 * would turn them into `scan_failed`.
 *
 * Refused for a tenant that is not active: the worker skips its scan jobs without changing the file's status.
 *
 * Each file gets its job first, delayed by RESCAN_JOB_DELAY_MS, and is then moved `unscanned` -> `pending`. The
 * hourly cleanup deletes a `pending` file whose `updated_at` is more than 24 hours old, so a `pending` file with
 * no job is lost. In this order a process killed between the two steps (SIGKILL, out of memory, a reboot) leaves an
 * `unscanned` file: the next run selects it again, and the orphaned job finds the file not `pending`, records
 * nothing and ends. The move stamps `updated_at`, so a file uploaded long ago has a full 24 hours to be scanned.
 * Never set these files to `pending` by hand for the same reason.
 *
 * A database stall can delay the move to `pending` by more than RESCAN_JOB_DELAY_MS, so the first job may already
 * have run (and its verdict been dropped) by the time the file is `pending`. When the move finishes after that
 * delay, a second job is queued at once. A duplicate scan is harmless: a verdict lands only on a `pending` file.
 * What stays open is a kill in the moments between that move and the second job, after a stall that long.
 */
export async function requeueUnscannedFiles(
  db: DbOrTx,
  redis: Redis,
  tenantId: string,
  opts: { limit?: number; signal?: AbortSignal } = {},
): Promise<RescanResult> {
  if (env.SKIP_AV_SCAN) {
    throw new FileError("SCAN_DISABLED", { tenantId });
  }
  // The scan job returns without a status change for a tenant that is not active, which would leave
  // every file `pending` with no job for the hourly cleanup to delete.
  if (!(await isTenantActive(tenantId))) {
    throw new FileError("TENANT_INACTIVE", { tenantId });
  }
  const limit = Math.min(
    Math.max(1, Math.trunc(opts.limit ?? DEFAULT_RESCAN_LIMIT)),
    MAX_RESCAN_LIMIT,
  );

  const inTenant = async <T>(
    work: (
      tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
    ) => Promise<T>,
  ): Promise<T> =>
    db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT set_config('app.tenant_id', ${tenantId}, true)`,
      );
      return work(tx);
    });

  const candidates = await inTenant((tx) =>
    tx
      .select({ id: files.id, storageKey: files.storageKey })
      .from(files)
      .where(
        and(eq(files.tenantId, tenantId), eq(files.scanStatus, "unscanned")),
      )
      .orderBy(files.createdAt)
      .limit(limit),
  );

  const queue = new Queue<{
    fileId: string;
    tenantId: string;
    storageKey: string;
  }>(AV_SCAN_QUEUE, { connection: redis });
  let queued = 0;
  let failed = 0;
  const scanJobOptions = {
    attempts: 5,
    backoff: { type: "exponential" as const, delay: 1000 },
    removeOnComplete: { age: 3600 },
    removeOnFail: { age: 604800 },
  };
  try {
    for (const file of candidates) {
      // Checked only here, between files: a stop never lands between a file's job and its move to `pending`.
      if (opts.signal?.aborted) break;
      const data = { fileId: file.id, tenantId, storageKey: file.storageKey };

      // The job first, delayed (see the function comment): a kill after this line leaves an `unscanned` file for the
      // next run, never a `pending` file with no job. Not the upload's `av-scan-<id>` as the id: BullMQ keeps
      // finished jobs for a while and `add` with a retained id queues nothing.
      const addedAt = Date.now();
      let job: Awaited<ReturnType<typeof queue.add>>;
      try {
        job = await queue.add("scan", data, {
          ...scanJobOptions,
          jobId: `av-rescan-${file.id}-${addedAt}`,
          delay: RESCAN_JOB_DELAY_MS,
        });
      } catch (err) {
        failed += 1;
        logger.error(
          { err, tenantId, fileId: file.id },
          "files: could not queue a rescan; the file stays unscanned",
        );
        continue;
      }

      // Only a file that is still `unscanned` moves: another run, or the file's deletion, wins a race. When it does not
      // move, or the move fails, the queued job has nothing to do: remove it (best-effort; a job that runs anyway
      // finds a file that is not `pending` and records nothing).
      let moved: { id: string }[];
      try {
        moved = await inTenant((tx) =>
          tx
            .update(files)
            .set({ scanStatus: "pending", updatedAt: new Date() })
            .where(
              and(
                eq(files.id, file.id),
                eq(files.tenantId, tenantId),
                eq(files.scanStatus, "unscanned"),
              ),
            )
            .returning({ id: files.id }),
        );
      } catch (err) {
        failed += 1;
        logger.error(
          { err, tenantId, fileId: file.id },
          "files: could not move a file to pending; it stays unscanned and its queued scan is removed",
        );
        await job.remove().catch(() => undefined);
        continue;
      }
      if (moved.length === 0) {
        await job.remove().catch(() => undefined);
        continue;
      }
      queued += 1;

      // The move was slow enough for the delayed job to have run already, with its verdict dropped because the file
      // was not `pending` yet: queue a second job now. A duplicate scan is harmless.
      if (Date.now() - addedAt >= RESCAN_JOB_DELAY_MS) {
        try {
          await queue.add("scan", data, {
            ...scanJobOptions,
            jobId: `av-rescan-${file.id}-${Date.now()}-late`,
          });
        } catch (err) {
          failed += 1;
          queued -= 1;
          logger.error(
            { err, tenantId, fileId: file.id },
            "files: the move to pending took longer than the scan's delay and the second scan could not be queued; the file goes back to unscanned",
          );
          await inTenant((tx) =>
            tx
              .update(files)
              .set({ scanStatus: "unscanned", updatedAt: new Date() })
              .where(
                and(
                  eq(files.id, file.id),
                  eq(files.tenantId, tenantId),
                  eq(files.scanStatus, "pending"),
                ),
              ),
          ).catch(() => undefined);
        }
      }
    }
  } finally {
    await queue.close();
  }

  const [left] = await inTenant((tx) =>
    tx
      .select({ n: sql<number>`count(*)::int` })
      .from(files)
      .where(
        and(eq(files.tenantId, tenantId), eq(files.scanStatus, "unscanned")),
      ),
  );
  logger.info(
    { tenantId, queued, failed, remaining: left?.n ?? 0 },
    "files: rescan of unscanned files queued",
  );
  return { queued, failed, remaining: left?.n ?? 0 };
}
