import { trace } from "@opentelemetry/api";
import { NodeSDK, tracing } from "@opentelemetry/sdk-node";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import {
  getTracer,
  withSpan,
  sanitizeSpanErrorMessage,
  SpanStatusCode,
} from "./tracing.js";

function setupInMemoryTracing() {
  const exporter = new tracing.InMemorySpanExporter();
  const sdk = new NodeSDK({ instrumentations: [] });
  sdk.start();
  trace.disable();
  const provider = new tracing.BasicTracerProvider({
    spanProcessors: [new tracing.SimpleSpanProcessor(exporter)],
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

describe("withSpan", () => {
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
