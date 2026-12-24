import { describe, it, expect } from "vitest";
import {
  roleNoticeFromInstall,
  roleNoticeFromSave,
} from "./workflow-roles-client.js";

describe("roleNoticeFromSave", () => {
  it("returns nothing when every role is defined and held", () => {
    expect(
      roleNoticeFromSave({
        meta: { roleCheck: { verified: true, warnings: [] } },
      }),
    ).toBeNull();
  });

  it("lists the roles nobody holds yet", () => {
    expect(
      roleNoticeFromSave({
        meta: {
          roleCheck: {
            verified: true,
            warnings: [{ role: "auditor" }, { role: "legal" }],
          },
        },
      }),
    ).toEqual({ verified: true, heldByNobody: ["auditor", "legal"] });
  });

  it("says the roles were not checked when the response is unverified", () => {
    expect(
      roleNoticeFromSave({
        meta: { roleCheck: { verified: false, warnings: [] } },
      }),
    ).toEqual({ verified: false, heldByNobody: [] });
  });

  it("returns nothing for a response with no role check", () => {
    expect(roleNoticeFromSave({ data: {} })).toBeNull();
    expect(roleNoticeFromSave(undefined)).toBeNull();
  });
});

describe("roleNoticeFromInstall", () => {
  it("returns nothing when the module's roles are all usable", () => {
    expect(
      roleNoticeFromInstall({
        data: { roles: { verified: true, notDefined: [], heldByNobody: [] } },
      }),
    ).toBeNull();
  });

  it("returns the roles no one can use and the roles nobody holds", () => {
    expect(
      roleNoticeFromInstall({
        data: {
          roles: { verified: true, notDefined: ["x"], heldByNobody: ["y"] },
        },
      }),
    ).toEqual({ verified: true, notDefined: ["x"], heldByNobody: ["y"] });
  });

  it("returns nothing when the response carries no roles", () => {
    expect(roleNoticeFromInstall({ data: { slug: "a" } })).toBeNull();
  });
});
