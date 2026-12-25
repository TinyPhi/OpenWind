import assert from "node:assert/strict";
import {
  IDENTITY_CAPABILITIES,
  missingForErasure,
  type IdentityCapability,
  type IdentityProvider,
} from "./types.js";

/**
 * The contract every identity provider adapter must pass (ADR-032 Decision 3). It is the definition of "an
 * adapter": an adapter that passes it rejects what Zitadel's rejects. The cases are plain async functions,
 * so one adapter's test file runs them as tests and another test can run them against a deliberately
 * permissive stub and expect them to fail. They use `node:assert`, not a test runner, so any package's
 * test setup can run them.
 *
 * Not covered here, on purpose: `verify.tokenForIssuer` (an external issuer needs OpenID discovery and the
 * SSRF guard; slice S1 adds it when that caller moves) and the management operations beyond their
 * declaration (they are covered by the existing management tests, which this stage leaves unchanged).
 */

export interface TokenSpec {
  subject?: string;
  organisationId?: string;
  roles?: string[];
  audience?: string;
  issuer?: string;
  /** Seconds from now; negative mints an already-expired token. */
  expiresInSeconds?: number;
  /** `wrong-key`: signed by a key the provider does not trust. `unsigned`: no signature at all. */
  signature?: "valid" | "wrong-key" | "unsigned";
}

export interface ContractHarness {
  provider: IdentityProvider;
  /** The audience the provider's own tokens are minted for. */
  audience: string;
  organisationId: string;
  otherOrganisationId: string;
  /** Mints a token the way this provider's tokens look. */
  mint(spec: TokenSpec): Promise<string>;
  /** Makes the provider's introspection report the token inactive (revoked). */
  revoke(token: string): void | Promise<void>;
  /**
   * The same person as claims in two shapes: the provider's own organisation claim, and the claim a
   * partner's identity provider uses (ADR-012, `org_id`). Both must map to the same neutral identity.
   */
  claimShapes(input: {
    subject: string;
    organisationId: string;
    roles: string[];
  }): {
    primary: Record<string, unknown>;
    partner: Record<string, unknown>;
    partnerOrganisationClaim: string;
  };
}

export interface ContractCheck {
  name: string;
  run: () => void | Promise<void>;
}

const CAPABILITY_OPERATIONS: Record<
  IdentityCapability,
  (p: IdentityProvider) => unknown[]
> = {
  verify: (p) => [
    p.verify.token,
    p.verify.tokenForAudience,
    p.verify.tokenForIssuer,
  ],
  introspect: (p) => [p.verify.introspect],
  "roles.read": (p) => [
    p.roles.listProjectRoles,
    p.roles.readUserRoles,
    p.roles.listUserRolesByUserId,
    p.roles.listUserIdsWithRole,
  ],
  "roles.grant": (p) => [p.roles.authorizeUser, p.roles.ensureSandboxUserRoles],
  "users.read": (p) => [
    p.users.getUserById,
    p.users.readUserState,
    p.users.listOrgUsers,
  ],
  "users.create": (p) => [p.users.createHumanUser],
  "users.delete": (p) => [p.users.deleteUser],
  "organisations.create": (p) => [
    p.organisations.createOrg,
    p.organisations.grantProjectToOrg,
  ],
  "organisations.delete": (p) => [p.organisations.deleteOrg],
  "organisations.metadata": (p) => [
    p.organisations.getOrgMetadataForUser,
    p.organisations.setUserOrgMetadata,
  ],
  "serviceKeys.read": (p) => [p.serviceKeys.listMachineKeys],
};

