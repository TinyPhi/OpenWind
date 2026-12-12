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

export interface RescanResult {
  /** Files moved to `pending` with a scan job queued. */
  queued: number;
  /** Files left `unscanned` because their job could not be queued. */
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
 * Each file goes `unscanned` -> `pending` and then gets its job. The hourly cleanup deletes a `pending` file
 * whose `updated_at` is more than 24 hours old, and this stamps `updated_at`, so a file uploaded long ago has
 * a full 24 hours to be scanned. With no job it would still be deleted then, so a job that cannot be queued
 * puts the file back to `unscanned`. Never set these files to `pending` by hand for the same reason.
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
  try {
    for (const file of candidates) {
      // Checked only here, between files: a stop never lands between a file's move to `pending` and its job.
      if (opts.signal?.aborted) break;
      // Only a file that is still `unscanned` moves: another run, or the file's deletion, wins a race.
      const moved = await inTenant((tx) =>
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
      if (moved.length === 0) continue;
      try {
        await queue.add(
          "scan",
          { fileId: file.id, tenantId, storageKey: file.storageKey },
          {
            // Not the upload's `av-scan-<id>`: BullMQ keeps finished jobs for a while and `add` with a
            // retained id queues nothing, which would leave this file `pending` with no job.
            jobId: `av-rescan-${file.id}-${Date.now()}`,
            attempts: 5,
            backoff: { type: "exponential", delay: 1000 },
            removeOnComplete: { age: 3600 },
            removeOnFail: { age: 604800 },
          },
        );
        queued += 1;
      } catch (err) {
        failed += 1;
        logger.error(
          { err, tenantId, fileId: file.id },
          "files: could not queue a rescan; the file goes back to unscanned",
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
        );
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
