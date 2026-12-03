/**
 * superset-erasure.ts
 *
 * BullMQ processor for the "superset-erasure" queue (#728, slice 3 of
 * docs/specs/superset-gdpr-erasure.md).
 *
 * Superset keeps its own metadata database: a user's queries, saved queries, activity log, name,
 * email and an active account. The platform cannot reach it, so Superset erases its own data behind
 * `POST /openwind/erasure/{user,tenant}` (docker/superset/superset_config.py). This worker logs in as
 * the Superset service account, calls that endpoint again until it says it has finished, and
 * records the outcome as a `superset_erasure.completed` audit row. If Superset is down or the call
 * fails it retries for about 26 hours, then writes one `superset_erasure.failed` row and raises the
 * SupersetErasureFailed alert. Running it again is safe: a finished erasure matches nobody.
 *
 * Who asked, and when, is the platform's own `deleted` / `purge.completed` row. These rows are written
 * by the system and carry the same tenant, resourceType and resourceId, so one search by resource
 * shows both. They hold counts only: no name, email or SQL.
 */

import { z } from "zod";
import { UnrecoverableError, DelayedError } from "bullmq";
import { Worker, supersetErasureTotal } from "@platform/telemetry";
import { env, supersetErasureMode } from "@platform/config";
import { logger } from "@platform/logger";
import {
  withTenantContext,
  closeSupersetErasureRequests,
  failSupersetErasureRequest,
  type SupersetErasureRequestTarget,
} from "@platform/db";
import { writeAuditEntry, auditResourceId } from "@platform/audit";
import { connection, supersetErasureQueue } from "./queues.js";
import {
  SUPERSET_ERASURE_ATTEMPTS,
  supersetErasureBackoff,
} from "./superset-erasure-options.js";

export { SUPERSET_ERASURE_ATTEMPTS, supersetErasureBackoff };

// Superset's own limits: a call does about 20 s of work and returns `more` until it is finished, so
// this only stops a job that is not making progress from looping for ever.
export const MAX_CALLS_PER_ATTEMPT = 500;
// Maximum total rate-limit delays over a job's lifetime before falling back to the standard retry/failure path.
// 60 delays of 60s to 300s gives a backoff ceiling of 1 to 5 hours, ensuring prolonged throttling
// alerts operators via SupersetErasureFailed rather than stalling indefinitely.
export const MAX_RATE_LIMIT_DELAYS = 60;
export const MAX_RETRY_AFTER_SECONDS = 300; // Cap Retry-After at 5 minutes against rogue headers
const LOGIN_TIMEOUT_MS = 15_000;
const ERASE_TIMEOUT_MS = 60_000;

const SUBJECT_PATTERN = /^[A-Za-z0-9_.:@-]{1,255}$/;

const SummarySchema = z.object({
  matchedUsers: z.number().int().nonnegative(),
  heldUsers: z.number().int().nonnegative(),
  deletedRows: z.number().int().nonnegative(),
  cacheKeysRemoved: z.number().int().nonnegative(),
  calls: z.number().int().positive(),
});
export type SupersetErasureSummary = z.infer<typeof SummarySchema>;

const PartialSchema = z.object({
  matchedUsers: z.number().int().nonnegative(),
  heldUsers: z.number().int().nonnegative(),
  deletedRows: z.number().int().nonnegative(),
  cacheKeysRemoved: z.number().int().nonnegative(),
  calls: z.number().int().nonnegative(),
});
export type SupersetErasurePartial = z.infer<typeof PartialSchema>;

const JobSchema = z
  .object({
    kind: z.enum(["user", "tenant"]),
    tenantId: z.guid(),
    subject: z.string().regex(SUBJECT_PATTERN).optional(),
    rateLimitedCount: z.number().int().nonnegative().optional(),
    // Running counts saved across rate-limit delays so a multi-call erasure preserves its sum
    partial: PartialSchema.optional(),
    // Kept on the job once Superset has answered, so a retry after a failed audit write reuses the
    // counts instead of recording the zero a second run reports.
    result: SummarySchema.optional(),
    // When Superset finished (set with `result`). Requests made after it stay open when the job
    // closes the ones it covered (#1212); absent on a job queued before this field existed.
    erasedAt: z.iso.datetime().optional(),
  })
  .refine((j) => (j.kind === "user") === (j.subject !== undefined), {
    message: "a user job needs a subject and a tenant job must not have one",
  });
