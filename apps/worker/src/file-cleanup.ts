/**
 * file-cleanup.ts
 *
 * Recurring BullMQ job (every hour) that purges stale pending files:
 *  - Files with scan_status = 'pending' and updated_at < now() - 24h
 *  - Claims each one (pending -> deleted) before touching its bytes
 *  - Deletes the on-disk file, then the row, only once the bytes are gone
 *  - Oldest first, and a row whose bytes cannot be deleted goes to the back of the queue, so files that can never
 *    be deleted (wrong ownership, a read-only mount) cannot fill every batch and block newer deletions
 *  - Does nothing when the files' storage root is missing, so an unmounted volume cannot make it delete rows whose
 *    bytes are still on the real volume
 *  - A tenant that is not active has its stale pending files set aside as `unscanned`, not deleted: nothing scans
 *    them while it is inactive, and `files:rescan` scans them after it is reactivated (#1361)
 *
 * Quota is implicit — it's the aggregate of active file rows, and `deleted` rows are not
 * counted, so the claim releases the used bytes at once.
 *
 * This handles the case where a client initiates an upload but never completes
 * it (client crash, network error, tab closed).
 */

import { Worker, Queue } from "@platform/telemetry";
import fsp from "node:fs/promises";
import { lt, eq, and, or, asc } from "drizzle-orm";
import { withTenantContext, files, isTenantActive } from "@platform/db";
import { logger } from "@platform/logger";
import { resolveStoragePath } from "@platform/files";
import { connection } from "./queues.js";
import { listSweepTenants, forEachTenant } from "./tenant-sweep.js";

const STALE_AFTER_HOURS = 24;
const QUEUE_NAME = "file-cleanup";
/** Max rows per cleanup run — prevents unbounded memory usage. */
const BATCH_LIMIT = 500;

// ── Cleanup processor ─────────────────────────────────────────────────────────

function isNotFound(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    err.code === "ENOENT"
  );
}

/**
 * Whether the files' storage root is there, asked once per run and only when there is something to delete (a
 * fresh install with no uploads has no root yet and nothing to purge). A missing root means the volume is not
 * mounted: every unlink would then answer "not found", which is treated as success, so the rows would be deleted
 * while the bytes sit untouched on the real volume. It cannot tell an empty mount point from the right volume, only
 * a root that is not there at all.
 */
function makeStorageCheck(): () => Promise<boolean> {
  let result: Promise<boolean> | undefined;
  return () => {
    result ??= fsp.stat(resolveStoragePath("")).then(
      (s) => s.isDirectory(),
      () => false,
    );
    return result;
  };
}

async function cleanupTenant(
  tenantId: string,
  cutoff: Date,
  storageAvailable: () => Promise<boolean>,
): Promise<{ purged: number; errors: number }> {
  // Two categories of files to clean up in one query:
  //  1. scan_status = 'pending' AND updated_at < cutoff
  //     → abandoned uploads (client never called confirmUpload)
  //     updated_at, not created_at: files:rescan moves an old `unscanned` file to `pending`
  //     and stamps updated_at, and its upload time says nothing about when the scan was queued.
  //  2. scan_status = 'deleted'
  //     → soft-deleted files whose on-disk deletion failed at delete-time;
  //        deleteFile() logged and deferred them here.
  const staleFiles = await withTenantContext(tenantId, (tx) =>
    tx
      .select({
        id: files.id,
        storageKey: files.storageKey,
        scanStatus: files.scanStatus,
      })
      .from(files)
      .where(
        and(
          eq(files.tenantId, tenantId),
          or(
            and(eq(files.scanStatus, "pending"), lt(files.updatedAt, cutoff)),
            eq(files.scanStatus, "deleted"),
          ),
        ),
      )
      // Oldest first. A row that fails is touched (below), so it moves to the back instead of being selected first
      // every hour.
      .orderBy(asc(files.updatedAt))
      .limit(BATCH_LIMIT),
  );

  let purged = 0;
  let errors = 0;

  if (staleFiles.length > 0 && !(await storageAvailable())) {
    logger.error(
      { tenantId, files: staleFiles.length },
      "file-cleanup: the storage root is missing (is the files volume mounted?) — nothing claimed or deleted",
    );
    return { purged: 0, errors: 1 };
  }

  for (const file of staleFiles) {
    try {
      // The select above is a snapshot: the scan worker may have marked this file `clean`, or
      // files:rescan may have re-queued it, since. Claim the row first, and only if it is still
      // pending and stale, so the bytes of a file that just passed its scan are never touched.
      if (file.scanStatus === "pending") {
        const claimed = await withTenantContext(tenantId, (tx) =>
          tx
            .update(files)
            .set({ scanStatus: "deleted", updatedAt: new Date() })
            .where(
              and(
                eq(files.id, file.id),
                eq(files.tenantId, tenantId),
                eq(files.scanStatus, "pending"),
                lt(files.updatedAt, cutoff),
              ),
            )
            .returning({ id: files.id }),
        );
        if (claimed.length === 0) {
          logger.info(
            { tenantId, fileId: file.id },
            "file-cleanup: file changed since it was selected — left alone",
          );
          continue;
        }
      }

      // The bytes go before the row. A failed unlink leaves the row `deleted`, which the next
      // run selects again, so a retry is never lost. A file that is already gone is success.
      try {
        await fsp.unlink(resolveStoragePath(file.storageKey));
      } catch (diskErr) {
        if (!isNotFound(diskErr)) {
          errors++;
          logger.warn(
            { tenantId, fileId: file.id, err: String(diskErr) },
            "file-cleanup: on-disk deletion failed — row kept, will retry next run",
          );
          // To the back of the queue: the next batch reaches the files behind it first.
          try {
            await withTenantContext(tenantId, (tx) =>
              tx
                .update(files)
                .set({ updatedAt: new Date() })
                .where(
                  and(
                    eq(files.id, file.id),
                    eq(files.tenantId, tenantId),
                    eq(files.scanStatus, "deleted"),
                  ),
                ),
            );
          } catch (bumpErr) {
            logger.warn(
              { tenantId, fileId: file.id, err: String(bumpErr) },
              "file-cleanup: could not move the failed file to the back of the queue",
            );
          }
          continue;
        }
      }

      await withTenantContext(tenantId, (tx) =>
        tx
          .delete(files)
          .where(
            and(
              eq(files.id, file.id),
              eq(files.tenantId, tenantId),
              eq(files.scanStatus, "deleted"),
            ),
          ),
      );

      purged++;
      logger.info(
        { tenantId, fileId: file.id, scanStatus: file.scanStatus },
        "file-cleanup: file purged",
      );
    } catch (err) {
      errors++;
      logger.error(
        { tenantId, fileId: file.id, err: String(err) },
        "file-cleanup: failed to purge file",
      );
    }
  }

  return { purged, errors };
}

