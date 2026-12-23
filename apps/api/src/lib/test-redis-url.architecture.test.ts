/**
 * This suite must use the Redis the caller points it at (#1426). With a fixed REDIS_URL in the vitest
 * config, tests wrote into the developer's own Redis, where a running worker could take their jobs.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

async function testEnv(): Promise<Record<string, string>> {
  vi.resetModules();
  const config = (await import("../../vitest.config.js")) as {
    default: { test: { env: Record<string, string> } };
  };
  return config.default.test.env;
}

afterEach(() => vi.unstubAllEnvs());

describe("the Redis the api tests use (#1426)", () => {
  it("is the REDIS_URL already set, for the cache too", async () => {
    vi.stubEnv("REDIS_URL", "redis://127.0.0.1:6399");
    vi.stubEnv("REDIS_CACHE_URL", "redis://127.0.0.1:6380");
    expect(await testEnv()).toMatchObject({
      REDIS_URL: "redis://127.0.0.1:6399",
      REDIS_CACHE_URL: "redis://127.0.0.1:6399",
    });
  });

  it("falls back to localhost:6379", async () => {
    vi.stubEnv("REDIS_URL", undefined);
    expect(await testEnv()).toMatchObject({
      REDIS_URL: "redis://localhost:6379",
      REDIS_CACHE_URL: "redis://localhost:6379",
    });
  });

  // Turbo hides a variable from a task that does not list it.
  it.each(["test", "test:isolation"])("turbo passes it to %s", (task) => {
    const turbo = JSON.parse(
      readFileSync(join(__dirname, "../../../../turbo.json"), "utf8"),
    ) as { tasks: Record<string, { env: string[] }> };
    expect(turbo.tasks[task]?.env).toContain("REDIS_URL");
  });
});