export type SupersetErasureJob = z.infer<typeof JobSchema>;

const ReplySchema = z.object({
  matchedUsers: z.number().int().nonnegative(),
  heldUsers: z.number().int().nonnegative().default(0),
  deletedRows: z.number().int().nonnegative(),
  cacheKeysRemoved: z.number().int().nonnegative().default(0),
  more: z.boolean(),
});

export interface SupersetSession {
  accessToken: string;
  csrfToken: string;
  cookie: string;
}

export function supersetUrl(path: string): string {
  return `${env.SUPERSET_INTERNAL_URL.replace(/\/$/, "")}${path}`;
}

/**
 * Logs in as the service account and fetches a CSRF token with the session cookie it belongs to,
 * as apps/api/src/routes/reporting/superset-client.ts does. That client is not imported: the
 * dependency rule keeps apps/worker from importing apps/api.
 */
export async function openSession(): Promise<SupersetSession> {
  if (!env.SUPERSET_SERVICE_ACCOUNT_PASSWORD) {
    throw new Error("SUPERSET_SERVICE_ACCOUNT_PASSWORD is not set");
  }
  const login = await fetch(supersetUrl("/api/v1/security/login"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: env.SUPERSET_SERVICE_ACCOUNT_USER,
      password: env.SUPERSET_SERVICE_ACCOUNT_PASSWORD,
      provider: "db",
      refresh: false,
    }),
    signal: AbortSignal.timeout(LOGIN_TIMEOUT_MS),
  });
  // The body is never logged: it can echo the submitted credential back.
  if (!login.ok) throw new Error(`Superset login failed with ${login.status}`);
  const { access_token: accessToken } = z
    .object({ access_token: z.string().min(1) })
    .parse(await login.json());

  const csrf = await fetch(supersetUrl("/api/v1/security/csrf_token/"), {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(LOGIN_TIMEOUT_MS),
  });
  if (!csrf.ok) {
    throw new Error(`Superset CSRF token request failed with ${csrf.status}`);
  }
  const { result: csrfToken } = z
    .object({ result: z.string().min(1) })
    .parse(await csrf.json());
  // Only the name=value part of each cookie goes back, not its attributes.
  const cookie = csrf.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  if (!cookie) throw new Error("Superset CSRF response had no session cookie");
  return { accessToken, csrfToken, cookie };
}

export class SupersetRateLimitError extends Error {
  readonly retryAfterSeconds: number;
  partial?: SupersetErasurePartial | undefined;
  constructor(
    retryAfterSeconds: number,
    partial?: SupersetErasurePartial | undefined,
  ) {
    super(`Superset rate limit exceeded (Retry-After: ${retryAfterSeconds}s)`);
    this.name = "SupersetRateLimitError";
    this.retryAfterSeconds = retryAfterSeconds;
    this.partial = partial;
  }
}

