import type {
  CreateHumanUserInput,
  CreateHumanUserConflict,
  CreateHumanUserFailure,
  CreateHumanUserResult,
  CreateOrgConflict,
  CreateOrgFailure,
  CreateOrgResult,
  ListMachineKeysResult,
  OrgMetadata,
  OrgUser,
  SANDBOX_GRANTED_ROLE_KEYS,
  UserRoleList,
  UserStateRead,
} from "../zitadel-management.js";

/**
 * The provider-neutral interface between OpenWind and an identity provider (ADR-032 Decision 1). Callers
 * use this, never a provider's own module, so a customer who needs another OpenID Connect provider means a
 * new adapter and not a change to every caller. Zitadel is the only adapter (Stage 1); the contract tests
 * in `contract-suite.ts` are the definition of "an adapter".
 */

/**
 * What an adapter says it can do (ADR-032 Decision 5). The contract suite checks the declaration against
 * behaviour, so an adapter cannot claim an operation it does not perform.
 */
export const IDENTITY_CAPABILITIES = [
  "verify",
  "introspect",
  "roles.read",
  "roles.grant",
  "users.read",
  "users.create",
  "users.delete",
  "organisations.create",
  "organisations.delete",
  "organisations.metadata",
  "serviceKeys.read",
] as const;
export type IdentityCapability = (typeof IDENTITY_CAPABILITIES)[number];

/**
 * Operations a tenant with users cannot run without (ADR-032 Decision 5): every tenant with users holds
 * personal data, and erasure and purge delete the person's provider account (ADR-001 MT-01, 30 days).
 * An adapter missing one of these is refused for such a tenant, never skipped.
 */
export const REQUIRED_FOR_ERASURE: readonly IdentityCapability[] = [
  "verify",
  "users.delete",
  "organisations.delete",
];

/**
 * The operations an adapter lacks that a tenant holding personal data cannot do without. Empty means the
 * adapter may serve such a tenant; anything else means refuse, because erasure and purge would otherwise
 * leave the person's provider account behind (ADR-032 Decision 5).
 */
export function missingForErasure(
  provider: Pick<IdentityProvider, "capabilities">,
): IdentityCapability[] {
  return REQUIRED_FOR_ERASURE.filter((c) => !provider.capabilities.has(c));
}

/**
 * What verifying a token yields (ADR-032 Decision 2). The mapping from a provider's claims to this shape
 * is the adapter's job; callers, workflow guards and department roles read only the shape.
 */
export interface VerifiedIdentity {
  subject: string;
  /** The person's organisation; null for an identity that has none (a platform operator). */
  organisationId: string | null;
  /** The roles held in that organisation. */
  roles: string[];
  /** The audiences the token was minted for. */
  audience: string[];
  email: string | null;
  /** The name to show: the name claim, else given and family name, else the email, else the subject. */
  displayName: string;
  /** How the person authenticated (what `hasMfaFactor` reads from `amr`). Dormant today; kept for MFA. */
  authenticationMethods: string[];
  /** When the token was issued, in seconds since the epoch; a freshness rule of the caller reads it. */
  issuedAt: number | null;
  /** When it stops being valid; a connection that outlives the request closes then. */
  expiresAt: number | null;
}

/** An introspection answer in the neutral shape; `active: false` is a revoked or expired token. */
export interface IntrospectedIdentity {
  active: boolean;
  subject?: string;
  email?: string;
  organisationId?: string;
  roles?: string[];
}

/** How an adapter reads a provider's claims into the neutral shape. */
export interface ClaimMappingOptions {
  /**
   * The claim that names the organisation, or several tried in order, for a token from an issuer that does
   * not use the default one.
   */
  organisationClaim?: string | readonly string[];
}

export type SandboxRoleKey = (typeof SANDBOX_GRANTED_ROLE_KEYS)[number];

