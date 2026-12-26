/**
 * The contract has teeth: a deliberately permissive adapter, one that accepts every token and reports every
 * token active, fails exactly the checks that exist to catch that (ADR-032 Decision 3).
 */
import { describe, it, expect } from "vitest";
import {
  identityProviderContract,
  type ContractHarness,
  type TokenSpec,
} from "./contract-suite.js";
import { identityFromZitadelClaims } from "./zitadel-adapter.js";
import {
  IDENTITY_CAPABILITIES,
  type IdentityProvider,
  type VerifiedIdentity,
} from "./types.js";

function decode(token: string): VerifiedIdentity {
  const spec = JSON.parse(token) as TokenSpec;
  return {
    subject: spec.subject ?? "user-1",
    organisationId: spec.organisationId ?? null,
    roles: spec.roles ?? [],
    audience: [spec.audience ?? "platform-api"],
    email: null,
    displayName: spec.subject ?? "user-1",
    authenticationMethods: [],
  };
}

const unreachable = (): never => {
  throw new Error("not used by the contract");
};

const permissive: IdentityProvider = {
  id: "permissive-stub",
  capabilities: new Set(IDENTITY_CAPABILITIES),
  verify: {
    // Accepts anything: no signature, expiry, issuer or audience check.
    token: (token) => Promise.resolve(decode(token)),
    tokenForAudience: (token) => Promise.resolve(decode(token)),
    tokenForIssuer: (token) => Promise.resolve(decode(token)),
    // Reports everything active, so a revoked token is still accepted.
    introspect: () => Promise.resolve({ active: true }),
    identityFromClaims: identityFromZitadelClaims,
  },
  roles: {
    listProjectRoles: unreachable,
    readUserRoles: unreachable,
    listUserRolesByUserId: unreachable,
    listUserIdsWithRole: unreachable,
    authorizeUser: unreachable,
    ensureSandboxUserRoles: unreachable,
  },
  users: {
    getUserById: unreachable,
    readUserState: unreachable,
    listOrgUsers: unreachable,
    createHumanUser: unreachable,
    deleteUser: unreachable,
    invalidateUserCache: unreachable,
  },
  organisations: {
    createOrg: unreachable,
    deleteOrg: unreachable,
    grantProjectToOrg: unreachable,
    getOrgMetadataForUser: unreachable,
    setUserOrgMetadata: unreachable,
  },
  serviceKeys: { listMachineKeys: unreachable },
};

const harness: ContractHarness = {
  provider: permissive,
  audience: "platform-api",
  organisationId: "org-1",
  otherOrganisationId: "org-2",
  mint: (spec) => Promise.resolve(JSON.stringify(spec)),
  revoke: () => undefined,
  claimShapes: ({ subject, organisationId, roles }) => ({
    primary: {
      sub: subject,
      "urn:zitadel:iam:user:resourceowner:id": organisationId,
      "urn:zitadel:iam:org:project:roles": Object.fromEntries(
        roles.map((r) => [r, {}]),
      ),
    },
    partner: {
      sub: subject,
      org_id: organisationId,
      "urn:zitadel:iam:org:project:roles": Object.fromEntries(
        roles.map((r) => [r, {}]),
      ),
    },
    partnerOrganisationClaim: "org_id",
  }),
};

describe("a permissive adapter against the identity provider contract", () => {
  it("fails every check that exists to catch a permissive adapter, and only those", async () => {
    const failed: string[] = [];
    for (const check of identityProviderContract(harness)) {
      try {
        await check.run();
      } catch {
        failed.push(check.name);
      }
    }
    expect(failed).toEqual([
      "rejects an expired token",
      "rejects a token from the wrong issuer",
      "rejects a token minted for the wrong audience",
      "checks a caller-supplied audience, and rejects a different one",
      "rejects an unsigned token",
      "rejects a token signed by a key the provider does not trust",
      "reports a token that introspection says is revoked or inactive as inactive",
    ]);
  });

  it("an adapter that cannot delete accounts is not allowed to serve a tenant with personal data", async () => {
    const { missingForErasure } = await import("./types.js");
    const noDelete: IdentityProvider = {
      ...permissive,
      capabilities: new Set(
        IDENTITY_CAPABILITIES.filter((c) => c !== "users.delete"),
      ),
    };
    expect(missingForErasure(noDelete)).toEqual(["users.delete"]);
    expect(missingForErasure(permissive)).toEqual([]);
  });
});
