import { beforeEach, describe, expect, it, vi } from "vitest";

const users = {
  getUserById: vi.fn(),
  readUserState: vi.fn(),
  listOrgUsers: vi.fn(),
  createHumanUser: vi.fn(),
  deleteUser: vi.fn(),
  invalidateUserCache: vi.fn(),
};
let capabilities = new Set<string>(["users.delete"]);
vi.mock("./index.js", () => ({
  getIdentityProvider: () => ({ id: "stub", capabilities, users }),
}));
vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const exported = await import("./users.js");

describe("user operations go through the selected provider (ADR-032 S3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    capabilities = new Set(["users.delete"]);
  });

  it.each([
    ["getUserById", ["user", { fresh: true }]],
    ["readUserState", ["user"]],
    ["listOrgUsers", ["org"]],
    ["createHumanUser", [{ orgId: "org" }]],
    ["deleteUser", ["user"]],
  ] as const)("%s passes its arguments on unchanged", async (name, args) => {
    users[name].mockResolvedValueOnce("answer");
    const call = exported[name] as (...a: unknown[]) => Promise<unknown>;
    expect(await call(...args)).toBe("answer");
    expect(users[name]).toHaveBeenLastCalledWith(...args);
  });

  it("drops the cache through the provider", () => {
    exported.invalidateUserCache();
    expect(users.invalidateUserCache).toHaveBeenCalledOnce();
  });

  it("answers not removed, without calling, when the provider cannot delete", async () => {
    capabilities = new Set();
    expect(await exported.deleteUser("user")).toBe(false);
    expect(users.deleteUser).not.toHaveBeenCalled();
  });
});
