import { randomUUID } from "node:crypto";
import { z } from "zod";
import { zValidator } from "../../lib/validator.js";
import { requirePlatformAdmin, requireFreshMfa } from "@platform/auth";
import {
  tenants,
  withPlatformAdminContext,
  acquireTenantAdvisoryLock,
} from "@platform/db";
import { eq } from "drizzle-orm";
import { logger } from "@platform/logger";
import { classifyJobAfterWaitError } from "../../lib/job-wait.js";
import { describeResetFailure } from "../../lib/sandbox-reset-failure.js";
import { findDemoPack, PACK_ID_PATTERN } from "../../lib/demo-packs.js";
import {
  sandboxResetQueue,
  sandboxResetQueueEvents,
} from "../../lib/sandbox-reset-queue.js";
import { platformAdminFactory } from "./factory.js";

/**
 * T13 (docs/specs/multi-org-sandbox.md Phase 3, R7) — resets a sandbox to a clean working
 * state: wipes+reseeds module/business data, cancels queued background work, leaves the org
 * chart/accounts/credentials untouched. Keyed by tenantId directly (unlike the provisioning
 * routes, which are keyed by jobId) since this is the first platform-admin route to act on a
 * tenant the dashboard (T17) already knows the id of, rather than a job this route itself
 * created.
 *
 * Concurrency (T22, R7's third acceptance criterion): the AUTHORITATIVE sandbox-lifecycle
 * advisory lock is acquired and held by the worker itself, for the job's actual execution
 * (apps/worker/src/sandbox-reset-worker.ts), not by this route -- review finding (PR #832):
 * holding it here across `job.waitUntilFinished`'s TTL let the lock release mid-job on a
 * slow reset, defeating the point of it. This route's own acquire-check-release below is
 * only a fast pre-check, purely to return 409 quickly in the common case without
 * enqueueing a job that's certain to fail its own lock acquisition -- never relied on for
 * correctness. A race between this check and the worker's real acquisition is possible and
 * fine: the worker's own acquisition is what actually prevents two resets from running
 * concurrently against the same tenant.
 */
const TenantIdParamSchema = z.object({ tenantId: z.guid() });

// The body is optional: a reset with none re-applies the pack the sandbox already has. `pack` changes the sandbox
// to another pack from the host's list first (ADR-022 Amendment 1, #1261), and `null` forgets the recorded pack and
// resets without one: the way out when that pack is no longer installed here. Only the shape is checked here.
const ResetBodySchema = z.strictObject({
  pack: z.string().regex(PACK_ID_PATTERN).nullable().optional(),
});

const WAIT_FOR_RESET_TTL_MS = 60_000;
// Loading a pack's records takes minutes, not seconds, so a reset that re-applies one is given longer before the
// route stops waiting (the job carries on in the background either way).
const WAIT_FOR_RESET_WITH_PACK_TTL_MS = 300_000;

