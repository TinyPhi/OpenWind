import { ORG_ID_CLAIM, roleKeysFromClaims } from "../claims.js";
import { introspectToken } from "../introspection.js";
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
 * unchanged. Nothing calls it yet; the callers move in slices (verify, roles, users, organisations,
 * service keys), each its own pull request with no behaviour change.
 */

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function anyText(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function stringList(value: unknown): string[] {
  if (typeof value === "string") return value === "" ? [] : [value];
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === "string" && v !== "");
}

/**
 * Zitadel's claims to the neutral shape. The organisation comes from the claim named in `options`, or
 * Zitadel's own resource-owner claim; it is never searched across several names here, because a token from
 * an external issuer must use that issuer's own claim name (docs/specs/third-party-key-external-org-mapping.md).
 */
export function identityFromZitadelClaims(
  claims: Readonly<Record<string, unknown>>,
  options: ClaimMappingOptions = {},
): VerifiedIdentity | null {
  const subject = text(claims["sub"]);
  if (subject === null) return null;
  const email = text(claims["email"]);
  const given = text(claims["given_name"]);
  const family = text(claims["family_name"]);
  const joined = [given, family].filter(Boolean).join(" ");
  return {
    subject,
    organisationId: text(claims[options.organisationClaim ?? ORG_ID_CLAIM]),
    roles: roleKeysFromClaims(claims),
    audience: stringList(claims["aud"]),
    email,
    // An empty `name` or `email` claim is kept, not skipped, as the context extractors in jwks.ts do.
    displayName:
      anyText(claims["name"]) ??
      (joined || null) ??
      anyText(claims["email"]) ??
      subject,
    authenticationMethods: stringList(claims["amr"]),
  };
}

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

export const zitadelAdapter: IdentityProvider = {
  id: "zitadel",
  capabilities: new Set(IDENTITY_CAPABILITIES),
  verify: {
    token: async (token) => fromVerified(await verifyJwt(token)),
    tokenForAudience: async (token, audience) =>
      fromVerified(await verifyJwtWithAudience(token, audience)),
    tokenForIssuer: async (token, issuer, audience, options) =>
      fromVerified(
        await verifyJwtForIssuer(token, issuer, audience, options?.tenantId),
        options,
      ),
    introspect,
    identityFromClaims: identityFromZitadelClaims,
  },
  roles: {
    listProjectRoles: management.listProjectRoles,
    readUserRoles: management.readUserRoles,
    listUserRolesByUserId: management.listUserRolesByUserId,
    listUserIdsWithRole: management.listUserIdsWithRole,
    authorizeUser: management.authorizeUser,
    ensureSandboxUserRoles: management.ensureSandboxUserRoles,
  },
  users: {
    getUserById: management.getUserById,
    readUserState: management.readUserState,
    listOrgUsers: management.listOrgUsers,
    createHumanUser: management.createHumanUser,
    deleteUser: management.deleteUser,
    invalidateUserCache: management.invalidateUserCache,
  },
  organisations: {
    createOrg: management.createOrg,
    deleteOrg: management.deleteOrg,
    grantProjectToOrg: management.grantProjectToOrg,
    getOrgMetadataForUser: management.getOrgMetadataForUser,
    setUserOrgMetadata: management.setUserOrgMetadata,
  },
  serviceKeys: {
    listMachineKeys: management.listMachineKeys,
  },
};
