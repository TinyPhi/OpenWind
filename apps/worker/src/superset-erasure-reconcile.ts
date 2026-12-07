/**
 * superset-erasure-reconcile.ts
 *
 * Repeatable BullMQ worker sweep (runs every 5 minutes) that reconciles unqueued or
 * dropped Superset erasures and reports the ones still open (#1138, #1141, #1212, #1217; ADR-019 Stage 2 blocker).
 *
 * Problem:
 * When DELETE /users/:userId commits in the API, it erases user data from the OpenWind DB. If the
 * subsequent enqueue to the `superset-erasure` queue fails (Redis transient error or a process
 * crash between commit and enqueue), the erasure job in Superset is never queued, and repeating
 * the API call fails with NOT_FOUND because the user is already gone. A tenant purge has the same gap.
 *
 * What it reads:
 * `superset_erasure_requests` (migration 0170), written in the same transaction as the platform
 * erasure and closed by the erasure worker when Superset has finished. It used to read
 * `admin_audit_log`, which the access-log retention sweep trims to 90 days, so an erasure open at
 * day 90 left the monitoring; the table is not touched by that sweep, so a request stays listed,
 * and its age keeps counting, until it is completed.
 *
 * Every 5 minutes, for every tenant (including tenants in their deletion grace period):
 * 1. If Superset itself reports Stage 2 off (a fresh, `ok` self-check) while this service is
 *    `cache-only`, the requests that were OPENED WHILE SUPERSET'S STATE WAS UNVERIFIED are closed and
 *    their user ids cleared (the confirmed-off close), each with a `superset_erasure.not_owed` audit
 *    row. Nothing else is closed: "Stage 2 is off now" says nothing about accounts that already exist,
 *    so a request opened in mode full, a failed one and a backfilled one need the abandon statement in
 *    docs/runbooks/superset-erasure.md (a decision), and the operator's `SUPERSET_DEPLOYMENT=off` closes nothing.
 * 2. Read the requests still owed, oldest first: `open` ones, and `failed` ones (the job spent its retries).
 * 3. Record, once, that the 30-day target (GDPR Article 17) was missed: `breached_at` on the request
 *    and a `superset_erasure.breached` audit row, in one transaction.
 * 4. In mode "full" only, re-enqueue each `open` request through `enqueueSupersetErasure()`. A
 *    `failed` request is never re-queued. Idempotency is guaranteed by `supersetErasureJobId()`: a
 *    job that is active/waiting is not re-enqueued.
 * 5. In every mode, store for Prometheus the count of requests older than 1 hour and the oldest of
 *    them. A `failed` request is still counted, so the age alerts (SupersetErasurePending7d,
 *    SupersetErasurePending25d) track it to the 30-day target. So is a request opened while Superset's
 *    state could not be confirmed: it is the one that would otherwise hold a user id unseen.
 *    A tenant whose sweep failed this round keeps its previous entries, so one transient error
 *    cannot make its erasures look resolved.
 */

import { Queue, Worker, supersetErasureTotal } from "@platform/telemetry";
import { env, supersetErasureMode } from "@platform/config";
import { logger } from "@platform/logger";
import { writeAuditEntry } from "@platform/audit";
import {
  clearSupersetErasureUnverifiedFlag,
  closeUnverifiedSupersetErasureRequests,
  listOwedSupersetErasureRequests,
  markSupersetErasureRequestsBreached,
  withTenantContext,
  type OwedSupersetErasureRequest,
} from "@platform/db";
import {
  readSupersetSelfcheck,
  readSupersetUnreconciledEntries,
  readSupersetUnreconciledTenantCounts,
  resolveSupersetErasureMode,
  writeSupersetUnreconciled,
  type UnreconciledErasureEntry,
} from "@platform/redis";
import { connection, supersetErasureQueue } from "./queues.js";
import { cleanSupersetErasureFinishedJobs } from "./superset-erasure-failed-cleanup.js";
import {
  enqueueSupersetErasure,
  supersetErasureJobId,
} from "./superset-erasure.js";
import { confirmStage2Off } from "./superset-selfcheck-probe.js";
import { forEachTenant, listSweepTenants } from "./tenant-sweep.js";

