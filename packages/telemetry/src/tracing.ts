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

const E164_PHONE_RE = /\+\d{7,15}/g;
const MAX_ERROR_LEN = 200;

function maskE164(phone: string): string {
  return `${phone.slice(0, 3)}${"*".repeat(Math.max(0, phone.length - 7))}${phone.slice(-4)}`;
}

/**
 * Scrubs emails, bearer/JWT tokens, key=value secrets, and E.164 phone numbers
 * before any error text is placed on a span status.
 */
export function sanitizeSpanErrorMessage(message: string): string {
  const masked = message.replace(E164_PHONE_RE, maskE164);
  return scrubString(masked).slice(0, MAX_ERROR_LEN);
}

/** Returns a tracer from the active OpenTelemetry provider. */
export function getTracer(name = "openwind-automation"): Tracer {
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
        const message = err instanceof Error ? err.message : String(err);
        span.setStatus({
          code: SpanStatusCode.ERROR,
          message: sanitizeSpanErrorMessage(message),
        });
        throw err;
      } finally {
        span.end();
      }
    },
  );
}
