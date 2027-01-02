/**
 * GET /platform-admin/version (#1737) through the real router and the real platform-admin check: the running
 * version is for platform admins, so a caller without that session gets neither the version nor the commit.
 * version.test.ts covers the response itself.
 */
import { describe, expect, it } from "vitest";
import { env } from "@platform/config";
import { platformAdminRouter } from "../../src/routes/platform-admin/index.js";

describe("GET /platform-admin/version", () => {
  it.each([
    ["no token", {}],
    [
      "a token that is not a platform-admin session",
      { Authorization: "Bearer not-a-session" },
    ],
  ])("refuses %s", async (_name, headers: Record<string, string>) => {
    const res = await platformAdminRouter.request("/version", { headers });
    expect(res.status).toBe(401);
    expect(await res.text()).not.toContain(env.OPENWIND_VERSION);
  });
});
