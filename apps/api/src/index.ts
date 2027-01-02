import "@platform/telemetry/instrumentation.js";
import { startErrorTracking } from "@platform/telemetry";
startErrorTracking();
import { serve } from "@hono/node-server";
import { logger } from "@platform/logger";
import { env } from "@platform/config";
import { closeRedis } from "@platform/redis";
import {
  startTenantStatusInvalidationSubscriber,
  stopTenantStatusInvalidationSubscriber,
} from "@platform/auth";
import { logAvScanSkipWarning } from "@platform/files";
import { hasStoredCredentials } from "@platform/db";
import {
  assertNoStoredCredentials,
  isEncryptionConfigured,
} from "@platform/secrets";
import { createApp } from "./app.js";
import { assertModuleCatalog } from "./lib/module-catalog-assertion.js";
import { logSupersetConfigWarnings } from "./lib/superset-config-warnings.js";
import {
  attachNotificationWebSocket,
  stopNotificationWebSocket,
} from "./websocket/notifications.js";

const app = createApp();
const port = 3000;

logger.info(
  { port, version: env.OPENWIND_VERSION, commit: env.OPENWIND_COMMIT },
  "API server starting",
);
logSupersetConfigWarnings(env);
logAvScanSkipWarning();
if (!isEncryptionConfigured()) {
  logger.warn(
    {},
    "SECRETS_PROVIDER=none: connector and WhatsApp credentials and event subscriptions cannot be saved or used; see docs/secrets-options.md",
  );
}

if (env.NODE_ENV === "production") {
  if (env.OPENWIND_VERSION === "unversioned") {
    logger.warn(
      {},
      "This image was built without a version: run `source scripts/release-env.sh` before building; see docs/runbooks/releasing.md",
    );
  }
  // TRUST_PROXY defaults to "false" in the config schema, so unset reaches here as "false".
  if (env.TRUST_PROXY === "false") {
    logger.warn(
      {},
      "TRUST_PROXY is false in production: behind a reverse proxy every client shares one rate-limit bucket; see docs/deployment-hardening.md",
    );
  }
  if (!env.PLATFORM_ORG_ID) {
    logger.warn(
      {},
      "PLATFORM_ORG_ID is not set in production: the /admin/tenants routes refuse every caller until it is",
    );
  }
}

async function start(): Promise<void> {
  // ADR-023 Amendment 1: never serve traffic with credentials that nothing can decrypt.
  await assertNoStoredCredentials(hasStoredCredentials);

  // ADR-005 Amendment 1: the catalog is written by the migration step. Refuse to
  // serve traffic on an empty one instead of showing an empty Templates page.
  try {
    await assertModuleCatalog();
  } catch (err: unknown) {
    logger.error(
      { err },
      err instanceof Error ? err.message : "Module catalog check failed",
    );
    process.exit(1);
  }

  const server = serve({ fetch: app.fetch, port }, () => {
    logger.info({ port }, "API server listening");
    startTenantStatusInvalidationSubscriber();
  });

  attachNotificationWebSocket(server);

  async function shutdown(): Promise<void> {
    logger.info({}, "API server shutting down");
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
    await stopTenantStatusInvalidationSubscriber();
    await stopNotificationWebSocket();
    await closeRedis();
    process.exit(0);
  }

  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
}

start().catch((err: unknown) => {
  logger.error({ err }, "API failed to start");
  process.exit(1);
});
