/**
 * file-cleanup.ts
 *
 * Recurring BullMQ job (every hour) that purges stale pending files:
 *  - Files with scan_status = 'pending' and updated_at < now() - 24h
 *  - Claims each one (pending -> deleted) before touching its bytes
 *  - Deletes the on-disk file, then the row, only once the bytes are gone
 *
 * Quota is implicit — it's the aggregate of active file rows, and `deleted` rows are not
 * counted, so the claim releases the used bytes at once.
 *
 * This handles the case where a client initiates an upload but never completes
 * it (client crash, network error, tab closed).
 */

import { Worker, Queue } from "@platform/telemetry";
import fsp from "node:fs/promises";
import { lt, eq, and, or } from "drizzle-orm";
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

async function cleanupTenant(
  tenantId: string,
  cutoff: Date,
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
      .limit(BATCH_LIMIT),
  );

  let purged = 0;
  let errors = 0;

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
// abandoned would delete files that were never scanned, so the tenant is left alone while it is not active.
// This defers the deletion, it does not prevent it: nothing re-queues those scans on reactivation (#1361).
async function cleanupActiveTenant(
  tenantId: string,
  cutoff: Date,
): Promise<{ purged: number; errors: number }> {
  if (!(await isTenantActive(tenantId))) {
    logger.info(
      { tenantId },
      "file-cleanup: tenant is not active — skipped, its files are left as they are",
    );
    return { purged: 0, errors: 0 };
  }
  return cleanupTenant(tenantId, cutoff);
}

// Per-tenant under withTenantContext (issue #1078): the worker runs as app_user, so a
// context-free cross-tenant query is filtered to zero rows (or errors) by RLS.
export async function runCleanup(): Promise<void> {
  const cutoff = new Date(Date.now() - STALE_AFTER_HOURS * 60 * 60 * 1000);
  const sweepTenants = await listSweepTenants();
  const { results, failedTenantIds } = await forEachTenant(
    "file-cleanup",
    sweepTenants.map((t) => t.id),
    (tenantId) => cleanupActiveTenant(tenantId, cutoff),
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
