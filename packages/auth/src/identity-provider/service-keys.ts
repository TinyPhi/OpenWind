import { getIdentityProvider } from "./index.js";
import type { IdentityProvider } from "./types.js";

/**
 * The service key operations the package exports (ADR-032 slice S5). Each asks the selected provider
 * at call time, so a caller keeps its import and reaches whichever adapter is configured.
 */
type ServiceKeys = IdentityProvider["serviceKeys"];

export const listMachineKeys: ServiceKeys["listMachineKeys"] = (...args) =>
  getIdentityProvider().serviceKeys.listMachineKeys(...args);
