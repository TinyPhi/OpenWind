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

const PHONE_CANDIDATE_RE =
  /(?<!\w)(?:\+[\d\s().-]{6,18}\d|\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}|\b\d{10,15}\b)(?!\w)/g;
const MAX_ERROR_LEN = 200;

function maskPhoneCandidate(match: string): string {
  const hasPlus = match.startsWith("+");
  const digits = match.replace(/\D/g, "");
  const minDigits = hasPlus ? 7 : 10;
  if (digits.length < minDigits || digits.length > 15) {
    return match;
  }
  return `${hasPlus ? "+" : ""}${"*".repeat(digits.length - 2)}${digits.slice(-2)}`;
}

/**
 * Scrubs emails, bearer/JWT tokens, key=value secrets, and phone numbers
 * (E.164, unprefixed 10–15 digit numbers, and separated formats) before any
 * error text is placed on a span status.
 */
export function sanitizeSpanErrorMessage(message: string): string {
  const masked = message.replace(PHONE_CANDIDATE_RE, maskPhoneCandidate);
  return scrubString(masked).slice(0, MAX_ERROR_LEN);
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
