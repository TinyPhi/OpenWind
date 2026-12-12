/**
 * The files rescan command as a function that returns its exit code (cli.ts only passes it to
 * process.exit; a script that sets process.exitCode and then calls exit(0) hides a failure, #1345).
 */
import { FileError } from "@platform/files";
import type { RescanResult } from "@platform/files";
import { logger } from "@platform/logger";

export interface RescanIo {
  out(line: string): void;
  err(line: string): void;
}

export type Rescan = (
  tenantId: string,
  opts: { limit?: number },
) => Promise<RescanResult>;

const USAGE =
  "usage:\n  files:rescan --tenant <uuid> [--limit <n>]   (queues a scan for the tenant's unscanned files)";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

/** 0 done, 1 failed or some files could not be queued, 2 usage. */
export async function runFilesRescan(
  argv: string[],
  io: RescanIo,
  rescan: Rescan,
): Promise<number> {
  const tenantId = flag(argv, "--tenant");
  const limitText = flag(argv, "--limit");
  const limit = limitText === undefined ? undefined : Number(limitText);
  if (
    tenantId === undefined ||
    !UUID.test(tenantId) ||
    (limit !== undefined && (!Number.isInteger(limit) || limit < 1))
  ) {
    io.err(USAGE);
    return 2;
  }
  try {
    const result = await rescan(tenantId, limit === undefined ? {} : { limit });
    io.out(
      `Queued a scan for ${result.queued} file(s); ${result.remaining} still unscanned.`,
    );
    if (result.failed > 0) {
      io.err(
        `${result.failed} file(s) could not be queued and were left unscanned: run it again.`,
      );
      return 1;
    }
    if (result.remaining > 0) {
      io.out(
        "Run it again to queue the next batch (or raise --limit). Files are scanned by the worker; watch its log.",
      );
    }
    if (result.queued > 0) {
      io.out(
        "The worker scans them now: results are in its log and in the openwind_av_scan_total metric.",
      );
    }
    return 0;
  } catch (err: unknown) {
    if (err instanceof FileError && err.code === "TENANT_INACTIVE") {
      io.err(
        "This tenant is deactivated, trial-expired or missing: the worker skips its scan jobs, so nothing would be scanned. Reactivate the tenant first.",
      );
      return 1;
    }
    if (err instanceof FileError && err.code === "SCAN_DISABLED") {
      io.err(
        "SKIP_AV_SCAN is true: unscanned files are served as they are, and nothing would scan them. Turn scanning on (SKIP_AV_SCAN=false, ClamAV running) first.",
      );
      return 1;
    }
    logger.error({ err }, "files rescan failed");
    io.err(`Rescan failed: ${String(err)}`);
    return 1;
  }
}