export async function eraseOnce(
  session: SupersetSession,
  job: SupersetErasureJob,
): Promise<z.infer<typeof ReplySchema>> {
  const res = await fetch(
    supersetUrl(`/openwind/erasure/${job.kind === "user" ? "user" : "tenant"}`),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.accessToken}`,
        "X-CSRFToken": session.csrfToken,
        Cookie: session.cookie,
      },
      body: JSON.stringify(
        job.kind === "user"
          ? { tenantId: job.tenantId, subject: job.subject }
          : { tenantId: job.tenantId },
      ),
      signal: AbortSignal.timeout(ERASE_TIMEOUT_MS),
    },
  );
  if (res.status === 429) {
    const rawRetry = res.headers.get("retry-after");
    // Parsed as an integer number of seconds; if absent, unparseable, or an HTTP-date string,
    // deliberately fall back to 60s per RFC 6585 defaults.
    const parsedRetry = parseInt(rawRetry ?? "60", 10) || 60;
    const retryAfterSeconds = Math.min(
      MAX_RETRY_AFTER_SECONDS,
      Math.max(1, parsedRetry),
    );
    throw new SupersetRateLimitError(retryAfterSeconds);
  }
  if (!res.ok) throw new Error(`Superset erase call failed with ${res.status}`);
  return ReplySchema.parse(await res.json());
}

/** Calls Superset until it reports it has finished; returns the totals. */
export async function eraseInSuperset(
  job: SupersetErasureJob,
  onProgress?: ((partial: SupersetErasurePartial) => Promise<void>) | undefined,
): Promise<SupersetErasureSummary> {
  const session = await openSession();
  const total = {
    matchedUsers: job.partial?.matchedUsers ?? 0,
    heldUsers: job.partial?.heldUsers ?? 0,
    deletedRows: job.partial?.deletedRows ?? 0,
    cacheKeysRemoved: job.partial?.cacheKeysRemoved ?? 0,
    calls: job.partial?.calls ?? 0,
  };
  try {
    for (;;) {
      const reply = await eraseOnce(session, job);
      total.calls += 1;
      total.matchedUsers = Math.max(total.matchedUsers, reply.matchedUsers);
      total.heldUsers = Math.max(total.heldUsers, reply.heldUsers);
      total.deletedRows += reply.deletedRows;
      total.cacheKeysRemoved += reply.cacheKeysRemoved;
      if (!reply.more) {
        return {
          matchedUsers: total.matchedUsers,
          heldUsers: total.heldUsers,
          deletedRows: total.deletedRows,
          cacheKeysRemoved: total.cacheKeysRemoved,
          calls: Math.max(1, total.calls),
        };
      }
      await onProgress?.({ ...total });
      if (total.calls >= MAX_CALLS_PER_ATTEMPT) {
        throw new Error(
          `Superset erasure did not finish within ${MAX_CALLS_PER_ATTEMPT} calls`,
        );
      }
    }
  } catch (err) {
    if (err instanceof SupersetRateLimitError) {
      err.partial = total;
    }
    throw err;
  }
}

// The platform row this one is linked to: `deleted` on the user (resource id from the Zitadel id,
// the same helper users.ts uses) or `purge.completed` on the tenant.
function auditTarget(job: SupersetErasureJob): {
  resourceType: "user" | "tenant";
  resourceId: string;
} {
  return job.kind === "user"
    ? {
        resourceType: "user",
        resourceId: auditResourceId(job.subject as string),
      }
    : { resourceType: "tenant", resourceId: job.tenantId };
}

// The request this job covers, as the helpers in @platform/db take it.
function requestTarget(job: SupersetErasureJob): SupersetErasureRequestTarget {
  return job.kind === "user"
    ? {
        kind: "user",
        subject: job.subject as string,
        subjectHash: auditResourceId(job.subject as string),
      }
    : { kind: "tenant" };
}

async function recordCompleted(
  job: SupersetErasureJob,
  summary: SupersetErasureSummary,
  attempts: number,
): Promise<void> {
  const { resourceType, resourceId } = auditTarget(job);
  const completedAt = new Date();
  if (!job.erasedAt) {
    // A job queued before erasedAt existed: the close time stands in for when Superset finished, so a
    // renewal in between would be closed without being covered. Only during a deploy (#1212).
    logger.warn(
      { tenantId: job.tenantId, kind: job.kind },
      "superset erasure job has no erasedAt; closing requests up to now",
    );
  }
  // Inside the tenant context: on plain `db` RLS rejects the insert for app_user. The audit row and
  // the requests it finishes commit together (#1212): a closed request always has its trail row.
  await withTenantContext(job.tenantId, async (tx) => {
    await writeAuditEntry(tx, {
      tenantId: job.tenantId,
      actorId: "system",
      actorType: "system",
      resourceType,
      resourceId,
      action: "superset_erasure.completed",
      metadata: { kind: job.kind, attempts, ...summary },
    });
    await closeSupersetErasureRequests(tx, {
      tenantId: job.tenantId,
      target: requestTarget(job),
      erasedAt: job.erasedAt ? new Date(job.erasedAt) : completedAt,
      completedAt,
      summary: { kind: job.kind, attempts, ...summary },
    });
  });
}

async function recordFailed(
  job: SupersetErasureJob,
  attempts: number,
): Promise<void> {
  const { resourceType, resourceId } = auditTarget(job);
  await withTenantContext(job.tenantId, async (tx) => {
    await writeAuditEntry(tx, {
      tenantId: job.tenantId,
      actorId: "system",
      actorType: "system",
      resourceType,
      resourceId,
      action: "superset_erasure.failed",
      metadata: { kind: job.kind, attempts },
    });
    const marked = await failSupersetErasureRequest(tx, {
      tenantId: job.tenantId,
      target: requestTarget(job),
      failedAt: new Date(),
    });
    if (marked === 0) {
      logger.warn(
        { tenantId: job.tenantId, kind: job.kind },
        "superset erasure failed but no open request was recorded for it",
      );
    }
  });
}

export interface ProcessSupersetErasureJobContext {
  data: unknown;
  attemptsMade: number;
  updateData: (data: SupersetErasureJob) => Promise<void>;
  moveToDelayed?:
    | ((timestamp: number, token?: string) => Promise<void>)
    | undefined;
  token?: string | undefined;
}

export async function processSupersetErasure(
  job: ProcessSupersetErasureJobContext,
): Promise<void> {
  const parsed = JobSchema.safeParse(job.data);
  // A malformed job can never succeed, so it is not retried.
  if (!parsed.success) {
    throw new UnrecoverableError(
      `invalid superset-erasure job: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
    );
  }
  let latestData = parsed.data;

  try {
    let summary = latestData.result;
    if (!summary) {
      summary = await eraseInSuperset(latestData, async (partial) => {
        latestData = { ...latestData, partial };
        await job.updateData(latestData);
      });
      latestData = {
        ...latestData,
        result: summary,
        erasedAt: new Date().toISOString(),
      };
      await job.updateData(latestData);
    }
    await recordCompleted(latestData, summary, job.attemptsMade + 1);
    supersetErasureTotal.add(1, { outcome: "completed" });
    logger.info(
      { tenantId: latestData.tenantId, kind: latestData.kind, ...summary },
      "superset erasure completed",
    );
    if (summary.heldUsers > 0) {
      logger.warn(
        { tenantId: latestData.tenantId, heldUsers: summary.heldUsers },
        "superset erasure left accounts the subject holds in another tenant; they were not erased",
      );
    }
  } catch (err) {
    if (err instanceof SupersetRateLimitError) {
      supersetErasureTotal.add(1, { outcome: "rate_limited" });
      const currentDelays = (latestData.rateLimitedCount ?? 0) + 1;
      const partial = err.partial ?? latestData.partial;
      const updatedData: SupersetErasureJob = {
        ...latestData,
        rateLimitedCount: currentDelays,
        ...(partial !== undefined ? { partial } : {}),
      };
      await job.updateData(updatedData);
      if (currentDelays <= MAX_RATE_LIMIT_DELAYS && job.moveToDelayed) {
        logger.warn(
          {
            tenantId: latestData.tenantId,
            kind: latestData.kind,
            rateLimitedCount: currentDelays,
            retryAfterSeconds: err.retryAfterSeconds,
          },
          "superset erasure rate-limited; delaying job without consuming attempt",
        );
        const delayMs = err.retryAfterSeconds * 1000;
        await job.moveToDelayed(Date.now() + delayMs, job.token);
        throw new DelayedError();
      }
      logger.error(
        {
          tenantId: latestData.tenantId,
          kind: latestData.kind,
          rateLimitedCount: currentDelays,
        },
        "superset erasure exceeded maximum rate-limit delays; falling through to standard retry/failure path",
      );
    }
    throw err;
  }
}

