import { trace } from "@opentelemetry/api";
import { NodeSDK, tracing } from "@opentelemetry/sdk-node";

export interface InMemoryTracingHandle {
  exporter: tracing.InMemorySpanExporter;
  shutdown: () => Promise<void>;
}

/**
 * Registers a minimal NodeSDK (for AsyncLocalStorage context propagation)
 * and a BasicTracerProvider with an InMemorySpanExporter for unit tests.
 * Never use in production code.
 */
export function setupInMemoryTracing(): InMemoryTracingHandle {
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
