import { env } from "@platform/config";
import { logger } from "@platform/logger";

/**
 * With SKIP_AV_SCAN=true every upload is stored as `unscanned`, without being scanned (see uploadFile). That is the
 * setting for a laptop or a presenter-only demo. The production guard does not cover a demo server run from
 * the development compose file, so say so loudly at startup (#1340): a server prospects or customers sign
 * in to has to scan.
 */
export function logAvScanSkipWarning(
  skipped: boolean = env.SKIP_AV_SCAN,
): void {
  if (!skipped) return;
  logger.warn(
    {},
    "SKIP_AV_SCAN=true: every upload is stored WITHOUT being scanned (as unscanned, served only while this stays on). Fine on a laptop or a presenter-only demo; a server that prospects or customers sign in to must scan (docker compose --profile av, SKIP_AV_SCAN=false). See docs/deployment-hardening.md",
  );
}
