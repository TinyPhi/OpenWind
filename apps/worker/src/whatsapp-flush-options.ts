/**
 * The retry rules of the "notify-whatsapp-flush" queue (#1409). Kept in a module with no side
 * effects so a test can pin them.
 */

const BACKOFF_BASE_MS = 5_000;

/** The longest wait between two attempts; also bounds what a `Retry-After` header can ask for. */
export const WHATSAPP_FLUSH_MAX_WAIT_MS = 900_000;

/**
 * How long collected alerts stay in Redis. Must be longer than all retries together, or a late
 * retry finds nothing to send. The retries must also end within the 24 h that NMS remembers an
 * idempotency key, or an alert it already accepted could go out twice.
 */
export const WHATSAPP_ALERTS_TTL_SECONDS = 86_400;

/**
 * Wait before the next attempt: 5 s, doubling up to 15 minutes, or what NMS asked for when that is
 * longer. With 10 attempts the waits add up to about 36 minutes, and to 2 h 15 min when every one
 * is the longest. A custom strategy, set on the Worker: BullMQ's own has no cap and cannot
 * read the error.
 */
export function whatsAppFlushBackoff(
  attemptsMade: number,
  retryAfterMs = 0,
): number {
  const usual = BACKOFF_BASE_MS * 2 ** Math.max(0, attemptsMade - 1);
  return Math.min(Math.max(usual, retryAfterMs), WHATSAPP_FLUSH_MAX_WAIT_MS);
}

export const WHATSAPP_FLUSH_JOB_OPTIONS = {
  attempts: 10,
  backoff: { type: "custom" },
  removeOnComplete: { age: 3_600 }, // 1h
  removeOnFail: { age: 604_800 }, // 7d
} as const;
