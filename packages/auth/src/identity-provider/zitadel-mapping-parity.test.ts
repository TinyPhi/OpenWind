import { describe, expect, it } from "vitest";

import { ORG_ID_CLAIM, ROLES_CLAIM } from "../claims.js";
import { extractPlatformAdminContext } from "../jwks.js";
import { identityFromZitadelClaims } from "./zitadel-adapter.js";

const roles = (...keys: string[]): Record<string, unknown> =>
  Object.fromEntries(keys.map((k) => [k, { "org-1": "example.test" }]));

/**
 * The callers move to the neutral identity shape (ADR-032 slice S1) with no behaviour change, so the
 * adapter's mapping must give the values the existing context extractors give, empty claims included.
 */
// Claims in; the e-mail and display name the context carried before the mapping moved to the adapter.
const CASES: Array<[string, Record<string, unknown>, string, string]> = [
  [
    "a name claim",
    { name: "Ada Lovelace", email: "ada@example.test" },
    "ada@example.test",
    "Ada Lovelace",
  ],
  [
    "given and family name",
    { given_name: "Ada", family_name: "Lovelace" },
    "",
    "Ada Lovelace",
  ],
  ["given name only", { given_name: "Ada" }, "", "Ada"],
  [
    "email only",
    { email: "ada@example.test" },
    "ada@example.test",
    "ada@example.test",
  ],
  ["no profile claims", {}, "", "user-1"],
  [
    "an empty name",
    { name: "", email: "ada@example.test" },
    "ada@example.test",
    "",
  ],
  ["an empty email and no name", { email: "" }, "", ""],
  [
    "empty given and family names",
    { given_name: "", family_name: "" },
    "",
    "user-1",
  ],
];

describe("Zitadel claim mapping keeps the platform-admin context", () => {
  it.each(CASES)("%s", (_label, profile, email, displayName) => {
    const context = extractPlatformAdminContext({
      sub: "user-1",
      [ORG_ID_CLAIM]: "org-1",
      [ROLES_CLAIM]: roles("platform_admin"),
      ...profile,
    });
    expect(context).toEqual({
      userId: "user-1",
      roles: ["platform_admin"],
      email,
      displayName,
    });
  });
});

describe("claim mapping for callers that moved to the adapter", () => {
  const base = { sub: "u1" };

  it("tries several organisation claims in order", () => {
    const names = ["urn:zitadel:iam:user:resourceowner:id", "org_id"];
    const both = {
      ...base,
      "urn:zitadel:iam:user:resourceowner:id": "a",
      org_id: "b",
    };
    expect(
      identityFromZitadelClaims(both, { organisationClaim: names })
        ?.organisationId,
    ).toBe("a");
    expect(
      identityFromZitadelClaims(
        { ...base, org_id: "b" },
        { organisationClaim: names },
      )?.organisationId,
    ).toBe("b");
  });

  it("does not fall back to another claim when one name is given", () => {
    expect(
      identityFromZitadelClaims(
        { ...base, "urn:zitadel:iam:user:resourceowner:id": "a" },
        { organisationClaim: "org_id" },
      )?.organisationId,
    ).toBeNull();
  });

  it("reports when the token was issued, and null when it does not say", () => {
    expect(identityFromZitadelClaims({ ...base, iat: 1700 })?.issuedAt).toBe(
      1700,
    );
    expect(identityFromZitadelClaims(base)?.issuedAt).toBeNull();
    expect(
      identityFromZitadelClaims({ ...base, iat: "1700" })?.issuedAt,
    ).toBeNull();
  });
});
