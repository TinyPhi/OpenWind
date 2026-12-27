import { getIdentityProvider } from "./index.js";
import type { IdentityProvider } from "./types.js";

/**
 * The role operations the package exports (ADR-032 slice S2). Each asks the selected provider at call
 * time, so a caller keeps its import and reaches whichever adapter is configured.
 */
type Roles = IdentityProvider["roles"];

export const listProjectRoles: Roles["listProjectRoles"] = () =>
  getIdentityProvider().roles.listProjectRoles();

export const readUserRoles: Roles["readUserRoles"] = (organisationId) =>
  getIdentityProvider().roles.readUserRoles(organisationId);

export const listUserRolesByUserId: Roles["listUserRolesByUserId"] = (
  organisationId,
) => getIdentityProvider().roles.listUserRolesByUserId(organisationId);

export const listUserIdsWithRole: Roles["listUserIdsWithRole"] = (
  organisationId,
  roleKey,
) => getIdentityProvider().roles.listUserIdsWithRole(organisationId, roleKey);

export const authorizeUser: Roles["authorizeUser"] = (
  userId,
  organisationId,
  roleKeys,
) =>
  getIdentityProvider().roles.authorizeUser(userId, organisationId, roleKeys);

export const ensureSandboxUserRoles: Roles["ensureSandboxUserRoles"] = (
  userId,
  organisationId,
  roleKeys,
) =>
  getIdentityProvider().roles.ensureSandboxUserRoles(
    userId,
    organisationId,
    roleKeys,
  );
