import { ORG_ID_CLAIM, roleKeysFromClaims } from "../claims.js";
import { introspectToken } from "../introspection.js";
import { identityFromZitadelClaims, text } from "./zitadel-claims.js";
import {
  verifyJwt,
  verifyJwtForIssuer,
  verifyJwtWithAudience,
} from "../jwks.js";
import * as management from "../zitadel-management.js";
import {
  IDENTITY_CAPABILITIES,
  type ClaimMappingOptions,
  type IdentityProvider,
  type IntrospectedIdentity,
  type VerifiedIdentity,
} from "./types.js";

/**
 * The Zitadel adapter (ADR-032 Decision 1): the existing Zitadel code behind the neutral interface,
 * unchanged. The callers move in slices (verify, roles, users, organisations,
 * service keys), each its own pull request with no behaviour change.
 */

function fromVerified(
  claims: Readonly<Record<string, unknown>> | null,
  options?: ClaimMappingOptions,
): VerifiedIdentity | null {
  return claims === null ? null : identityFromZitadelClaims(claims, options);
}

async function introspect(token: string): Promise<IntrospectedIdentity> {
  const result = await introspectToken(token);
  const organisationId = text(result[ORG_ID_CLAIM]);
  const email = text(result.email);
  const subject = text(result.sub);
  return {
    active: result.active,
    ...(subject !== null ? { subject } : {}),
    ...(email !== null ? { email } : {}),
    ...(organisationId !== null ? { organisationId } : {}),
    ...(result.active ? { roles: roleKeysFromClaims({ ...result }) } : {}),
  };
}

export { identityFromZitadelClaims };

/** Looks the function up when it is called, so loading the adapter touches nothing in the module. */
function atCallTime<A extends unknown[], R>(
  pick: () => (...args: A) => R,
): (...args: A) => R {
  return (...args) => pick()(...args);
}

export const zitadelAdapter: IdentityProvider = {
  id: "zitadel",
  capabilities: new Set(IDENTITY_CAPABILITIES),
  verify: {
    token: async (token) => fromVerified(await verifyJwt(token)),
    tokenForAudience: async (token, audience, options) =>
      fromVerified(await verifyJwtWithAudience(token, audience), options),
    tokenForIssuer: async (token, issuer, audience, options) =>
      fromVerified(
        await verifyJwtForIssuer(token, issuer, audience, options?.tenantId),
        options,
      ),
    introspect,
    identityFromClaims: identityFromZitadelClaims,
  },
  roles: {
    listProjectRoles: atCallTime(() => management.listProjectRoles),
    readUserRoles: atCallTime(() => management.readUserRoles),
    listUserRolesByUserId: atCallTime(() => management.listUserRolesByUserId),
    listUserIdsWithRole: atCallTime(() => management.listUserIdsWithRole),
    authorizeUser: atCallTime(() => management.authorizeUser),
    ensureSandboxUserRoles: atCallTime(() => management.ensureSandboxUserRoles),
  },
  users: {
    getUserById: atCallTime(() => management.getUserById),
    readUserState: atCallTime(() => management.readUserState),
    listOrgUsers: atCallTime(() => management.listOrgUsers),
    createHumanUser: atCallTime(() => management.createHumanUser),
    deleteUser: atCallTime(() => management.deleteUser),
    invalidateUserCache: atCallTime(() => management.invalidateUserCache),
  },
  organisations: {
    createOrg: atCallTime(() => management.createOrg),
    deleteOrg: atCallTime(() => management.deleteOrg),
    grantProjectToOrg: atCallTime(() => management.grantProjectToOrg),
    getOrgMetadataForUser: atCallTime(() => management.getOrgMetadataForUser),
    setUserOrgMetadata: atCallTime(() => management.setUserOrgMetadata),
  },
  serviceKeys: {
    listMachineKeys: atCallTime(() => management.listMachineKeys),
  },
};
