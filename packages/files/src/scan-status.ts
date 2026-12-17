import { env } from "@platform/config";

/**
 * `unscanned` is what a file is stored as when SKIP_AV_SCAN was true at upload: it was never scanned, and
 * it must never look like one that passed (#1340). It is served and attached only while the setting is
 * still true, so a database copied from a demo onto a server that scans does not carry files that were
 * never checked as `clean`.
 */
export function isServableScanStatus(
  scanStatus: string,
  skipAvScan: boolean = env.SKIP_AV_SCAN,
): boolean {
  return scanStatus === "clean" || (scanStatus === "unscanned" && skipAvScan);
}