export const RECONCILE_QUEUE_NAME = "superset-erasure-reconcile";
export const RECONCILE_REPEAT_JOB_ID = "superset-erasure-reconcile-recurring";
export const RECONCILE_START_JOB_ID = "superset-erasure-reconcile-on-start";

/** Maximum requests to read per tenant and state in one sweep, oldest first. */
export const BATCH_LIMIT = 500;

/** The completion target (GDPR Article 17): an erasure still open this long after it was requested is a breach. */
export const BREACH_AFTER_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How far before the self-check's time a request must have been made to be closed by it. The check
 * stamps its time after it has asked Superset, and the request timestamps come from the API's clock
 * while the check's comes from the worker's, so a request made just before the check was not
 * necessarily seen by it.
 */
export const CONFIRMED_OFF_MARGIN_MS = 5 * 60 * 1000;

export interface ReconcileTenantResult {
  reconciled: number;
  olderThan1h: number;
  entries: UnreconciledErasureEntry[];
}

export interface ReconcileTenantOptions {
  /** Queue the erasure even though this service's own setting says Stage 2 is off (Superset reported it on). */
  force?: boolean;
  batchLimit?: number;
  /** Re-enqueue `open` requests. Default true; the sweep passes false outside mode "full". */
  requeue?: boolean;
  /**
   * Superset reported Stage 2 off in a fresh self-check (`outcome` is that check's outcome): close
   * the requests opened while unverified, made before it (less CONFIRMED_OFF_MARGIN_MS), before reading.
   */
  confirmedOff?: { checkedAt: Date; outcome: string };
}

export interface ReconcileSweepSummary {
  tenantCount: number;
  failedTenantCount: number;
  totalReconciled: number;
  totalOlderThan1h: number;
}

/**
 * Writes the breach record, once, for each of these requests that is still open past the 30-day
 * target: `breached_at` on the request and a `superset_erasure.breached` audit row as the system,
 * with the same tenant, resource type and resource id as the platform's own row, in one
 * transaction. Only the requests this call actually stamps get an audit row, so two overlapping
 * sweeps do not write it twice.
 */
async function recordBreaches(
  tenantId: string,
  rows: readonly OwedSupersetErasureRequest[],
  now: Date,
): Promise<void> {
  const marked = await withTenantContext(tenantId, async (tx) => {
    const stamped = await markSupersetErasureRequestsBreached(tx, {
      tenantId,
      ids: rows.map((r) => r.id),
      breachedAt: now,
    });
    for (const row of stamped) {
      await writeAuditEntry(tx, {
        tenantId,
        actorId: "system",
        actorType: "system",
        resourceType: row.kind,
        resourceId: row.subjectHash ?? tenantId,
        action: "superset_erasure.breached",
        metadata: {
          requestId: row.id,
          kind: row.kind,
          targetDays: BREACH_AFTER_DAYS,
          ageDays: Math.floor(
            (now.getTime() - row.requestedAt.getTime()) / DAY_MS,
          ),
          terminalFailed: row.state === "failed",
        },
      });
    }
    return stamped.length;
  });
  for (let i = 0; i < marked; i += 1) {
    supersetErasureTotal.add(1, { outcome: "breached" });
  }
  if (marked > 0) {
    logger.warn(
      { tenantId, breached: marked },
      "superset-erasure-reconcile: erasures still open past the 30-day target; recorded as breached",
    );
  }
}

/**
 * The confirmed-off close: Superset itself says Stage 2 is off. Closes the tenant's requests that
 * were opened while Superset's state was unverified and made before the check, clears the user ids
 * they hold, and writes one `superset_erasure.not_owed` audit row for each, naming the subject hash
 * (read before it is cleared) and the check, in the same transaction as the close.
 */
