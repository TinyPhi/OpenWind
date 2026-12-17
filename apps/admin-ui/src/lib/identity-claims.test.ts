import { describe, expect, it } from "vitest";
import authClaimsSource from "../../../../packages/auth/src/claims.ts?raw";
import { ROLES_CLAIM, rolesFromProfile } from "./identity-claims.js";

describe("ROLES_CLAIM", () => {
  it("is the same string as in @platform/auth (the UI cannot import it)", () => {
    const match = /export const ROLES_CLAIM = "([^"]+)"/.exec(authClaimsSource);
    expect(match?.[1]).toBe(ROLES_CLAIM);
  });
});

describe("rolesFromProfile", () => {
  it("returns the role names", () => {
    expect(
      rolesFromProfile({ [ROLES_CLAIM]: { admin: { "1": "x" }, agent: {} } }),
    ).toEqual(["admin", "agent"]);
  });

  it("reads a missing profile, a missing claim or a claim that is not an object as no roles", () => {
    expect(rolesFromProfile(undefined)).toEqual([]);
    expect(rolesFromProfile(null)).toEqual([]);
    expect(rolesFromProfile({})).toEqual([]);
    for (const bad of ["admin", 3, true, ["admin"], null]) {
      expect(rolesFromProfile({ [ROLES_CLAIM]: bad })).toEqual([]);
    }
  });
});
