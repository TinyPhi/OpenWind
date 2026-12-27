import { describe, expect, it, vi } from "vitest";

const roles = {
  listProjectRoles: vi.fn(),
  readUserRoles: vi.fn(),
  listUserRolesByUserId: vi.fn(),
  listUserIdsWithRole: vi.fn(),
  authorizeUser: vi.fn(),
  ensureSandboxUserRoles: vi.fn(),
};
vi.mock("./index.js", () => ({ getIdentityProvider: () => ({ roles }) }));

const exported = await import("./roles.js");

describe("role operations go through the selected provider (ADR-032 S2)", () => {
  it.each([
    ["listProjectRoles", []],
    ["readUserRoles", ["org"]],
    ["listUserRolesByUserId", ["org"]],
    ["listUserIdsWithRole", ["org", "admin"]],
    ["authorizeUser", ["user", "org", ["admin"]]],
    ["ensureSandboxUserRoles", ["user", "org", ["user"]]],
  ] as const)("%s passes its arguments on unchanged", async (name, args) => {
    roles[name].mockResolvedValueOnce("answer");
    const call = exported[name] as (...a: unknown[]) => Promise<unknown>;
    expect(await call(...args)).toBe("answer");
    expect(roles[name]).toHaveBeenLastCalledWith(...args);
  });
});
