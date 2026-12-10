/**
 * The identity provider's claim names, read in one place (docs/specs/identity-provider-requirements.md,
 * T1). Zitadel's are the defaults. A provider that names the organisation or the roles differently needs
 * its names here, not a new copy of the parsing in every caller.
 */

/** The roles claim: an object keyed by role name. */
export const ROLES_CLAIM = "urn:zitadel:iam:org:project:roles";

/** The organisation the user belongs to; resolves to a tenant through `tenants.zitadel_org_id`. */
export const ORG_ID_CLAIM = "urn:zitadel:iam:user:resourceowner:id";

type Claims = Readonly<Record<string, unknown>> | null | undefined;

/** Role names in a token's claims. Anything that is not an object of roles reads as no roles. */
export function roleKeysFromClaims(claims: Claims): string[] {
  const claim = claims?.[ROLES_CLAIM];
  if (typeof claim !== "object" || claim === null || Array.isArray(claim))
    return [];
  return Object.keys(claim);
}

/** The organisation id in a token's claims, or undefined when absent or not a non-empty string. */
export function orgIdFromClaims(claims: Claims): string | undefined {
  const value = claims?.[ORG_ID_CLAIM];
  return typeof value === "string" && value !== "" ? value : undefined;
}
