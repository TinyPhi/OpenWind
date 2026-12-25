import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

export interface BaselineEntry {
  max: number;
  reason: string;
}
export type Baseline = Record<string, BaselineEntry>;

export interface ModuleNameResult {
  /** `file::slug` keys that appear more often than the baseline allows. */
  excess: { key: string; found: number; allowed: number }[];
  /** `file::slug` baseline keys whose hits went down or away: lower or remove the entry. */
  stale: { key: string; found: number; allowed: number }[];
  checkedFiles: number;
}

const SOURCE_EXT = /\.(ts|tsx)$/;
const SKIPPED_FILE = /(\.test\.|\.spec\.|\.d\.ts$)/;
const SKIPPED_DIR = new Set([
  "node_modules",
  "dist",
  "tests",
  "__tests__",
  "__mocks__",
  "coverage",
]);

export function readModuleSlugs(root: string): string[] {
  return readdirSync(join(root, "modules"), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

function walk(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIR.has(entry.name)) walk(join(dir, entry.name), out);
    } else if (SOURCE_EXT.test(entry.name) && !SKIPPED_FILE.test(entry.name)) {
      out.push(join(dir, entry.name));
    }
  }
}

/** Source files of every engine and app: `packages/<name>/src` and `apps/<name>/src`, tests excluded. */
export function listEngineAndAppSources(root: string): string[] {
  const out: string[] = [];
  for (const group of ["packages", "apps"]) {
    for (const pkg of readdirSync(join(root, group), { withFileTypes: true })) {
      if (!pkg.isDirectory()) continue;
      const src = join(root, group, pkg.name, "src");
      try {
        walk(src, out);
      } catch {
        // A workspace without a src directory (a stub or a config-only package) has nothing to scan.
      }
    }
  }
  return out.sort();
}

function stripComments(source: string): string {
  const noBlocks = source.replace(/\/\*[\s\S]*?\*\//g, (m) =>
    m.replace(/[^\n]/g, ""),
  );
  // A Windows checkout ends lines with \r\n. A \r left on the line would stop `.*$` from matching.
  return noBlocks
    .split(/\r?\n/)
    .map((line) => line.replace(/(^|\s)\/\/.*$/, "$1"))
    .join("\n");
}

// "vendorApproval", "vendor_approval" and "vendor-approval" all become "vendor approval", so one phrase finds every spelling.
function normalise(text: string): string {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[-_]+/g, " ");
}

export function countSlugHits(
  source: string,
  slugs: string[],
): Record<string, number> {
  const text = normalise(stripComments(source));
  const counts: Record<string, number> = {};
  for (const slug of slugs) {
    const phrase = slug
      .replace(/[-_]+/g, " ")
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const found = text.match(
      new RegExp(`(?<![a-z0-9])${phrase}(?![a-z0-9])`, "g"),
    );
    if (found) counts[slug] = found.length;
  }
  return counts;
}

export function scanModuleNames(
  root: string,
  slugs: string[],
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const file of listEngineAndAppSources(root)) {
    const rel = relative(root, file).split(sep).join("/");
    const hits = countSlugHits(readFileSync(file, "utf8"), slugs);
    for (const [slug, n] of Object.entries(hits)) counts[`${rel}::${slug}`] = n;
  }
  return counts;
}

export function compareToBaseline(
  counts: Record<string, number>,
  baseline: Baseline,
  checkedFiles: number,
): ModuleNameResult {
  const excess: ModuleNameResult["excess"] = [];
  const stale: ModuleNameResult["stale"] = [];
  for (const [key, found] of Object.entries(counts)) {
    const allowed = baseline[key]?.max ?? 0;
    if (found > allowed) excess.push({ key, found, allowed });
  }
  for (const [key, entry] of Object.entries(baseline)) {
    const found = counts[key] ?? 0;
    if (found < entry.max) stale.push({ key, found, allowed: entry.max });
  }
  return { excess, stale, checkedFiles };
}

export function isFailure(result: ModuleNameResult): boolean {
  return result.excess.length > 0 || result.stale.length > 0;
}

/** The baseline with every entry lowered to today's count and the ones that reached zero dropped. It never adds or raises. */
export function shrinkBaseline(
  counts: Record<string, number>,
  baseline: Baseline,
): Baseline {
  const next: Baseline = {};
  for (const [key, entry] of Object.entries(baseline)) {
    const found = Math.min(counts[key] ?? 0, entry.max);
    if (found > 0) next[key] = { max: found, reason: entry.reason };
  }
  return next;
}
