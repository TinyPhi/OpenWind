import { Queue } from "@platform/telemetry";
import { SUPERSET_ERASURE_JOB_OPTIONS } from "./superset-erasure-options.js";
import { WHATSAPP_FLUSH_JOB_OPTIONS } from "./whatsapp-flush-options.js";
import Redis from "ioredis";
import { env } from "@platform/config";

// Shared Redis connection for all queues.
// maxRetriesPerRequest: null is required for BullMQ workers — without it,
// transient Redis unavailability throws MaxRetriesPerRequestError and drops
// jobs instead of retrying.
export const connection = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: null,
});

// attempts: 3 with exponential backoff, matching the SLA queue — without this,
// BullMQ defaults to attempts: 1, so a transient failure (or a downstream 429)
// fails the job immediately instead of backing off, adding retry pressure
// during an incident rather than damping it. See issue #123.
export const automationQueue = new Queue("automation", {
  connection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 1_000 },
  },
});

// Default job options apply to every job added to this queue.
// attempts: 3 with exponential backoff means transient DB failures are retried
// before the job is considered failed and written to dead_letter_events.
export const slaQueue = new Queue("sla", {
  connection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 1_000 },
  },
});

// AV scan queue — processes file upload scans (pending → clean|quarantined|scan_failed)
// attempts: 5 with exponential backoff (1s, 2s, 4s, 8s, 16s)
export const avScanQueue = new Queue("av-scan", {
  connection,
  defaultJobOptions: {
    attempts: 5,
    backoff: { type: "exponential", delay: 1_000 },
    removeOnComplete: { age: 3_600 }, // 1h
    removeOnFail: { age: 604_800 }, // 7d
  },
});

// File cleanup queue — purges stale pending uploads (runs every 1h via repeatable job)
export const fileCleanupQueue = new Queue("file-cleanup", { connection });

// Tenant purge queue — hard-deletes all tenant data after the GDPR delay expires.
// Jobs are added by the API's tenant lifecycle service with a configurable delay
// (default 30 days). concurrency=1 in the worker prevents DB contention.
export const tenantPurgeQueue = new Queue("tenant-purge", { connection });

// Superset cache flush (#728) — clears Superset's cached query results after a user erasure or a
// tenant purge. Jobs are queued by apps/api (same queue name) and by tenant-purge.
export const supersetCacheFlushQueue = new Queue("superset-cache-flush", {
  connection,
  defaultJobOptions: {
    attempts: 8,
    backoff: { type: "exponential", delay: 60_000 },
    removeOnComplete: { age: 3_600 },
    removeOnFail: { age: 604_800 },
  },
});

// Superset erasure (#728) — erases a user's, or a purged tenant's, personal data from Superset's own
// database through its erase endpoint, retrying until it finishes. Jobs are queued by apps/api (same
// queue name) after a user erasure and by tenant-purge after a purge. The retry rules live in
// superset-erasure.ts, which owns the consumer; they are repeated here because the queue that adds
// a job sets its options (apps/api/src/lib/superset-erasure-queue.ts holds the same values).
export const supersetErasureQueue = new Queue("superset-erasure", {
  connection,
  defaultJobOptions: { ...SUPERSET_ERASURE_JOB_OPTIONS },
});

// Export queue — generates CSV/xlsx/PDF for large entity list exports (> 5 000 rows).
// API enqueues via apps/api/src/lib/export-queue.ts using the same queue name.
export const exportQueue = new Queue("export", { connection });

// In-app notification hub (docs/specs/in-app-notification-hub.md).
// "notify" is distinct from @platform/notifications' "notifications" queue —
// that one is the pre-existing Novu template-based delivery path; this one is
// the new in-app notifier (recipient resolution + notifications/
// notification_recipients rows + live websocket push).
export const notifyQueue = new Queue("notify", {
  connection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 1_000 },
  },
});

// Ticket alerts (docs/specs/ticket-alerts.md) — personal reminder firing,
// deliberately its own queue/poller, independent of slaQueue/sla-scheduler.ts
// (see spec §V: the two must never be merged). Same defaultJobOptions as
// slaQueue for consistency.
export const ticketAlertsQueue = new Queue("ticket-alerts", {
  connection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 1_000 },
  },
});

