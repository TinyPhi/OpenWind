import { getCacheRedis, withRedisTimeout } from "@platform/redis";
import { logger } from "@platform/logger";
import type { OverviewData } from "./overview.js";

/**
 * The Overview is a handful of aggregates over every record of a tenant: seconds on a large one (see
 * docs/specs/overview-dashboard.md, "Cost"). A minute-old figure is fine for a dashboard, so the answer is
 * kept for a minute, per tenant.
 *
 * Fails open: a Redis that is slow, down or holding something unreadable means the page is computed, never
 * refused. The figures include assignees' display names, so the entry also lives only this long after a
 * person is erased.
 */
export const OVERVIEW_CACHE_TTL_SECONDS = 60;

/** Bump when the shape of OverviewData changes, so an entry written by the old code is never read. */
const KEY_VERSION = "v1";

/**
 * Everything the answer depends on is in the key. `audience` is whatever decides which figures a caller may
 * see: the route uses "admin" for every admin and `user:<id>` for anyone else, because workload by person is
 * for admins and another viewer gets only their own row. A change that lets two callers of one tenant see
 * different figures must put that difference here, or one caller is served the other's.
 */
export function overviewCacheKey(
  tenantId: string,
  days: number,
  workflowId: string | undefined,
  audience: string,
): string {
  return `overview:${KEY_VERSION}:${tenantId}:${days}:${workflowId ?? "all"}:${audience}`;
}

function looksLikeOverview(value: unknown): value is OverviewData {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.kpis === "object" && v.kpis !== null && Array.isArray(v.series)
  );
}

// Callers that miss at the same moment wait for one computation instead of each starting their own: on a
// large tenant that is several seconds of database work apiece. Per process; across processes the worst
// case is one computation each, once a minute.
const inflight = new Map<string, Promise<OverviewData>>();

export async function cachedOverview(
  key: {
    tenantId: string;
    days: number;
    workflowId?: string | undefined;
    audience: string;
  },
  compute: () => Promise<OverviewData>,
): Promise<OverviewData> {
  const cacheKey = overviewCacheKey(
    key.tenantId,
    key.days,
    key.workflowId,
    key.audience,
  );
  const context = { tenantId: key.tenantId, cacheKey };

  const hit = await withRedisTimeout(
    async (): Promise<OverviewData | null> => {
      const raw = await getCacheRedis().get(cacheKey);
      if (raw === null) return null;
      const parsed: unknown = JSON.parse(raw);
      return looksLikeOverview(parsed) ? parsed : null;
    },
    null,
    { ...context, op: "overview-cache-get" },
  );
  if (hit) return hit;

  const running = inflight.get(cacheKey);
  if (running) return running;

  const started = compute()
    .then(async (data) => {
      await withRedisTimeout(
        () =>
          getCacheRedis().set(
            cacheKey,
            JSON.stringify(data),
            "EX",
            OVERVIEW_CACHE_TTL_SECONDS,
          ),
        null,
        { ...context, op: "overview-cache-set" },
      );
      return data;
    })
    .finally(() => {
      inflight.delete(cacheKey);
    });
  inflight.set(cacheKey, started);
  logger.debug(context, "Overview computed (cache miss)");
  return started;
}
