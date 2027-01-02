import { trace } from "@opentelemetry/api";
import { NodeSDK } from "@opentelemetry/sdk-node";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import {
  getTracer,
  withSpan,
  sanitizeSpanErrorMessage,
  spanErrorMessage,
  SpanStatusCode,
} from "./tracing.js";

function setupInMemoryTracing() {
  const exporter = new InMemorySpanExporter();
  const sdk = new NodeSDK({ instrumentations: [] });
  sdk.start();
  trace.disable();
  const provider = new TracerProvider({
    spanProcessors: [new SimpleSpanProcessor({ exporter })],
  });
  trace.setGlobalTracerProvider(provider);
  return {
    exporter,
    shutdown: async () => {
      await provider.shutdown();
      trace.disable();
      await sdk.shutdown();
    },
  };
}

let tracingHandle: ReturnType<typeof setupInMemoryTracing>;

beforeAll(() => {
  tracingHandle = setupInMemoryTracing();
});

afterAll(async () => {
  await tracingHandle.shutdown();
});

beforeEach(() => {
  tracingHandle.exporter.reset();
});

describe("sanitizeSpanErrorMessage", () => {
  it("masks E.164, unprefixed, separated, and short phone numbers and redacts emails and bearer tokens", () => {
    const raw =
      "Provider failed for +919876543210, +1 415-555-1234, to 14155551234, 415-555-9876, +1234567 and alice@example.com with Bearer super-secret-token on 2026-12-31";
    const scrubbed = sanitizeSpanErrorMessage(raw);
    expect(scrubbed).not.toContain("+919876543210");
    expect(scrubbed).not.toContain("415-555-1234");
    expect(scrubbed).not.toContain("14155551234");
    expect(scrubbed).not.toContain("415-555-9876");
    expect(scrubbed).not.toContain("+1234567");
    expect(scrubbed).toContain("+**********10");
    expect(scrubbed).toContain("+*********34");
    expect(scrubbed).toContain("*********34");
    expect(scrubbed).toContain("********76");
    expect(scrubbed).toContain("+*****67");
    expect(scrubbed).toContain("2026-12-31");
    expect(scrubbed).not.toContain("alice@example.com");
    expect(scrubbed).not.toContain("super-secret-token");
  });
});

/** The shape drizzle-orm throws: the wrapper's message holds the SQL and the bound values. */
function queryError(value: string, cause: Error): Error {
  return new Error(
    `Failed query: select 1 from teams where name = $1\nparams: ${value}`,
    { cause },
  );
}

describe("spanErrorMessage", () => {
  it("uses the innermost error, so a wrapped query error gives up neither SQL nor values", () => {
    const wrapped = new Error("resolve failed", {
      cause: queryError("Asha Rao", new Error("connection refused")),
    });
    expect(spanErrorMessage(wrapped)).toBe("connection refused");
  });

  it("drops the values of a query error that has no cause", () => {
    expect(
      spanErrorMessage(new Error("Failed query: select 1\nparams: Asha Rao")),
    ).toBe("Failed query: select 1\n[query values removed]");
  });

  it("keeps and masks the message of an error without a cause", () => {
    expect(spanErrorMessage(new Error("No route for bob@example.com"))).toMatch(
      /^No route for (?!bob@example\.com)/,
    );
    expect(spanErrorMessage("plain text")).toBe("plain text");
  });

  it("falls back to the error's name when the message is empty", () => {
    expect(spanErrorMessage(new AggregateError([]))).toBe("AggregateError");
  });

  it("ignores a cause that is not an error, and stops on a circular cause", () => {
    expect(
      spanErrorMessage(new Error("outer", { cause: { detail: "x" } })),
    ).toBe("outer");
    const loop = new Error("loop");
    loop.cause = loop;
    expect(spanErrorMessage(loop)).toBe("loop");
  });

  it("masks a phone number that crosses the length limit before cutting", () => {
    const text = spanErrorMessage(
      new Error(`${"x".repeat(191)} +919876543210`),
    );
    expect(text).toHaveLength(200);
    expect(text).not.toMatch(/\d/);
  });
});

describe("withSpan", () => {
  it("keeps the query and its values off the span, and rethrows the original error", async () => {
    const err = queryError("Asha Rao", new Error("connection refused"));

    await expect(
      withSpan(getTracer("test-tracer"), "db.op", {}, () =>
        Promise.reject(err),
      ),
    ).rejects.toBe(err);

    const [span] = tracingHandle.exporter.getFinishedSpans();
    expect(span?.status.code).toBe(SpanStatusCode.ERROR);
    expect(span?.status.message).toBe("connection refused");
  });

  it("records parent/child spans and scrubs error status messages", async () => {
    const tracer = getTracer("test-tracer");

    await expect(
      withSpan(
        tracer,
        "parent.op",
        { attributes: { "tenant.id": "t-1" } },
        async () => {
          await withSpan(
            tracer,
            "child.op",
            { attributes: { channel: "sms" } },
            async () => {
              throw new Error("Failed sending to +14155552671");
            },
          );
        },
      ),
    ).rejects.toThrow();

    const spans = tracingHandle.exporter.getFinishedSpans();
    expect(spans).toHaveLength(2);

    const child = spans.find((s) => s.name === "child.op");
    const parent = spans.find((s) => s.name === "parent.op");
    expect(child).toBeDefined();
    expect(parent).toBeDefined();
    expect(child?.parentSpanContext?.spanId).toBe(parent?.spanContext().spanId);
    expect(child?.status.code).toBe(SpanStatusCode.ERROR);
    expect(child?.status.message).toContain("+*********71");
    expect(child?.status.message).not.toContain("+14155552671");
  });
});
