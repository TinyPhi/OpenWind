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
const CASES: Array<[string, Record<string, unknown>]> = [
  ["a name claim", { name: "Ada Lovelace", email: "ada@example.test" }],
  ["given and family name", { given_name: "Ada", family_name: "Lovelace" }],
  ["given name only", { given_name: "Ada" }],
  ["email only", { email: "ada@example.test" }],
  ["no profile claims", {}],
  ["an empty name", { name: "", email: "ada@example.test" }],
  ["an empty email and no name", { email: "" }],
  ["empty given and family names", { given_name: "", family_name: "" }],
];

describe("Zitadel claim mapping matches the platform-admin context extractor", () => {
  it.each(CASES)("%s", (_label, profile) => {
    const claims = {
      sub: "user-1",
      [ORG_ID_CLAIM]: "org-1",
      [ROLES_CLAIM]: roles("platform_admin"),
      ...profile,
    };
    const existing = extractPlatformAdminContext(claims);
    const neutral = identityFromZitadelClaims(claims);
    expect(neutral).not.toBeNull();
    expect({
      userId: neutral?.subject,
      roles: neutral?.roles,
      email: neutral?.email ?? "",
      displayName: neutral?.displayName,
    }).toEqual(existing);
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