// Due date (docs/specs/due-date.md) — overdue-trigger firing, deliberately
// its own queue/poller, independent of slaQueue/sla-scheduler.ts and
// ticketAlertsQueue/alert-scheduler.ts (see spec §V: never merged into
// shared code). Same defaultJobOptions as slaQueue for consistency.
export const dueDateQueue = new Queue("due-date", {
  connection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 1_000 },
  },
});

// docs/specs/due-date.md R7 — "due date approaching" (2 days
// prior) warning. A sibling of dueDateQueue, not a merge into it: it fires at
// a different offset (dueDate - 2 days, not dueDate itself) and feeds a
// different outbox event type, but shares due-date-scheduler.ts's polling
// tick and due-date.md's TOCTOU-guard pattern (see due-date-approaching-worker.ts).
export const dueDateApproachingQueue = new Queue("due-date-approaching", {
  connection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 1_000 },
  },
});

// Outbound handoff — the single seam to the externally-owned email/SMS/
// WhatsApp service (contract TBD). 3 attempts/exponential backoff matches the
// automation queue convention (issue #123).
export const notifyOutboundQueue = new Queue("notify-outbound", {
  connection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 1_000 },
  },
});

// WhatsApp ticket alerts through NMS. More attempts and a longer backoff than
// notify-outbound: NMS rate limits (429) and brief outages are expected, and
// the per-send idempotency key makes every retry safe. Finished jobs are
// removed (as av-scan's) so no alert data lingers in Redis (ADR-025
// Decision 4); the WhatsApp jobs carry user ids, never phone numbers.
export const notifyWhatsAppQueue = new Queue("notify-whatsapp", {
  connection,
  defaultJobOptions: {
    attempts: 5,
    backoff: { type: "exponential", delay: 5_000 },
    removeOnComplete: { age: 3_600 }, // 1h
    removeOnFail: { age: 604_800 }, // 7d
  },
});

// WhatsApp alerts collected per person (whatsapp-alert-flush.ts): one delayed
// job per collect window. Retries for longer than notify-whatsapp, because
// this job is the one that needs NMS and Zitadel (whatsapp-flush-options.ts);
// the idempotency keys make every retry safe.
export const notifyWhatsAppFlushQueue = new Queue("notify-whatsapp-flush", {
  connection,
  defaultJobOptions: { ...WHATSAPP_FLUSH_JOB_OPTIONS },
});

// WhatsApp ticket summary (whatsapp-summary.ts): one repeating job on
// NOTIFY_WHATSAPP_SUMMARY_CRON. A retry re-runs the whole sweep; the per-user
// idempotency key stops anyone already sent from getting it twice.
export const notifyWhatsAppSummaryQueue = new Queue("notify-whatsapp-summary", {
  connection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 60_000 },
    removeOnComplete: { age: 3_600 }, // 1h
    removeOnFail: { age: 604_800 }, // 7d
  },
});

// Connector outbound delivery (ADR-009 Decision #9, issue #365) — delivers a
// signed event payload to a connector's configured target URL, with its OWN
// retry configuration rather than reusing notifyOutboundQueue's 3-attempts/1s
// pattern above. That pattern totals ~7s of retry window (1s+2s+4s), sized for
// an internal service outage measured in seconds; a third-party connector
// endpoint can legitimately be down or rate-limiting for far longer, and the
// ADR's own research cites a Stripe/Svix-class tail of hours to ~27 hours as
// the right target — this queue's config is deliberately NOT the same as the
// one above.
//
// Total wait before a delivery is given up. The last attempt has no wait after
// it, so 12 attempts have 11 waits, sum(delay * 2^i) for i in 0..attempts-2 =
// delay * (2^(attempts-1) - 1) (#1626):
//   45_000ms * (2^11 - 1) = 45_000 * 2047 = 92,115,000ms ≈ 25.6 hours
// 12 attempts / 45s base delay lands just under the ~27h reference point
// (Svix's own default schedule totals ~27.5h across 8 retries with
// non-uniform steps; a plain exponential series with these two numbers is
// the closest clean match BullMQ's uniform exponential backoff can express).
export const connectorOutboundQueue = new Queue("connector-outbound", {
  connection,
  defaultJobOptions: {
    attempts: 12,
    backoff: { type: "exponential", delay: 45_000 },
  },
});

