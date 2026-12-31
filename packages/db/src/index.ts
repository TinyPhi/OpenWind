export {
  db,
  executeRawInTenantContext,
  isTenantActive,
  runPluginMigration,
  purgeTenantDataFromPluginSchema,
  InvalidPluginSlugError,
  acquireTenantAdvisoryLock,
  withLockedTenantTransaction,
} from "./client.js";
export {
  SavepointNotAllowedError,
  LockedTransactionClosedError,
} from "./locked-tenant-transaction.js";
export type {
  LockedTenantTransactionContext,
  LockedTenantTransactionOptions,
  LockedTenantTransactionResult,
} from "./locked-tenant-transaction.js";
export type { Db, TenantAdvisoryLock } from "./client.js";
export {
  withTenantContext,
  withTenantAndUserContext,
  setOutboxSweeperRole,
  setScheduleSweeperRole,
  setAccessLogRetentionRole,
  setReportingAuditRetentionRole,
  setOncallRotationSweeperRole,
  withPlatformAdminContext,
  withTenantLifecycleContext,
  withTenantPurgeContext,
  withTenantPurgeRoleSavepoint,
  withEventLogMaintenanceContext,
  withMessagingCredentialReadContext,
} from "./middleware.js";
export type { DbOrTx } from "./middleware.js";
export { lockTenantPackWrites } from "./pack-lock.js";
export * from "./schema/index.js";
export {
  isOutboundNotificationsEnabled,
  readOutboundNotificationsEnabled,
} from "./platform-settings.js";
export {
  connectorInstallationFilter,
  connectorDefinitionExists,
} from "./connector-credentials.js";
export { hasStoredCredentials } from "./stored-credentials.js";
export {
  MODULE_CATALOG,
  ModuleCatalogEntrySchema,
  syncModuleCatalog,
  syncModuleCatalogAsUrl,
  type ModuleCatalogEntry,
  type ModuleCatalogExecutor,
} from "./module-catalog.js";
export {
  openSupersetErasureRequest,
  failSupersetErasureRequest,
  closeSupersetErasureRequests,
  closeUnverifiedSupersetErasureRequests,
  clearSupersetErasureUnverifiedFlag,
  listOwedSupersetErasureRequests,
  markSupersetErasureRequestsBreached,
} from "./superset-erasure-requests.js";
export type {
  SupersetErasureRequestTarget,
  OwedSupersetErasureRequest,
  ClosedUnverifiedRequest,
} from "./superset-erasure-requests.js";
export {
  isUniqueViolation,
  isCheckViolation,
  isOpenSourceRefViolation,
} from "./errors.js";
export {
  toPlatformAdminSandboxView,
  extendSandboxTrial,
  endSandboxTrial,
  setSandboxBranding,
  checkSandboxQuota,
  toProvisioningProgressView,
} from "./platform-admin-view.js";
export {
  recordPlatformAdminAction,
  listPlatformAdminAuditLog,
  type PlatformAdminAction,
  type PlatformAdminAuditEntryView,
  type ListPlatformAdminAuditLogOptions,
} from "./platform-admin-audit.js";
export type {
  SandboxBrandingChange,
  PlatformAdminSandboxView,
  PlatformAdminSandboxRow,
  SandboxQuotaCheck,
  ProvisioningProgressView,
  ProvisioningProgressRow,
  ProvisioningHandoverView,
} from "./platform-admin-view.js";