export function identityProviderContract(h: ContractHarness): ContractCheck[] {
  const { provider } = h;
  const base = {
    subject: "user-1",
    organisationId: h.organisationId,
    roles: ["agent"],
    audience: h.audience,
  };

  return [
    {
      name: "accepts a valid token and returns the neutral identity",
      run: async () => {
        const identity = await provider.verify.token(await h.mint(base));
        assert.notEqual(identity, null);
        assert.equal(identity?.subject, "user-1");
        assert.equal(identity.organisationId, h.organisationId);
        assert.deepEqual(identity.roles, ["agent"]);
        assert.ok(identity.audience.includes(h.audience));
      },
    },
    {
      name: "rejects an expired token",
      run: async () => {
        const token = await h.mint({ ...base, expiresInSeconds: -3600 });
        assert.equal(await provider.verify.token(token), null);
      },
    },
    {
      name: "rejects a token from the wrong issuer",
      run: async () => {
        const token = await h.mint({
          ...base,
          issuer: "https://other-issuer.example",
        });
        assert.equal(await provider.verify.token(token), null);
      },
    },
    {
      name: "rejects a token minted for the wrong audience",
      run: async () => {
        const token = await h.mint({
          ...base,
          audience: "some-other-application",
        });
        assert.equal(await provider.verify.token(token), null);
      },
    },
    {
      name: "checks a caller-supplied audience, and rejects a different one",
      run: async () => {
        const token = await h.mint({ ...base, audience: "partner-app" });
        assert.notEqual(
          await provider.verify.tokenForAudience(token, "partner-app"),
          null,
        );
        assert.equal(
          await provider.verify.tokenForAudience(token, "another-app"),
          null,
        );
      },
    },
    {
      name: "rejects an unsigned token",
      run: async () => {
        const token = await h.mint({ ...base, signature: "unsigned" });
        assert.equal(await provider.verify.token(token), null);
      },
    },
    {
      name: "rejects a token signed by a key the provider does not trust",
      run: async () => {
        const token = await h.mint({ ...base, signature: "wrong-key" });
        assert.equal(await provider.verify.token(token), null);
      },
    },
    {
      name: "reports a token that introspection says is revoked or inactive as inactive",
      run: async () => {
        const live = await h.mint({ ...base, subject: "user-live" });
        assert.equal((await provider.verify.introspect(live)).active, true);
        const revoked = await h.mint({ ...base, subject: "user-revoked" });
        await h.revoke(revoked);
        assert.equal((await provider.verify.introspect(revoked)).active, false);
      },
    },
    {
      name: "reports a token from another organisation as that organisation, never as ours",
      run: async () => {
        const token = await h.mint({
          ...base,
          organisationId: h.otherOrganisationId,
        });
        const identity = await provider.verify.token(token);
        assert.equal(identity?.organisationId, h.otherOrganisationId);
        assert.notEqual(identity.organisationId, h.organisationId);
      },
    },
    {
      name: "maps both claim shapes to the same identity, and gives a token with no subject no identity",
      run: () => {
        const shapes = h.claimShapes({
          subject: "user-1",
          organisationId: h.organisationId,
          roles: ["agent", "admin"],
        });
        const primary = provider.verify.identityFromClaims(shapes.primary);
        const partner = provider.verify.identityFromClaims(shapes.partner, {
          organisationClaim: shapes.partnerOrganisationClaim,
        });
        assert.notEqual(primary, null);
        assert.notEqual(partner, null);
        assert.equal(partner?.subject, primary?.subject);
        assert.equal(partner?.organisationId, primary?.organisationId);
        assert.deepEqual(partner?.roles, primary?.roles);
        assert.equal(primary?.organisationId, h.organisationId);
        assert.equal(provider.verify.identityFromClaims({}), null);
        // The partner claim name is not searched when it is not asked for.
        assert.equal(
          provider.verify.identityFromClaims(shapes.partner)?.organisationId ??
            null,
          null,
        );
      },
    },
    {
      name: "falls back for the display name: name, then given and family name, then email, then subject",
      run: () => {
        const name = (c: Record<string, unknown>): string | undefined =>
          provider.verify.identityFromClaims({ sub: "s1", ...c })?.displayName;
        assert.equal(name({ name: "Ada L", email: "a@x.test" }), "Ada L");
        assert.equal(
          name({ given_name: "Ada", family_name: "Lovelace" }),
          "Ada Lovelace",
        );
        assert.equal(name({ email: "a@x.test" }), "a@x.test");
        assert.equal(name({}), "s1");
      },
    },
    {
      name: "declares only known capabilities, each with its operations present",
      run: () => {
        for (const capability of provider.capabilities) {
          assert.ok(IDENTITY_CAPABILITIES.includes(capability));
          for (const op of CAPABILITY_OPERATIONS[capability](provider)) {
            assert.equal(typeof op, "function");
          }
        }
      },
    },
    {
      name: "can serve a tenant with personal data only if it can delete accounts and organisations",
      run: () => {
        // The adapter must declare erasure support, or it is refused for such a tenant (fail closed).
        assert.deepEqual(missingForErasure(provider), []);
      },
    },
  ];
}
