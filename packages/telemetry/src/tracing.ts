import {
  SpanKind,
  SpanStatusCode,
  trace,
  type Span,
  type SpanOptions,
  type Tracer,
} from "@opentelemetry/api";
import { scrubString } from "@platform/logger";

export { SpanKind, SpanStatusCode };
export type { Span, Tracer };

const MAX_ERROR_LEN = 200;

/** Masks personal data and secrets with the shared rules, then cuts the text to a length that suits a span status. */
export function sanitizeSpanErrorMessage(message: string): string {
  return scrubString(message).slice(0, MAX_ERROR_LEN);
}

/**
 * Error text that is safe to put on a span or in an audit entry. Reads the innermost `cause`, because a
 * query wrapper's own message carries the SQL and its bound values (#1812), then masks and cuts it.
 * Never empty for an error: callers use the text to tell a failure from a success.
 */
export function spanErrorMessage(err: unknown): string {
  let root = err;
  const seen = new Set<unknown>();
  while (
    root instanceof Error &&
    root.cause instanceof Error &&
    !seen.has(root)
  ) {
    seen.add(root);
    root = root.cause;
  }
  return sanitizeSpanErrorMessage(
    root instanceof Error ? root.message || root.name : String(root),
  );
}

/** Returns a tracer from the active OpenTelemetry provider. */
export function getTracer(name: string): Tracer {
  return trace.getTracer(name);
}

export interface WithSpanOptions {
  kind?: SpanKind;
  attributes?: Record<string, string | number | boolean>;
}

/**
 * Runs `fn` inside an active span so nested `withSpan` calls automatically
 * become child spans. Ends the span in `finally` and scrubs any uncaught error
 * message before setting ERROR status.
 */
export async function withSpan<T>(
  tracer: Tracer,
  name: string,
  options: WithSpanOptions,
  fn: (span: Span) => Promise<T>,
): Promise<T> {
  const spanOptions: SpanOptions = {
    kind: options.kind ?? SpanKind.INTERNAL,
    ...(options.attributes !== undefined
      ? { attributes: options.attributes }
      : {}),
  };
  return tracer.startActiveSpan(
    name,
    spanOptions,
    async (span: Span): Promise<T> => {
      try {
        return await fn(span);
      } catch (err: unknown) {
        span.setStatus({
          code: SpanStatusCode.ERROR,
          message: spanErrorMessage(err),
        });
        throw err;
      } finally {
        span.end();
      }
    },
  );
}