async function closeNotOwedRequests(
  tenantId: string,
  check: { checkedAt: Date; outcome: string },
  now: Date,
  limit: number,
): Promise<void> {
  const closed = await withTenantContext(tenantId, async (tx) => {
    const done = await closeUnverifiedSupersetErasureRequests(tx, {
      tenantId,
      erasedAt: new Date(check.checkedAt.getTime() - CONFIRMED_OFF_MARGIN_MS),
      completedAt: now,
      limit,
      summary: {
        closedBy: "sweep",
        reason: "stage2_confirmed_off",
        checkedAt: check.checkedAt.toISOString(),
        outcome: check.outcome,
      },
    });
    for (const request of done) {
      await writeAuditEntry(tx, {
        tenantId,
        actorId: "system",
        actorType: "system",
        resourceType: request.kind,
        resourceId: request.subjectHash ?? tenantId,
        action: "superset_erasure.not_owed",
        metadata: {
          requestId: request.id,
          kind: request.kind,
          reason: "stage2_confirmed_off",
          checkedAt: check.checkedAt.toISOString(),
          outcome: check.outcome,
        },
      });
    }
    return done.length;
  });
  if (closed > 0) {
    supersetErasureTotal.add(closed, { outcome: "not_owed" });
    logger.info(
      { tenantId, closed },
      "superset-erasure-reconcile: Superset reports Stage 2 off; closed the requests opened while its state was unverified and cleared their user ids",
    );
  }
}

/**
 * Sweeps one tenant's owed erasure requests: records breaches, counts what is open for the gauges
 * and, unless told otherwise, re-enqueues the `open` ones (#1138, #1141, #1217). Reads and writes run
 * inside withTenantContext(tenantId) to respect ADR-001 RLS without BYPASSRLS.
 */
export async function reconcileTenantSupersetErasure(
  tenantId: string,
  now: Date,
  options: ReconcileTenantOptions = {},
): Promise<ReconcileTenantResult> {
  const batchLimit = options.batchLimit ?? BATCH_LIMIT;
  const requeue = options.requeue ?? true;
  const cutoff1h = new Date(now.getTime() - 60 * 60 * 1000);
  const cutoffBreach = new Date(now.getTime() - BREACH_AFTER_DAYS * DAY_MS);

  // 0. Superset reports Stage 2 off. A failure here fails this tenant's sweep, so its previous
  // snapshot is kept rather than published as if the requests had been closed.
  if (options.confirmedOff) {
    await closeNotOwedRequests(tenantId, options.confirmedOff, now, batchLimit);
  }

  // 0b. Mode full: Superset is expected to hold accounts and this sweep is about to re-queue the
  // erasure against it, so a request opened while unverified is a real debt from here on. A later
  // "Stage 2 is off" (an operator, or a config fault) must not be able to close it.
  if (requeue) {
    await withTenantContext(tenantId, (tx) =>
      clearSupersetErasureUnverifiedFlag(tx, { tenantId }),
    );
  }

  // 1. Read what is still owed. `failed` is never re-queued but stays listed, so it is read
  // separately: a pile of them must not fill the batch and starve the rows that still need a retry.
  const rows = await withTenantContext(tenantId, async (tx) => {
    const found: OwedSupersetErasureRequest[] = [];
    for (const state of ["open", "failed"] as const) {
      const part = await listOwedSupersetErasureRequests(tx, {
        tenantId,
        state,
        limit: batchLimit,
      });
      if (part.length === batchLimit) {
        logger.warn(
          { tenantId, state, batchLimit },
          "superset-erasure-reconcile: batch limit reached; the oldest requests were processed first and the count may undercount",
        );
      }
      found.push(...part);
    }
    return found.sort(
      (a, b) => a.requestedAt.getTime() - b.requestedAt.getTime(),
    );
  });

  // 1b. Record, once, that the 30-day target was missed. A failure here is logged and retried by
  // the next sweep; it must not stop the erasures below from being re-queued.
  const toMark = rows.filter(
    (r) => r.breachedAt === null && r.requestedAt < cutoffBreach,
  );
  if (toMark.length > 0) {
    try {
      await recordBreaches(tenantId, toMark, now);
    } catch (err) {
      logger.error(
        { tenantId, rows: toMark.length, err: String(err) },
        "superset-erasure-reconcile: could not record breached erasures; will retry next sweep",
      );
    }
  }

  let reconciled = 0;
  let olderThan1h = 0;
  const entries: UnreconciledErasureEntry[] = [];

  // 2. Process enqueues outside of the DB transaction
  for (const row of rows) {
    if (row.requestedAt < cutoff1h) {
      olderThan1h += 1;
      entries.push({
        tenantId,
        subjectHash: row.subjectHash ?? tenantId,
        createdAt: row.requestedAt.getTime(),
      });
    }

    // Spent its retries: counted above so it stays visible, but never re-enqueued. Outside mode
    // "full" nothing is re-enqueued at all.
    if (!requeue || row.state === "failed") continue;

    if (row.kind === "tenant") {
      const jobId = supersetErasureJobId({ kind: "tenant", tenantId });
      const existing = await supersetErasureQueue.getJob(jobId);
      if (existing) {
        const state = await existing.getState();
        if (state !== "failed" && state !== "completed") {
          continue;
        }
      }
      const enqueued = await enqueueSupersetErasure(
        { kind: "tenant", tenantId },
        options.force ? { force: true } : {},
      );
      if (enqueued) {
        supersetErasureTotal.add(1, { outcome: "reconciled" });
        reconciled += 1;
      }
      continue;
    }

    const subject = row.subject;
    if (!subject) {
      logger.warn(
        { tenantId, requestId: row.id },
        "superset-erasure-reconcile: user request has no subject; skipping",
      );
      continue;
    }

    const jobId = supersetErasureJobId({ kind: "user", tenantId, subject });
    const existing = await supersetErasureQueue.getJob(jobId);
    if (existing) {
      const state = await existing.getState();
      if (state !== "failed" && state !== "completed") {
        logger.info(
          { tenantId, jobId, state },
          "superset-erasure-reconcile: job already in queue and active; skipping re-enqueue",
        );
        continue;
      }
    }

    const enqueued = await enqueueSupersetErasure(
      { kind: "user", tenantId, subject },
      options.force ? { force: true } : {},
    );
    if (enqueued) {
      supersetErasureTotal.add(1, { outcome: "reconciled" });
      reconciled += 1;
      logger.info(
        { tenantId, jobId },
        "superset-erasure-reconcile: successfully enqueued erasure job",
      );
    }
  }

  return { reconciled, olderThan1h, entries };
}