// A counter only appears in Prometheus once it has a value, and increase() of a series that starts at
// 1 is 0, so the first failure of a process would never raise SupersetErasureFailed. Start each at 0.
supersetErasureTotal.add(0, { outcome: "completed" });
supersetErasureTotal.add(0, { outcome: "failed" });
supersetErasureTotal.add(0, { outcome: "not_queued" });
supersetErasureTotal.add(0, { outcome: "reconciled" });
supersetErasureTotal.add(0, { outcome: "rate_limited" });

// Failure audit writes still running, so a shutdown waits for them instead of losing the row.
const pendingFailureAudits = new Set<Promise<void>>();

export const supersetErasureWorker = new Worker<SupersetErasureJob>(
  "superset-erasure",
  (job, token) =>
    processSupersetErasure({
      data: job.data,
      attemptsMade: job.attemptsMade,
      updateData: (data) => job.updateData(data),
      moveToDelayed: (timestamp, tok) =>
        job.moveToDelayed(timestamp, tok ?? token),
      token,
    }),
  {
    connection,
    concurrency: 1,
    // S-R2-1: The limiter paces jobs (max 8 jobs per 60s), not individual HTTP calls.
    // A single erasure job with `more: true` may make multiple HTTP calls;
    // bounded 429 delay handling (MAX_RATE_LIMIT_DELAYS) provides backpressure.
    limiter: {
      max: 8,
      duration: 60_000,
    },
    settings: {
      backoffStrategy: (attemptsMade) => supersetErasureBackoff(attemptsMade),
    },
  },
);

