/**
 * Scan the files a tenant has stored as `unscanned` (#1353), after scanning has been turned on:
 *
 *   pnpm files:rescan --tenant <uuid> [--limit <n>]
 *
 * An upload made while SKIP_AV_SCAN was true is stored `unscanned`, and a server that scans refuses to
 * serve it. A scan is queued only at upload, so nothing else can scan it later. This moves up to `--limit`
 * (default 500) of the tenant's files to `pending` and queues a scan job for each; the worker does the
 * scanning. Never set those files to `pending` by hand: no job is queued, and the hourly cleanup deletes a
 * `pending` file after 24 hours.
 *
 * The work is in run.ts, which returns the exit code; this file only passes it to process.exit.
 */
import { db } from "@platform/db";
import { requeueUnscannedFiles } from "@platform/files";
import { closeRedis, getRedis } from "@platform/redis";
import { runFilesRescan } from "./run.js";

// The command's normal output goes to stdout; the lint rule reserves console for warn and error.
runFilesRescan(
  process.argv.slice(2),
  {
    out: (line) => process.stdout.write(`${line}\n`),
    err: (line) => console.error(line),
  },
  (tenantId, opts) => requeueUnscannedFiles(db, getRedis(), tenantId, opts),
)
  .then(async (code) => {
    await closeRedis();
    process.exit(code);
  })
  .catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
