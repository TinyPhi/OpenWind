import { describe, it, expect, afterAll } from "vitest";
import { closeRedis } from "@platform/redis";
import { createApp } from "../../src/app.js";

// Real Postgres and Redis. The route is unauthenticated, so what it returns matters: a status
// word and nothing about the deployment.
describe("GET /ready", () => {
  afterAll(async () => {
    await closeRedis();
  });

  it("answers without a token, with only a status", async () => {
    const res = await createApp().request("/ready");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ready" });
  });

  it("is answered before the rate limiter, so a Redis outage cannot mask it", async () => {
    const res = await createApp().request("/ready");
    expect(res.headers.get("x-ratelimit-limit")).toBeNull();
  });
});
