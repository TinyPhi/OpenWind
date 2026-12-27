import { logger } from "@platform/logger";
import { getIdentityProvider } from "./index.js";
import type { IdentityProvider } from "./types.js";

/**
 * The user operations the package exports (ADR-032 slice S3). Each asks the selected provider at call
 * time, so a caller keeps its import and reaches whichever adapter is configured.
 */
type Users = IdentityProvider["users"];

export const getUserById: Users["getUserById"] = (...args) =>
  getIdentityProvider().users.getUserById(...args);

export const readUserState: Users["readUserState"] = (...args) =>
  getIdentityProvider().users.readUserState(...args);

export const listOrgUsers: Users["listOrgUsers"] = (...args) =>
  getIdentityProvider().users.listOrgUsers(...args);

export const createHumanUser: Users["createHumanUser"] = (...args) =>
  getIdentityProvider().users.createHumanUser(...args);

/**
 * Erasure depends on this (ADR-032 Decision 5): a provider that cannot delete accounts answers
 * "not removed", never "done".
 */
export const deleteUser: Users["deleteUser"] = (userId) => {
  const provider = getIdentityProvider();
  if (!provider.capabilities.has("users.delete")) {
    logger.error(
      { userId, provider: provider.id },
      "Identity provider cannot delete accounts; the sign-in was not removed",
    );
    return Promise.resolve(false);
  }
  return provider.users.deleteUser(userId);
};

export const invalidateUserCache: Users["invalidateUserCache"] = () => {
  getIdentityProvider().users.invalidateUserCache();
};
