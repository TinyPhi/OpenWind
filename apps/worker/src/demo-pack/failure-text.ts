import { isAbsolute } from "node:path";
import type { PackLoadError } from "./loader.js";

/**
 * What a platform admin is shown when a demo pack fails to load or apply (the job's `error` column, which the
 * progress screen returns). It names the problem and where in the pack it is, and nothing else of the host: the
 * loader reports a missing pack folder by its absolute path, and a JSON error can quote a slice of the file, so
 * the location is made pack-relative and the text is bounded. The engine's own error text goes to the worker log.
 */
const MAX_TEXT = 200;

export function describePackLoadError(
  err: PackLoadError,
  packId: string,
): string {
  const first = err.issues[0];
  if (!first) return "the pack is invalid";
  // The loader reports a folder that is missing as the folder itself, which is an absolute path.
  const file = isAbsolute(first.file) ? packId : first.file;
  const where = first.path ? `${file} › ${first.path}` : file;
  return `${where}: ${first.message}`.slice(0, MAX_TEXT);
}
