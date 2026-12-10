import { describe, expect, it } from "vitest";
import {
  ORG_ID_CLAIM,
  orgIdFromClaims,
  ROLES_CLAIM,
  roleKeysFromClaims,
} from "./claims.js";

describe("roleKeysFromClaims", () => {
  it("returns the role names of Zitadel's roles claim", () => {
    expect(
      roleKeysFromClaims({
        [ROLES_CLAIM]: { admin: { "123": "example.test" }, agent: {} },
      }),
    ).toEqual(["admin", "agent"]);
  });

  it("reads a missing claim, a missing token and anything that is not an object as no roles", () => {
    expect(roleKeysFromClaims({})).toEqual([]);
    expect(roleKeysFromClaims(undefined)).toEqual([]);
    expect(roleKeysFromClaims(null)).toEqual([]);
    for (const bad of ["admin", 7, true, ["admin"], null]) {
      expect(roleKeysFromClaims({ [ROLES_CLAIM]: bad })).toEqual([]);
    }
  });

  it("does not read a role from a differently named claim", () => {
    expect(roleKeysFromClaims({ roles: { admin: {} } })).toEqual([]);
  });
});

describe("orgIdFromClaims", () => {
  it("returns the organisation id", () => {
    expect(orgIdFromClaims({ [ORG_ID_CLAIM]: "386221592826937347" })).toBe(
      "386221592826937347",
    );
  });

  it("returns undefined for a missing, empty or non-string value", () => {
    expect(orgIdFromClaims({})).toBeUndefined();
    expect(orgIdFromClaims(undefined)).toBeUndefined();
    for (const bad of ["", 12, { id: "x" }, ["x"], null]) {
      expect(orgIdFromClaims({ [ORG_ID_CLAIM]: bad })).toBeUndefined();
    }
  });
});