// Event subscriptions outbound delivery (ADR-010 Decision 3, #1237,
// docs/specs/event-subscriptions.md R8) — same 12-attempt / 45s exponential
// retry tail (~25.6h) as connectorOutboundQueue. Job data holds only IDs,
// never a copy of `data` (R8/R9: erasure between retries reflects on the next attempt).
export const eventSubscriptionQueue = new Queue("event-subscription", {
  connection,
  defaultJobOptions: {
    attempts: 12,
    backoff: { type: "exponential", delay: 45_000 },
    removeOnComplete: true,
    removeOnFail: { age: 604_800 },
  },
});

// Connector inbound gateway (ADR-009 Decision #3, issue #364) — the
// transformed event from a verified inbound webhook, published here by
// apps/api's webhook route for downstream processing. Simple internal-job
// retry semantics (matching automationQueue/notifyOutboundQueue's convention)
// since a failure here is this platform's own processing failure, not a
// third-party endpoint being down — unlike connectorOutboundQueue above,
// there's no case for an hours-long retry tail. No consumer exists yet: this
// issue is the producer/gateway side only (see phase-3-primer.md's Stage 2
// scope note); a Worker consuming this queue is separate, not-yet-built work
// for whenever #368's connectors give it something to do.
export const connectorInboundQueue = new Queue("connector-inbound", {
  connection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 1_000 },
  },
});

// Connector polling scheduler (ADR-009 Decision #7, issue #366) — repeatable
// jobs, one per (tenantId, connectorId) polling-type installation, that call
// the connector's trigger.polling.fetch() and forward results onto
// connectorInboundQueue above. Same internal-processing-failure retry
// semantics as connectorInboundQueue (a failure here is this platform's own
// processing failure, not a third-party endpoint being down) — deliberately
// NOT connectorOutboundQueue's hours-long tail.
export const connectorPollQueue = new Queue("connector-poll", {
  connection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 1_000 },
  },
});

// ADR-012 Phase C, spec R5 — third-party API mention resolution. Enqueued by
// apps/api/src/lib/mention-resolution-queue.ts (a separate Queue instance
// with the same name — apps/api cannot import from apps/worker) after a
// third-party comment's own API response has already been sent, so
// resolution never adds latency to that response (spec R5/R6). attempts: 3
// matches automationQueue's rationale — a transient DB/Zitadel failure
// should be retried before the resolution is considered failed.
export const mentionResolutionQueue = new Queue("mention-resolution", {
  connection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 1_000 },
  },
});

// docs/specs/multi-org-sandbox.md T7/R5 — sandbox provisioning (~21+ Zitadel calls: 1 org +
// 1-20 accounts + org-directory sync). API enqueues via
// apps/api/src/lib/sandbox-provisioning-queue.ts using the same queue name.
// attempts: 1 (no automatic retry) — a partial provisioning failure must be visible to the
// platform admin via R5's progress UI, not silently retried from scratch with a second set
// of (possibly already-created) Zitadel resources. Retry-vs-rollback is T11, not yet built.
export const sandboxProvisioningQueue = new Queue("sandbox-provisioning", {
  connection,
  defaultJobOptions: { attempts: 1 },
});

// docs/specs/multi-org-sandbox.md T13/R7 — sandbox reset (wipe+reseed module data, cancel
// queued background work). API enqueues via apps/api/src/lib/sandbox-reset-queue.ts using
// the same queue name, then awaits the job's completion (BullMQ waitUntilFinished) before
// responding. The sandbox-lifecycle advisory lock (T22) is acquired by the WORKER itself
// (sandbox-reset-worker.ts), held for the job's actual execution -- the API route's own
// acquire is only a fast pre-check-and-release, not authoritative (review finding, PR
// #832: holding it in the route across the HTTP wait window let it release mid-job on a
// slow reset). attempts: 1, same reasoning as provisioning: a partial reset failure must
// surface to the platform admin, not silently retry against a half-wiped tenant.
export const sandboxResetQueue = new Queue("sandbox-reset", {
  connection,
  defaultJobOptions: { attempts: 1 },
});

// docs/specs/multi-org-sandbox.md T15/R8 — sandbox delete (remove the Zitadel org,
// initiate immediate OpenWind-side deletion via the existing tenant-purge queue). Same
// locking pattern as sandbox-reset above: the worker (sandbox-delete-worker.ts) owns the
// sandbox-lifecycle lock for its actual execution; the API route only pre-checks it.
export const sandboxDeleteQueue = new Queue("sandbox-delete", {
  connection,
  defaultJobOptions: { attempts: 1 },
});
