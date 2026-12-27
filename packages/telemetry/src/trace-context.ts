import { context, propagation, ROOT_CONTEXT } from "@opentelemetry/api";

/**
 * The active trace as a W3C `traceparent`, to store with work that is picked up later (#1726).
 * Undefined when nothing is being traced.
 */
export function currentTraceparent(): string | undefined {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  return carrier["traceparent"];
}

/** Runs `fn` inside the trace a stored `traceparent` came from; a missing one changes nothing. */
export function runWithTraceparent<T>(
  traceparent: string | undefined,
  fn: () => T,
): T {
  if (!traceparent) return fn();
  return context.with(propagation.extract(ROOT_CONTEXT, { traceparent }), fn);
}
