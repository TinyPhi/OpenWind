export {
  requireAuth,
  requirePlatformAdmin,
  requireFreshMfa,
  requirePlatformAdminIdentity,
  requireRole,
  requireIntrospection,
  hashApiKey,
  hashApiKeyArgon2,
  lookupTenantIdByOrgId,
  resolveTenantIdForAuth,
  lookupOrgIdByTenantId,
  API_KEY_DEFAULT_TTL_DAYS,
  API_KEY_SERVICE_TTL_DAYS,
  API_KEY_PARTNER_TTL_DAYS,
  API_KEY_ROTATION_OVERLAP_HOURS,
  billingGate,
  resolveTenantPlan,
  resolveTenantIpAllowlist,
  checkIpInAllowlist,
  isTenantTrialActive,
  clientIpFrom,
  tenantAccessRefusal,
} from "./middleware.js";
export type { TenantAccessRefusal } from "./middleware.js";
export {
  invalidateTenantStatusCache,
  getCachedTenantPlan,
  setCachedTenantPlan,
  getCachedTenantIpAllowlist,
  setCachedTenantIpAllowlist,
  startTenantStatusInvalidationSubscriber,
  stopTenantStatusInvalidationSubscriber,
} from "./tenant-status-cache.js";
export {
  getTenantRateLimitOverride,
  setTenantRateLimitOverride,
  _clearTenantRateLimitCacheForTests,
} from "./tenant-rate-limit.js";
export {
  ROLES_CLAIM,
  ORG_ID_CLAIM,
  roleKeysFromClaims,
  orgIdFromClaims,
} from "./claims.js";
export type {
  AuthContext,
  PlatformAdminAuthContext,
  ZitadelClaims,
  IntrospectionResult,
} from "./types.js";
export {
  verifyJwt,
  verifyJwtWithAudience,
  extractAuthContext,
  authContextFromIdentity,
  extractPlatformAdminContext,
  PLATFORM_ADMIN_ROLE,
} from "./jwks.js";
export {
  assertExternalIssuerEgressAllowed,
  SsrfGuardError,
} from "./ssrf-guard.js";
export {
  requireActingPerson,
  ACTING_PERSON_TOKEN_MAX_AGE_MINUTES,
} from "./dual-identity.js";
export type { ActingPersonContext } from "./dual-identity.js";
export { introspectToken } from "./introspection.js";
export {
  parseProvisioningServiceAccountKey,
  SANDBOX_GRANTED_ROLE_KEYS,
} from "./zitadel-management.js";
export { listMachineKeys } from "./identity-provider/service-keys.js";
export {
  listOrgUsers,
  getUserById,
  readUserState,
  invalidateUserCache,
  deleteUser,
  createHumanUser,
} from "./identity-provider/users.js";
export {
  createOrg,
  deleteOrg,
  grantProjectToOrg,
  getOrgMetadataForUser,
  setUserOrgMetadata,
} from "./identity-provider/organisations.js";
export {
  listProjectRoles,
  readUserRoles,
  listUserRolesByUserId,
  listUserIdsWithRole,
  authorizeUser,
  ensureSandboxUserRoles,
} from "./identity-provider/roles.js";
export {
  checkMachineKeyExpiry,
  parseMachineKeyRef,
  MACHINE_KEY_NAMES,
} from "./zitadel-key-expiry.js";
export type { MachineKeyExpiry, MachineKeyName } from "./zitadel-key-expiry.js";
export type {
  OrgUser,
  UserStateRead,
  OrgMetadata,
  ServiceAccountKey,
  CreateOrgResult,
  CreateOrgConflict,
  CreateOrgFailure,
  CreateHumanUserInput,
  CreateHumanUserResult,
  CreateHumanUserConflict,
  CreateHumanUserFailure,
} from "./zitadel-management.js";
export {
  generateSandboxOrgTemplate,
  sandboxOrgPlacement,
  nextEmailCandidate,
} from "./sandbox-org-template.js";
export type {
  SandboxAccountTemplate,
  SandboxAccountRole,
  SandboxOrgTemplate,
  SandboxOrgPlacement,
} from "./sandbox-org-template.js";
export {
  detectScopesFormat,
  unknownTicketActionScopes,
  TICKET_ACTION_VERBS,
} from "./scopes.js";
export type { ScopesFormat, TicketActionVerb } from "./scopes.js";
export { applicationActorIdFromUserId } from "./application-actor-id.js";
export {
  requestMfaCode,
  verifyMfaCode,
  isMfaVerified,
  isMfaFresh,
  endMfaSession,
  maskEmail,
  MfaResendTooSoonError,
  MfaLockedOutError,
  PLATFORM_ADMIN_MFA_SESSION_HEADER,
  MAX_FAILED_VERIFIES,
  FAILED_VERIFY_WINDOW_SECONDS,
} from "./platform-admin-mfa.js";
export type { MfaVerifyResult } from "./platform-admin-mfa.js";
export {
  storeSandboxHandoverCredentials,
  getSandboxHandoverCredentials,
  deleteSandboxHandoverCredentials,
} from "./sandbox-handover-store.js";
export type { SandboxHandoverCredentials } from "./sandbox-handover-store.js";
// ADR-032: the provider-neutral identity interface. Callers move onto it in slices (S1 to S5).
export {
  getIdentityProvider,
  missingForErasure,
  IDENTITY_CAPABILITIES,
  REQUIRED_FOR_ERASURE,
  type ClaimMappingOptions,
  type IdentityCapability,
  type IdentityProvider,
  type IntrospectedIdentity,
  type VerifiedIdentity,
} from "./identity-provider/index.js";