export const sandboxResetHandler = platformAdminFactory.createHandlers(
  requirePlatformAdmin(),
  requireFreshMfa(),
  zValidator("param", TenantIdParamSchema),
  async (c) => {
    const { userId } = c.get("platformAdmin");
    const { tenantId } = c.req.valid("param");

    // R2: platform_admin_role's grant on `tenants` is column-scoped (migration 0135, with 0181's demo_pack) --
    // id/isSandbox is all the check needs, and demo_pack says whether a pack will be re-applied.
    // 404, not 403, for both "no such tenant" and "not a sandbox" (security.md
    // 404-not-403 rule — a platform_admin has no narrower resource to be denied here).
    const [tenant] = await withPlatformAdminContext((tx) =>
      tx
        .select({
          id: tenants.id,
          isSandbox: tenants.isSandbox,
          demoPack: tenants.demoPack,
        })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .limit(1),
    );
    if (!tenant?.isSandbox) {
      return c.json({ error: "NOT_FOUND", message: "No such sandbox" }, 404);
    }

    // No body at all is fine (every existing caller). A body that is there must parse and be well formed: a
    // truncated one is a 400, not a quiet plain reset that wipes and re-applies the old pack.
    const bodyText = await c.req.text();
    let rawBody: unknown = {};
    if (bodyText.trim() !== "") {
      try {
        rawBody = JSON.parse(bodyText);
      } catch {
        return c.json(
          { error: "VALIDATION_ERROR", message: "Invalid reset request" },
          400,
        );
      }
    }
    const body = ResetBodySchema.safeParse(rawBody);
    if (!body.success) {
      return c.json(
        { error: "VALIDATION_ERROR", message: "Invalid reset request" },
        400,
      );
    }
    const requestedPack = body.data.pack;
    if (
      typeof requestedPack === "string" &&
      !(await findDemoPack(requestedPack))
    ) {
      return c.json(
        {
          error: "UNKNOWN_PACK",
          message: "That demo pack is not installed on this server",
        },
        400,
      );
    }
    // A reset keeps a sandbox's teams and settings, and a pack's people are bound to them, so a sandbox that already
    // carries a pack cannot be switched to another: the apply would be refused after the wipe. Say so now, before
    // anything is queued. (The worker re-checks, and also refuses a sandbox that has teams but no recorded pack.)
    if (
      typeof requestedPack === "string" &&
      tenant.demoPack &&
      requestedPack !== tenant.demoPack
    ) {
      return c.json(
        {
          error: "PACK_SWITCH_UNSUPPORTED",
          message: `This sandbox was built from "${tenant.demoPack}". A reset keeps that pack's teams and settings, so it cannot be switched to another pack: create a new sandbox with the pack you want.`,
        },
        400,
      );
    }
    const willApplyPack =
      requestedPack === null
        ? false
        : requestedPack !== undefined || !!tenant.demoPack;

    // Fast pre-check only -- see module doc comment. Released immediately; the worker
    // reacquires this same lock for the job's actual duration.
    const precheckLock = await acquireTenantAdvisoryLock(
      tenantId,
      "sandbox-lifecycle",
    );
    if (!precheckLock.acquired) {
      return c.json(
        {
          error: "LIFECYCLE_ACTION_IN_PROGRESS",
          message: "A reset or delete is already in progress for this sandbox",
        },
        409,
      );
    }
    try {
      await precheckLock.release();
    } catch (releaseErr) {
      logger.error(
        { tenantId, releaseErr },
        "platform-admin sandbox reset: failed to release pre-check lock",
      );
    }

    const jobId = randomUUID();
    let job;
    try {
      job = await sandboxResetQueue.add(
        "reset",
        {
          tenantId,
          requestedBy: userId,
          ...(requestedPack !== undefined ? { pack: requestedPack } : {}), // null clears
        },
        { jobId },
      );
    } catch (err) {
      logger.error(
        { err, tenantId, userId },
        "platform-admin sandbox reset: failed to enqueue reset job",
      );
      return c.json(
        {
          error: "ENQUEUE_FAILED",
          message: "Could not start sandbox reset — try again shortly",
        },
        503,
      );
    }

    try {
      await job.waitUntilFinished(
        sandboxResetQueueEvents,
        willApplyPack ? WAIT_FOR_RESET_WITH_PACK_TTL_MS : WAIT_FOR_RESET_TTL_MS,
      );
    } catch (err) {
      // Ask the job, not the message: a job that failed with "timed out" in its own error is a
      // failure, and one that finished just after the wait gave up is a success (#994).
      const outcome = await classifyJobAfterWaitError(job);
      if (outcome === "still-running") {
        logger.warn(
          { err, tenantId, userId, jobId },
          "platform-admin sandbox reset: wait timed out — job still running in background",
        );
        return c.json(
          {
            error: "RESET_TIMEOUT",
            message:
              "Sandbox reset timed out waiting for worker to finish — operation continues in the background",
          },
          504,
        );
      }

      if (outcome !== "completed") {
        logger.error(
          { err, tenantId, userId, jobId },
          "platform-admin sandbox reset: reset job failed",
        );
        // A refusal the worker wrote for the admin (a pack that cannot be used here) keeps its code and reason.
        const known =
          outcome === "failed" && err instanceof Error
            ? describeResetFailure(err.message)
            : null;
        if (known) {
          return c.json(
            { error: known.error, message: known.message },
            known.status,
          );
        }
        return c.json(
          {
            error: "RESET_FAILED",
            message: "Sandbox reset did not complete successfully",
          },
          500,
        );
      }
    }

    return c.json({ data: { tenantId } }, 200);
  },
);