/**
 * Runs the full reconciliation sweep across all tenants. In every mode it reads the table and
 * publishes the snapshot, so a request that holds a user id is always counted and aged; only the
 * actions depend on the mode: re-queueing in "full", the confirmed-off close in a verified "cache-only".
 * An unverified "cache-only" and the operator's "off" re-queue and close nothing.
 */
export async function runSupersetErasureReconcile(): Promise<ReconcileSweepSummary> {
  // Before anything else: a finished job's payload must not outlive its retention in any mode.
  try {
    await cleanSupersetErasureFinishedJobs(supersetErasureQueue);
  } catch (err) {
    logger.error(
      { err: String(err) },
      "superset-erasure-reconcile: finished-job cleanup failed",
    );
  }

  const localMode = supersetErasureMode(env);
  const selfcheck = await readSupersetSelfcheck();
  const { mode, verified, overridden } = resolveSupersetErasureMode(
    localMode,
    selfcheck,
  );
  const requeue = mode === "full";
  // A verified cache-only has a fresh check that says Stage 2 is off (the resolver's rule). The
  // check must also have come from Superset answering (`ok`), not from a failed smoke test.
  const storedOff =
    mode === "cache-only" &&
    verified &&
    selfcheck !== null &&
    selfcheck.outcome === "ok" &&
    selfcheck.stage2 === false;
  // The stored check is unsigned Redis content, so it only says the close may be worth trying. The
  // close itself needs Superset's own answer, asked now (#1231): a planted value cannot make this
  // sweep close an erasure request and clear the id it holds.
  let confirmedOff: { checkedAt: Date; outcome: string } | undefined;
  if (storedOff) {
    const liveCheckedAt = await confirmStage2Off();
    if (liveCheckedAt === null) {
      logger.warn(
        {},
        "superset-erasure-reconcile: the stored self-check says Stage 2 is off but Superset did not confirm it just now; closing no request this sweep",
      );
    } else {
      confirmedOff = { checkedAt: new Date(liveCheckedAt), outcome: "ok" };
    }
  }

  const now = new Date();
  const sweepTenants = await listSweepTenants({ includeDeleted: true });
  const { results, failedTenantIds } = await forEachTenant(
    "superset-erasure-reconcile",
    sweepTenants.map((t) => t.id),
    (tenantId) =>
      reconcileTenantSupersetErasure(tenantId, now, {
        requeue,
        ...(overridden ? { force: true } : {}),
        ...(confirmedOff ? { confirmedOff } : {}),
      }),
  );

  let totalReconciled = 0;
  let totalOlderThan1h = 0;
  const allEntries: UnreconciledErasureEntry[] = [];
  // The count per tenant is published with the snapshot so a tenant that fails a later sweep can
  // carry its own count, not a global floor (#1195 G-N5).
  const tenantCounts: Record<string, number> = {};
  for (const [tenantId, res] of results) {
    totalReconciled += res.reconciled;
    totalOlderThan1h += res.olderThan1h;
    allEntries.push(...res.entries);
    if (res.olderThan1h > 0) tenantCounts[tenantId] = res.olderThan1h;
  }

  // A tenant that could not be swept this round keeps what the last sweep knew about it; leaving
  // it out would make its open erasures read as completed and reset their alerts. Without a
  // previous snapshot there is nothing to keep, so nothing is published: the gauges then hold
  // their last values until a clean sweep.
  if (failedTenantIds.length > 0) {
    const previous = await readSupersetUnreconciledEntries();
    if (previous === null) {
      logger.warn(
        { failedTenants: failedTenantIds.length },
        "superset-erasure-reconcile: tenants failed and no previous snapshot to carry; not publishing this round",
      );
      return {
        tenantCount: sweepTenants.length,
        failedTenantCount: failedTenantIds.length,
        totalReconciled,
        totalOlderThan1h,
      };
    }
    const failed = new Set(failedTenantIds);
    const carried = previous.filter((e) => failed.has(e.tenantId));
    allEntries.push(...carried);
    // A failed tenant carries its own previous count, so completions in the healthy tenants still
    // lower the total while it keeps failing. The stored entries are capped and can undercount, so
    // the count is read from the per-tenant counts; a snapshot written before they existed has
    // none, and its carried entries are the best there is.
    const previousCounts = await readSupersetUnreconciledTenantCounts();
    for (const tenantId of failedTenantIds) {
      const count =
        previousCounts === null
          ? carried.filter((e) => e.tenantId === tenantId).length
          : (previousCounts[tenantId] ?? 0);
      if (count > 0) tenantCounts[tenantId] = count;
      totalOlderThan1h += count;
    }
  }

  await writeSupersetUnreconciled(totalOlderThan1h, allEntries, tenantCounts);

  if (!requeue && totalOlderThan1h > 0) {
    logger.warn(
      { localMode, mode, verified, pendingErasures: totalOlderThan1h },
      "superset-erasure-reconcile: mode is not full with erasures still owed; retries are paused, the requests keep their ids and the age alerts keep counting",
    );
  }
  logger.info(
    {
      tenantCount: sweepTenants.length,
      failedTenants: failedTenantIds.length,
      reconciled: totalReconciled,
      olderThan1h: totalOlderThan1h,
    },
    "superset-erasure-reconcile: sweep complete",
  );

  return {
    tenantCount: sweepTenants.length,
    failedTenantCount: failedTenantIds.length,
    totalReconciled,
    totalOlderThan1h,
  };
}

