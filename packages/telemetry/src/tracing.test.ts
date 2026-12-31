import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { setupInMemoryTracing, type InMemoryTracingHandle } from "./testing.js";
import {
  getTracer,
  withSpan,
  sanitizeSpanErrorMessage,
  SpanStatusCode,
} from "./tracing.js";

let tracingHandle: InMemoryTracingHandle;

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
  it("masks E.164 phone numbers and redacts emails and bearer tokens", () => {
    const raw =
      "Provider failed for +919876543210 and alice@example.com with Bearer super-secret-token";
    const scrubbed = sanitizeSpanErrorMessage(raw);
    expect(scrubbed).not.toContain("+919876543210");
    expect(scrubbed).toContain("+91******3210");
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
    expect(child?.status.message).toContain("+14*****2671");
    expect(child?.status.message).not.toContain("+14155552671");
  });
});
