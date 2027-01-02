import { describe, it, expect, vi } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { PlatformAdminAuthContext } from "@platform/auth";

const { mockPlatformAdmin } = vi.hoisted(() => ({
  mockPlatformAdmin: {
    userId: "pa-1",
    roles: ["platform_admin"],
    email: "ops@openwind.io",
    displayName: "Ops",
  },
}));

let mockShouldAuthorize = true;

vi.mock("@platform/auth", () => ({
  requirePlatformAdmin:
    () =>
    async (
      c: Context<{ Variables: { platformAdmin: PlatformAdminAuthContext } }>,
      next: Next,
    ) => {
      if (!mockShouldAuthorize) {
        return c.json({ error: "FORBIDDEN", message: "Not authorized" }, 403);
      }
      c.set("platformAdmin", mockPlatformAdmin as PlatformAdminAuthContext);
      await next();
    },
}));

vi.mock("@platform/config", () => ({
  env: { OPENWIND_VERSION: "v0.1.0", OPENWIND_COMMIT: "abc1234" },
}));

const { versionHandler } = await import("./version.js");

function makeApp() {
  const app = new Hono<{
    Variables: { platformAdmin: PlatformAdminAuthContext };
  }>();
  app.get("/version", ...versionHandler);
  return app;
}

describe("GET /platform-admin/version", () => {
  it("returns the running version and commit to a platform admin", async () => {
    mockShouldAuthorize = true;
    const res = await makeApp().request("/version");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: { version: "v0.1.0", commit: "abc1234" },
    });
  });

  it("refuses anyone else without naming the version", async () => {
    mockShouldAuthorize = false;
    const res = await makeApp().request("/version");
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain("v0.1.0");
  });
});