// The scan worker returns without a status change for a tenant that is deactivated, trial-expired or
// missing, so that tenant's uploads stay `pending` with nothing left to scan them. Deleting them as
// abandoned would delete files that were never scanned. Skipping the tenant only postponed that (nothing
// re-queues those scans on reactivation), so its stale pending files are set aside as `unscanned` instead:
// the state that already means "needs a scan", which `files:rescan` handles, and which this job never deletes (#1361).
async function cleanupActiveTenant(
  tenantId: string,
  cutoff: Date,
  storageAvailable: () => Promise<boolean>,
): Promise<{ purged: number; errors: number }> {
  if (!(await isTenantActive(tenantId))) {
    const setAside = await withTenantContext(tenantId, (tx) =>
      tx
        .update(files)
        .set({ scanStatus: "unscanned", updatedAt: new Date() })
        .where(
          and(
            eq(files.tenantId, tenantId),
            eq(files.scanStatus, "pending"),
            lt(files.updatedAt, cutoff),
          ),
        )
        .returning({ id: files.id }),
    );
    logger.info(
      { tenantId, setAside: setAside.length },
      "file-cleanup: tenant is not active — its stale pending files were set aside as unscanned for files:rescan; nothing was deleted",
    );
    return { purged: 0, errors: 0 };
  }
  return cleanupTenant(tenantId, cutoff, storageAvailable);
}

// Per-tenant under withTenantContext (issue #1078): the worker runs as app_user, so a
// context-free cross-tenant query is filtered to zero rows (or errors) by RLS.
export async function runCleanup(): Promise<void> {
  const cutoff = new Date(Date.now() - STALE_AFTER_HOURS * 60 * 60 * 1000);
  const sweepTenants = await listSweepTenants();
  const storageAvailable = makeStorageCheck();
  const { results, failedTenantIds } = await forEachTenant(
    "file-cleanup",
    sweepTenants.map((t) => t.id),
    (tenantId) => cleanupActiveTenant(tenantId, cutoff, storageAvailable),
  );

  let purged = 0;
  let errors = 0;
  for (const result of results.values()) {
    purged += result.purged;
    errors += result.errors;
  }
  logger.info(
    {
      tenantCount: sweepTenants.length,
      purged,
      errors,
      failedTenants: failedTenantIds.length,
    },
    "file-cleanup: run complete",
  );
}

// ── BullMQ worker + recurring schedule ───────────────────────────────────────

export const fileCleanupWorker = new Worker(
  QUEUE_NAME,
  async () => {
    await runCleanup();
  },
  { connection },
);

fileCleanupWorker.on("failed", (_job, err) => {
  logger.error({ err: String(err) }, "file-cleanup: worker job failed");
});

/**
 * Schedule a recurring cleanup job (runs every hour).
 * Uses BullMQ's repeatable jobs so only one instance runs at a time even if
 * multiple worker processes are running.
 */
export async function scheduleFileCleanup(): Promise<void> {
  const queue = new Queue(QUEUE_NAME, { connection });
  await queue.add(
    "cleanup",
    {},
    {
      repeat: { pattern: "0 * * * *" }, // every hour on the hour
      jobId: "file-cleanup-recurring",
    },
  );
  await queue.close();
  logger.info({}, "file-cleanup: recurring job scheduled (every 1h)");
}

export async function stopFileCleanupWorker(): Promise<void> {
  await fileCleanupWorker.close();
}
