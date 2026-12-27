import { describe, expect, it, vi } from "vitest";

const mockWithTenantContext = vi.fn();
vi.mock("@platform/db", () => ({
  tenantSettings: {},
  withTenantContext: (...args: unknown[]) => mockWithTenantContext(...args),
}));
vi.mock("drizzle-orm", () => ({ eq: () => ({}) }));

import {
  hidesMemberDetails,
  namesOnly,
  safeMemberName,
} from "./member-details.js";

const caller = (...roles: string[]) => ({
  userId: "u1",
  tenantId: "t1",
  roles,
  email: "",
  displayName: "u1",
});

describe("hidesMemberDetails (#1687)", () => {
  it("never hides from an admin or an agent, and reads nothing for them", async () => {
    expect(await hidesMemberDetails(caller("admin"))).toBe(false);
    expect(await hidesMemberDetails(caller("user", "agent"))).toBe(false);
    expect(mockWithTenantContext).not.toHaveBeenCalled();
  });

  it("follows the tenant setting for a plain user, visible when there is no row", async () => {
    mockWithTenantContext.mockResolvedValueOnce([]);
    expect(await hidesMemberDetails(caller("user"))).toBe(false);
    mockWithTenantContext.mockResolvedValueOnce([{ visible: true }]);
    expect(await hidesMemberDetails(caller("user"))).toBe(false);
    mockWithTenantContext.mockResolvedValueOnce([{ visible: false }]);
    expect(await hidesMemberDetails(caller("user"))).toBe(true);
  });
});

describe("what stays when details are hidden", () => {
  it("replaces a name that is an address", () => {
    expect(safeMemberName("Asha Rao", "user-1234")).toBe("Asha Rao");
    expect(safeMemberName("asha@example.test", "user-1234")).toBe(
      "Member 1234",
    );
  });

  it("blanks e-mail, title and department at every depth, keeping the tree", () => {
    const person = {
      userId: "user-1234",
      name: "asha@example.test",
      title: "Lead",
      department: "Legal",
      email: "asha@example.test",
    };
    const blank = {
      userId: "user-1234",
      name: "Member 1234",
      title: "",
      department: "",
      email: "",
    };
    expect(
      namesOnly({ root: person, nodesByParentId: { a: [person] } }),
    ).toEqual({ root: blank, nodesByParentId: { a: [blank] } });
    expect(namesOnly(null)).toBeNull();
  });
});
