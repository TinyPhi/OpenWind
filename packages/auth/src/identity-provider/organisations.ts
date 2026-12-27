import { logger } from "@platform/logger";
import { getIdentityProvider } from "./index.js";
import type { IdentityProvider } from "./types.js";

/**
 * The organisation operations the package exports (ADR-032 slice S4). Each asks the selected provider
 * at call time, so a caller keeps its import and reaches whichever adapter is configured.
 */
type Organisations = IdentityProvider["organisations"];

export const createOrg: Organisations["createOrg"] = (...args) =>
  getIdentityProvider().organisations.createOrg(...args);

/**
 * Sandbox delete and the cleanup after a purge depend on this (ADR-032 Decision 5): a provider that
 * cannot delete organisations answers "not removed", never "done".
 */
export const deleteOrg: Organisations["deleteOrg"] = (organisationId) => {
  const provider = getIdentityProvider();
  if (!provider.capabilities.has("organisations.delete")) {
    logger.error(
      { organisationId, provider: provider.id },
      "Identity provider cannot delete organisations; it was not removed",
    );
    return Promise.resolve(false);
  }
  return provider.organisations.deleteOrg(organisationId);
};

export const grantProjectToOrg: Organisations["grantProjectToOrg"] = (
  ...args
) => getIdentityProvider().organisations.grantProjectToOrg(...args);

export const getOrgMetadataForUser: Organisations["getOrgMetadataForUser"] = (
  ...args
) => getIdentityProvider().organisations.getOrgMetadataForUser(...args);

export const setUserOrgMetadata: Organisations["setUserOrgMetadata"] = (
  ...args
) => getIdentityProvider().organisations.setUserOrgMetadata(...args);
