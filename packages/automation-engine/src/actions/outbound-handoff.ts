/**
 * Retry policy for "notify-outbound" jobs added from this package. A Queue opened here does not
 * inherit defaultJobOptions from apps/worker/src/queues.ts, so without this a job runs once only.
 * It must retry: the job is added inside the rule's transaction, so the worker can pick it up
 * before the notification row is committed.
 */
export const OUTBOUND_RETRY = {
  attempts: 3,
  backoff: { type: "exponential", delay: 1_000 },
} as const;
