import { requirePlatformAdmin } from "@platform/auth";
import { env } from "@platform/config";
import { platformAdminFactory } from "./factory.js";

/**
 * Which release is running (#1737). Platform admins only: /health and /ready are public and must not help
 * someone match a server to the known faults of its version.
 */
export const versionHandler = platformAdminFactory.createHandlers(
  requirePlatformAdmin(),
  (c) =>
    c.json({
      data: { version: env.OPENWIND_VERSION, commit: env.OPENWIND_COMMIT },
    }),
);
