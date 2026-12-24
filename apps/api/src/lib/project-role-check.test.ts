import { describe, it, expect, vi, beforeEach } from "vitest";

const mockListProjectRoles = vi.fn();
const mockReadUserRoles = vi.fn();

vi.mock("./zitadel-management.js", () => ({
  listProjectRoles: (...args: unknown[]) => mockListProjectRoles(...args),
  readUserRoles: (...args: unknown[]) => mockReadUserRoles(...args),
}));

vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const {
  checkAddedRoles,
  holderCount,
  loadRoleDirectory,
  roleStatus,
  rolesAddedBySave,
  UnknownProjectRoleError,
} = await import("./project-role-check.js");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("loadRoleDirectory", () => {
  it("counts each person once per role in the caller's organisation", async () => {
    mockListProjectRoles.mockResolvedValue(["admin", "legal"]);
    mockReadUserRoles.mockResolvedValue({
      rolesByUserId: new Map([
        ["u-1", ["admin", "admin"]],
        ["u-2", ["legal", "admin"]],
      ]),
      complete: true,
    });

    const dir = await loadRoleDirectory("org-1");

    expect(mockReadUserRoles).toHaveBeenCalledWith("org-1");
    expect(holderCount("admin", dir)).toBe(2);
    expect(holderCount("legal", dir)).toBe(1);
  });

  it("treats an empty project role list as unreadable, not as a project with no roles", async () => {
    mockListProjectRoles.mockResolvedValue([]);

    const dir = await loadRoleDirectory("org-1");

    expect(dir).toEqual({ defined: null, holders: null });
    expect(mockReadUserRoles).not.toHaveBeenCalled();
  });

  it("keeps the defined roles but no holder counts when the organisation's grants were read in part", async () => {
    mockListProjectRoles.mockResolvedValue(["legal"]);
    mockReadUserRoles.mockResolvedValue({
      rolesByUserId: new Map([["u-1", ["legal"]]]),
      complete: false,
    });

    const dir = await loadRoleDirectory("org-1");

    expect(dir.defined).toEqual(new Set(["legal"]));
    expect(dir.holders).toBeNull();
    expect(roleStatus("legal", dir)).toBe("unverified");
  });

  it("does not read any organisation's holders when the caller has no organisation", async () => {
    mockListProjectRoles.mockResolvedValue(["legal"]);

    const dir = await loadRoleDirectory(undefined);

    expect(mockReadUserRoles).not.toHaveBeenCalled();
    expect(dir.holders).toBeNull();
  });

  it("returns unreadable rather than throwing when the identity provider fails", async () => {
    mockListProjectRoles.mockRejectedValue(new Error("down"));

    await expect(loadRoleDirectory("org-1")).resolves.toEqual({
      defined: null,
      holders: null,
    });
  });
});

describe("roleStatus", () => {
  const dir = {
    defined: new Set(["admin", "auditor"]),
    holders: new Map([["admin", 3]]),
  };

  it("names a role held, held by nobody, not defined, or unverified", () => {
    expect(roleStatus("admin", dir)).toBe("held");
    expect(roleStatus("auditor", dir)).toBe("held_by_nobody");
    expect(roleStatus("ghost", dir)).toBe("not_defined");
    expect(roleStatus("admin", { defined: null, holders: null })).toBe(
      "unverified",
    );
  });
});

describe("rolesAddedBySave", () => {
  it("returns every name on a new transition and only the new names on an existing one", () => {
    const prior = new Map([["t-1", { allowedRoles: ["admin"] }]]);

    const added = rolesAddedBySave(
      [
        { id: "t-1", allowedRoles: ["admin", "legal"] },
        { id: "__new_1", allowedRoles: ["admin", "auditor"] },
      ],
      prior,
    );

    expect(added.sort()).toEqual(["admin", "auditor", "legal"]);
  });

  it("returns nothing when every name was already there", () => {
    const prior = new Map([["t-1", { allowedRoles: ["ghost"] }]]);

    expect(
      rolesAddedBySave([{ id: "t-1", allowedRoles: ["ghost"] }], prior),
    ).toEqual([]);
  });
});

describe("checkAddedRoles", () => {
  const dir = {
    defined: new Set(["admin", "auditor"]),
    holders: new Map([["admin", 1]]),
  };

  it("throws with every undefined name", () => {
    expect(() => checkAddedRoles(["admin", "x", "y"], dir)).toThrow(
      UnknownProjectRoleError,
    );
    try {
      checkAddedRoles(["x", "y", "x"], dir);
    } catch (err) {
      expect(
        (err as InstanceType<typeof UnknownProjectRoleError>).roles,
      ).toEqual(["x", "y"]);
    }
  });

  it("warns for a defined role that nobody holds and accepts it", () => {
    expect(checkAddedRoles(["auditor"], dir)).toEqual({
      verified: true,
      warnings: [{ code: "ROLE_HELD_BY_NOBODY", role: "auditor" }],
    });
  });

  it("checks nothing and says so when the project's roles are unreadable", () => {
    expect(
      checkAddedRoles(["anything"], { defined: null, holders: null }),
    ).toEqual({ verified: false, warnings: [] });
  });

  it("reports verified when the save adds no role names", () => {
    expect(checkAddedRoles([], { defined: null, holders: null })).toEqual({
      verified: true,
      warnings: [],
    });
  });
});
