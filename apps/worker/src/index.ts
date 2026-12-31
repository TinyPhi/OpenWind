import "@platform/telemetry/instrumentation.js";
import { startErrorTracking } from "@platform/telemetry";
startErrorTracking();
import { hasStoredCredentials } from "@platform/db";
import { logger } from "@platform/logger";
import { assertNoStoredCredentials } from "@platform/secrets";

async function start(): Promise<void> {
  // ADR-023 Amendment 1. Before run.ts, whose imports start taking jobs: a delivery waiting for a
  // credential would otherwise go to the dead-letter list on every refused start.
  await assertNoStoredCredentials(hasStoredCredentials);
  await import("./run.js");
}

start().catch((err: unknown) => {
  logger.error({ err }, "Worker failed to start");
  process.exit(1);
});
