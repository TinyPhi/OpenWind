import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { context, trace, TraceFlags, ROOT_CONTEXT } from "@opentelemetry/api";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { currentTraceparent, runWithTraceparent } from "./trace-context.js";

const TRACE_ID = "0af7651916cd43dd8448eb211c80319c";
const SPAN_ID = "b7ad6b7169203331";

// Registers the context manager and the W3C propagator, as the apps do.
const sdk = new NodeSDK({ instrumentations: [] });
beforeAll(() => sdk.start());
afterAll(() => sdk.shutdown());

describe("trace context carried through stored work (#1726)", () => {
  it("is restored from what was captured", () => {
    const active = trace.setSpanContext(ROOT_CONTEXT, {
      traceId: TRACE_ID,
      spanId: SPAN_ID,
      traceFlags: TraceFlags.SAMPLED,
    });
    const stored = context.with(active, () => currentTraceparent());
    expect(stored).toBe(`00-${TRACE_ID}-${SPAN_ID}-01`);

    const restored = runWithTraceparent(stored, () =>
      trace.getSpanContext(context.active()),
    );
    expect(restored?.traceId).toBe(TRACE_ID);
  });

  it("is absent when nothing is traced, or what was stored is not a traceparent", () => {
    expect(currentTraceparent()).toBeUndefined();
    for (const stored of [undefined, "nonsense"]) {
      expect(
        runWithTraceparent(stored, () =>
          trace.getSpanContext(context.active()),
        ),
      ).toBeUndefined();
    }
  });
});
