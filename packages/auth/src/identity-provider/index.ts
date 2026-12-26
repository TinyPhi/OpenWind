import { env } from "@platform/config";
import { zitadelAdapter } from "./zitadel-adapter.js";
import type { IdentityProvider } from "./types.js";

export {
  IDENTITY_CAPABILITIES,
  REQUIRED_FOR_ERASURE,
  missingForErasure,
  type ClaimMappingOptions,
  type IdentityCapability,
  type IdentityOrganisations,
  type IdentityProvider,
  type IdentityRoles,
  type IdentityServiceKeys,
  type IdentityUsers,
  type IdentityVerify,
  type IntrospectedIdentity,
  type SandboxRoleKey,
  type VerifiedIdentity,
} from "./types.js";
export {
  identityFromZitadelClaims,
  zitadelAdapter,
} from "./zitadel-adapter.js";

/**
 * Every adapter, keyed by the value of the selecting setting. `satisfies` makes this exhaustive: adding a
 * value to `IDENTITY_PROVIDER` in `@platform/config` without an adapter here fails the typecheck.
 */
const ADAPTERS = {
  zitadel: zitadelAdapter,
} satisfies Record<(typeof env)["IDENTITY_PROVIDER"], IdentityProvider>;

/** The adapter the deployment selected. An unknown setting never reaches here: startup fails first. */
export function getIdentityProvider(): IdentityProvider {
  return ADAPTERS[env.IDENTITY_PROVIDER];
}
