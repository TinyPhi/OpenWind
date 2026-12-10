/**
 * The roles claim of the signed-in user's profile, read in one place (docs/specs/
 * identity-provider-requirements.md, T1). Zitadel's name is the default; a provider that names the
 * claim differently needs its name here, not a new copy of the parsing in every page. The claim is an
 * object keyed by role name, which oidc-client-ts types only as `unknown`.
 */
export const ROLES_CLAIM = "urn:zitadel:iam:org:project:roles";

type Profile = Readonly<Record<string, unknown>> | null | undefined;

/** The user's role names. A missing profile, a missing claim or a claim that is not an object reads as no roles. */
export function rolesFromProfile(profile: Profile): string[] {
  const claim = profile?.[ROLES_CLAIM];
  if (typeof claim !== "object" || claim === null || Array.isArray(claim))
    return [];
  return Object.keys(claim);
}