export const supersetErasureReconcileWorker = new Worker(
  RECONCILE_QUEUE_NAME,
  async () => {
    await runSupersetErasureReconcile();
  },
  { connection },
);

supersetErasureReconcileWorker.on("failed", (_job, err) => {
  logger.error(
    { err: String(err) },
    "superset-erasure-reconcile: worker job failed",
  );
});

/**
 * Registers the repeatable sweep job (every 5 minutes) and adds a one-off run at startup.
 * Idempotent.
 */
export async function scheduleSupersetErasureReconcile(): Promise<void> {
  const queue = new Queue(RECONCILE_QUEUE_NAME, { connection });
  try {
    await queue.add(
      "reconcile",
      {},
      {
        repeat: { pattern: "*/5 * * * *" },
        jobId: RECONCILE_REPEAT_JOB_ID,
        removeOnComplete: true,
        removeOnFail: 50,
      },
    );
    await queue.add(
      "reconcile-on-start",
      {},
      {
        jobId: RECONCILE_START_JOB_ID,
        removeOnComplete: true,
        removeOnFail: 50,
      },
    );
    logger.info(
      {},
      "superset-erasure-reconcile: recurring job scheduled (every 5m + on start)",
    );
  } finally {
    await queue.close();
  }
}

export async function stopSupersetErasureReconcileWorker(): Promise<void> {
  await supersetErasureReconcileWorker.close();
}