export interface IdentityVerify {
  /** Verifies a token minted for OpenWind itself. Null when it is not valid. */
  token(token: string): Promise<VerifiedIdentity | null>;
  /** Verifies a token against a caller-supplied audience (a partner key's own application, ADR-012). */
  tokenForAudience(
    token: string,
    audience: string,
    options?: ClaimMappingOptions,
  ): Promise<VerifiedIdentity | null>;
  /** Verifies a token from a specific external issuer (partner key external-org mapping). */
  tokenForIssuer(
    token: string,
    issuer: string,
    audience: string,
    options?: ClaimMappingOptions & { tenantId?: string },
  ): Promise<VerifiedIdentity | null>;
  /** Asks the provider whether an opaque or possibly revoked token is still active. */
  introspect(token: string): Promise<IntrospectedIdentity>;
  /** The claim mapping on its own, so a test or a caller holding claims can reach the neutral shape. */
  identityFromClaims(
    claims: Readonly<Record<string, unknown>>,
    options?: ClaimMappingOptions,
  ): VerifiedIdentity | null;
}

export interface IdentityRoles {
  /** Every role the project defines. */
  listProjectRoles(): Promise<string[]>;
  /** The roles of every user of the organisation who holds one; check `complete` before trusting a miss. */
  readUserRoles(organisationId: string): Promise<UserRoleList>;
  listUserRolesByUserId(organisationId: string): Promise<Map<string, string[]>>;
  /** The users of the organisation who hold the role. */
  listUserIdsWithRole(
    organisationId: string,
    roleKey: string,
  ): Promise<Set<string>>;
  /** Grants roles to a user, replacing none. */
  authorizeUser(
    userId: string,
    organisationId: string,
    roleKeys: SandboxRoleKey[],
  ): Promise<boolean>;
  /** The same for a sandbox user, with the guards that the organisation is a sandbox and the user is its own. */
  ensureSandboxUserRoles(
    userId: string,
    organisationId: string,
    roleKeys: SandboxRoleKey[],
  ): Promise<boolean>;
}

export interface IdentityUsers {
  getUserById(
    userId: string,
    options?: { fresh?: boolean },
  ): Promise<OrgUser | null>;
  /** The live state of a user, telling "does not exist" from "could not be read". */
  readUserState(userId: string): Promise<UserStateRead>;
  listOrgUsers(organisationId: string): Promise<OrgUser[]>;
  createHumanUser(
    input: CreateHumanUserInput,
  ): Promise<
    CreateHumanUserResult | CreateHumanUserConflict | CreateHumanUserFailure
  >;
  /** Deletes the person's provider account; erasure depends on it (ADR-001 MT-01). */
  deleteUser(userId: string): Promise<boolean>;
  /** Drops cached user lookups. */
  invalidateUserCache(): void;
}

export interface IdentityOrganisations {
  createOrg(
    name: string,
  ): Promise<CreateOrgResult | CreateOrgConflict | CreateOrgFailure>;
  deleteOrg(organisationId: string): Promise<boolean>;
  /** Makes the project available to the organisation. */
  grantProjectToOrg(organisationId: string): Promise<boolean>;
  /** The org-chart metadata of a user, implemented once here (ADR-032 Decision 1). */
  getOrgMetadataForUser(
    userId: string,
    tenantId?: string,
  ): Promise<OrgMetadata>;
  setUserOrgMetadata(
    userId: string,
    metadata: Partial<OrgMetadata>,
  ): Promise<boolean>;
}

export interface IdentityServiceKeys {
  listMachineKeys(userId: string): Promise<ListMachineKeysResult>;
}

export interface IdentityProvider {
  /** The value of the selecting setting that chooses this adapter. */
  readonly id: string;
  readonly capabilities: ReadonlySet<IdentityCapability>;
  readonly verify: IdentityVerify;
  readonly roles: IdentityRoles;
  readonly users: IdentityUsers;
  readonly organisations: IdentityOrganisations;
  readonly serviceKeys: IdentityServiceKeys;
}