supersetErasureWorker.on("failed", (job, err) => {
  if (!job) return;
  const finalAttempt =
    err instanceof UnrecoverableError ||
    job.attemptsMade >= (job.opts.attempts ?? 1);
  const context = {
    tenantId: job.data.tenantId,
    kind: job.data.kind,
    attempt: job.attemptsMade,
    err: String(err),
  };
  if (!finalAttempt) {
    logger.warn(
      { ...context, retryInMs: supersetErasureBackoff(job.attemptsMade) },
      "superset erasure attempt failed; it will be retried",
    );
    return;
  }
  logger.error(
    context,
    "superset erasure failed on its last attempt; follow docs/runbooks/superset-erasure.md",
  );
  supersetErasureTotal.add(1, { outcome: "failed" });
  const parsed = JobSchema.safeParse(job.data);
  // Nothing to link an audit row to when the job itself is malformed.
  if (!parsed.success) return;
  const write = recordFailed(parsed.data, job.attemptsMade)
    .catch((auditErr: unknown) => {
      logger.error(
        { tenantId: job.data.tenantId, err: String(auditErr) },
        "superset erasure: failed to write the failure audit entry",
      );
    })
    .finally(() => pendingFailureAudits.delete(write));
  pendingFailureAudits.add(write);
});

/**
 * One job per erasure: the id is the same every time for the same user or tenant, so a repeat while
 * the job is still queued or running does not run twice. The subject goes through auditResourceId
 * because BullMQ ids cannot contain ":" and a subject may.
 */
export function supersetErasureJobId(
  job: Pick<SupersetErasureJob, "kind" | "tenantId" | "subject">,
): string {
  return job.kind === "user"
    ? `superset-erasure-user-${job.tenantId}-${auditResourceId(job.subject as string)}`
    : `superset-erasure-tenant-${job.tenantId}`;
}

/**
 * Queues the erasure of one user's, or a purged tenant's, data in Superset, after the platform has
 * erased them. Only when Stage 2 is on: with it off, Superset holds no user accounts and only the
 * cache flush runs. Never throws: the erasure has already committed, and a failed enqueue must not
 * undo it. BullMQ ignores an add whose id already exists, so a finished or failed job with the same
 * id is removed first; one still queued or running is left to finish.
 *
 * `force` is for a caller that has already learned from Superset itself that Stage 2 is on while
 * this process's own SUPERSET_DEPLOYMENT / SUPERSET_OAUTH_CLIENT_ID say otherwise (#1137): the local setting must not
 * veto an erasure Superset needs.
 */
export async function enqueueSupersetErasure(
  job: Pick<SupersetErasureJob, "kind" | "tenantId" | "subject">,
  options: { force?: boolean } = {},
): Promise<boolean> {
  if (!options.force && supersetErasureMode(env) !== "full") return false;
  try {
    const jobId = supersetErasureJobId(job);
    const existing = await supersetErasureQueue.getJob(jobId);
    if (existing) {
      const state = await existing.getState();
      if (state !== "failed" && state !== "completed") {
        logger.info(
          { tenantId: job.tenantId, kind: job.kind, state },
          "superset erasure already queued; not queued again",
        );
        return true;
      }
      await existing.remove().catch(async (removeErr: unknown) => {
        // Another request may have removed it a moment earlier and queued the fresh job.
        const state = await (
          await supersetErasureQueue.getJob(jobId)
        )?.getState();
        if (state === "failed" || state === "completed") throw removeErr;
      });
    }
    await supersetErasureQueue.add(
      "erase",
      { kind: job.kind, tenantId: job.tenantId, subject: job.subject },
      { jobId },
    );
    return true;
  } catch (err) {
    supersetErasureTotal.add(1, { outcome: "not_queued" });
    logger.error(
      { tenantId: job.tenantId, kind: job.kind, err },
      "superset erasure could not be queued; run it by hand (docs/runbooks/superset-erasure.md)",
    );
    return false;
  }
}

export async function stopSupersetErasureWorker(): Promise<void> {
  await supersetErasureWorker.close();
  await Promise.allSettled([...pendingFailureAudits]);
}
