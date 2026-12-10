/**
 * A transition meeting a row lock held by a field edit or another transition fails at once with
 * `TRANSITION_LOCKED` (workflow-engine, `FOR UPDATE NOWAIT`). It is a collision with another writer, not
 * a fault in the action, so an automation retries it a few times and the circuit breaker does not count it
 * (#1347). Matched by code, so this file does not depend on the error class.
 */
export function isTransitionLocked(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err as { code?: unknown }).code === "TRANSITION_LOCKED"
  );
}

/** Pauses before each retry of a locked transition; the number of entries is the number of retries. */
export const TRANSITION_LOCK_RETRY_DELAYS_MS: readonly number[] = [
  200, 400, 800,
];
