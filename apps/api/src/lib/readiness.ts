import { sql } from "drizzle-orm";
import { db } from "@platform/db";
import { getRedis } from "@platform/redis";
import { logger } from "@platform/logger";

const PROBE_TIMEOUT_MS = 2_000;

// One probe per dependency at a time. Callers that arrive while it is outstanding share it,
// so a flood on the unauthenticated route, or a dependency that never answers, cannot pile up
// queries on the pool.
function sharedProbe(
  dependency: string,
  run: () => Promise<unknown>,
): () => Promise<boolean> {
  let pending: Promise<unknown> | undefined;
  return async () => {
    pending ??= run().finally(() => {
      pending = undefined;
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        pending,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error("readiness probe timed out")),
            PROBE_TIMEOUT_MS,
          );
        }),
      ]);
      return true;
    } catch (err) {
      logger.warn({ err, dependency }, "Readiness probe failed");
      return false;
    } finally {
      clearTimeout(timer);
    }
  };
}

const probePostgres = sharedProbe("postgres", async () =>
  db.execute(sql`select 1`),
);
// The queue and state instance only: the cache instance is disposable.
const probeRedis = sharedProbe("redis", async () => getRedis().ping());

export async function isReady(): Promise<boolean> {
  const results = await Promise.all([probePostgres(), probeRedis()]);
  return results.every(Boolean);
}
