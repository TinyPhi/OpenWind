import { ORG_ID_CLAIM, roleKeysFromClaims } from "../claims.js";
import type { ClaimMappingOptions, VerifiedIdentity } from "./types.js";

/**
 * Zitadel's claim mapping, apart from the adapter so that jwks.ts can build its contexts from the same
 * neutral shape without importing the adapter, which imports jwks.ts.
 */

export function text(value: unknown): string | null {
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

function organisationFrom(
  claims: Readonly<Record<string, unknown>>,
  names: ClaimMappingOptions["organisationClaim"] = ORG_ID_CLAIM,
): string | null {
  for (const name of typeof names === "string" ? [names] : names) {
    const value = text(claims[name]);
    if (value !== null) return value;
  }
  return null;
}

/**
 * Zitadel's claims to the neutral shape. The organisation comes from the claim or claims named in
 * `options`, in order, or Zitadel's own resource-owner claim; the caller chooses the names, because a token from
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
    organisationId: organisationFrom(claims, options.organisationClaim),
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
    issuedAt: typeof claims["iat"] === "number" ? claims["iat"] : null,
    expiresAt: typeof claims["exp"] === "number" ? claims["exp"] : null,
  };
}
