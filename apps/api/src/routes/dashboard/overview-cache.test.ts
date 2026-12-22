import { describe, it, expect, vi, beforeEach } from "vitest";
import type { OverviewData } from "./overview.js";

const { mockGet, mockSet, mockDebug } = vi.hoisted(() => ({
  mockGet: vi.fn(),
  mockSet: vi.fn(),
  mockDebug: vi.fn(),
}));
vi.mock("@platform/redis", () => ({
  getCacheRedis: () => ({ get: mockGet, set: mockSet }),
  // The real helper returns the fallback on any error or timeout; the same here, without the timer.
  withRedisTimeout: async <T>(
    fn: () => Promise<T>,
    fallback: T,
  ): Promise<T> => {
    try {
      return await fn();
    } catch {
      return fallback;
    }
  },
}));
vi.mock("@platform/logger", () => ({ logger: { debug: mockDebug } }));

const { cachedOverview, overviewCacheKey, OVERVIEW_CACHE_TTL_SECONDS } =
  await import("./overview-cache.js");

const TENANT_A = "aaaaaaaa-0000-4000-a000-000000000001";
const TENANT_B = "bbbbbbbb-0000-4000-b000-000000000002";

function overview(marker: string): OverviewData {
  // Only the parts the cache reads matter here; the marker tells one answer from another.
  return {
    days: 30,
    workflowId: null,
    workflows: [],
    kpis: { open: 1, marker },
    series: [],
  } as unknown as OverviewData;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGet.mockResolvedValue(null);
  mockSet.mockResolvedValue("OK");
});

describe("overviewCacheKey", () => {
  it("differs by tenant, period, workflow and audience", () => {
    const keys = new Set([
      overviewCacheKey(TENANT_A, 30, undefined, "staff"),
      overviewCacheKey(TENANT_B, 30, undefined, "staff"),
      overviewCacheKey(TENANT_A, 7, undefined, "staff"),
      overviewCacheKey(
        TENANT_A,
        30,
        "11111111-0000-4000-8000-000000000001",
        "staff",
      ),
      overviewCacheKey(TENANT_A, 30, undefined, "admin"),
    ]);
    expect(keys.size).toBe(5);
  });

  it("starts with the tenant after the version, so one tenant's keys can be found", () => {
    expect(overviewCacheKey(TENANT_A, 30, undefined, "staff")).toContain(
      `:${TENANT_A}:`,
    );
  });
});

describe("cachedOverview", () => {
  const key = { tenantId: TENANT_A, days: 30, audience: "staff" };

  it("computes on a miss, stores the answer for a minute and returns it", async () => {
    const compute = vi.fn().mockResolvedValue(overview("fresh"));
    const out = await cachedOverview(key, compute);
    expect(out).toEqual(overview("fresh"));
    expect(compute).toHaveBeenCalledTimes(1);
    expect(mockSet).toHaveBeenCalledWith(
      overviewCacheKey(TENANT_A, 30, undefined, "staff"),
      JSON.stringify(overview("fresh")),
      "EX",
      OVERVIEW_CACHE_TTL_SECONDS,
    );
    expect(OVERVIEW_CACHE_TTL_SECONDS).toBe(60);
  });

  it("returns a stored answer without computing", async () => {
    mockGet.mockResolvedValue(JSON.stringify(overview("stored")));
    const compute = vi.fn();
    const out = await cachedOverview(key, compute);
    expect(out).toEqual(overview("stored"));
    expect(compute).not.toHaveBeenCalled();
    expect(mockSet).not.toHaveBeenCalled();
  });

  it("reads the key of the caller's own tenant, never another's", async () => {
    mockGet.mockResolvedValue(null);
    await cachedOverview({ ...key, tenantId: TENANT_B }, async () =>
      overview("b"),
    );
    expect(mockGet).toHaveBeenCalledWith(
      overviewCacheKey(TENANT_B, 30, undefined, "staff"),
    );
    expect(mockGet).not.toHaveBeenCalledWith(
      overviewCacheKey(TENANT_A, 30, undefined, "staff"),
    );
  });

  it("computes anyway when Redis cannot be read", async () => {
    mockGet.mockRejectedValue(new Error("connection refused"));
    const out = await cachedOverview(key, async () => overview("computed"));
    expect(out).toEqual(overview("computed"));
  });

  it("returns the answer even when Redis cannot be written", async () => {
    mockSet.mockRejectedValue(new Error("connection refused"));
    const out = await cachedOverview(key, async () => overview("computed"));
    expect(out).toEqual(overview("computed"));
  });

  it("ignores a stored value that is not an overview, and recomputes", async () => {
    for (const bad of [
      "not json",
      "[]",
      "null",
      '{"kpis":1}',
      '{"series":[]}',
    ]) {
      mockGet.mockResolvedValue(bad);
      const compute = vi.fn().mockResolvedValue(overview("recomputed"));
      expect(await cachedOverview(key, compute)).toEqual(
        overview("recomputed"),
      );
      expect(compute).toHaveBeenCalledTimes(1);
    }
  });

  it("lets callers that miss together share one computation", async () => {
    let release: (v: OverviewData) => void = () => undefined;
    const compute = vi.fn(
      () =>
        new Promise<OverviewData>((resolve) => {
          release = resolve;
        }),
    );
    const first = cachedOverview(key, compute);
    const second = cachedOverview(key, compute);
    await vi.waitFor(() => expect(compute).toHaveBeenCalled());
    release(overview("shared"));
    expect(await first).toEqual(overview("shared"));
    expect(await second).toEqual(overview("shared"));
    expect(compute).toHaveBeenCalledTimes(1);
  });

  it("does not share a computation between tenants", async () => {
    const compute = vi.fn(async () => overview("x"));
    await Promise.all([
      cachedOverview({ ...key, tenantId: TENANT_A }, compute),
      cachedOverview({ ...key, tenantId: TENANT_B }, compute),
    ]);
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it("forgets a failed computation, so the next call tries again", async () => {
    const boom = vi.fn().mockRejectedValue(new Error("database down"));
    await expect(cachedOverview(key, boom)).rejects.toThrow("database down");
    expect(mockSet).not.toHaveBeenCalled();
    const ok = vi.fn().mockResolvedValue(overview("recovered"));
    expect(await cachedOverview(key, ok)).toEqual(overview("recovered"));
  });
});
