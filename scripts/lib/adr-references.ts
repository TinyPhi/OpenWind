/**
 * Dead-reference check for docs/decisions/*.md (issue #1258). The ADR review of 2026-12-08 found
 * ADRs citing files and migrations that do not exist. This extracts the repo paths and migration
 * names an ADR cites in backticks and reports the ones missing from the checkout.
 *
 * A path that is planned, or that an ADR already describes as gone, goes on the allow-list with a
 * reason. An allow-list entry that now exists, or that no ADR mentions any more, is itself a
 * failure, so the list shrinks as planned files land.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const PATH_PREFIXES = [
  "apps",
  "packages",
  "modules",
  "docs",
  "tests",
  "scripts",
  ".claude",
  "infra",
  "deploy",
];

const BACKTICK_SPAN = /`([^`\n]+)`/g;
const LEADING_PATH = new RegExp(`^((?:${PATH_PREFIXES.join("|")})/[^\\s]+)`);
const MIGRATION_NAME = /(?<![A-Za-z0-9_])(0\d{3}_[a-z][a-z0-9_]*)/g;
const IMPLICIT_EXTENSIONS = [".ts", ".tsx", ".md", ".sql", ".mjs", ".json"];

export interface AdrReferences {
  paths: string[];
  migrations: string[];
}

/** A cited path with anchors, line numbers and trailing punctuation removed, or null to skip it. */
export function normalizePath(raw: string): string | null {
  // A range such as `seed/001–003` names several files, not one.
  if (/[^\x20-\x7e]/.test(raw)) return null;
  let p = raw
    .replace(/#.*$/, "")
    .replace(/::.*$/, "")
    .replace(/:\d+(?:-\d+)?$/, "");
  p = p.replace(/[.,;:)\]]+$/, "");
  // Placeholders, globs, templates and elisions are not paths.
  if (/[*{}[\]<>$|…]|\.\.\.|NNN|XXX/.test(p)) return null;
  return p.length > 0 ? p : null;
}

export function extractReferences(markdown: string): AdrReferences {
  const paths = new Set<string>();
  for (const span of markdown.matchAll(BACKTICK_SPAN)) {
    const match = LEADING_PATH.exec(span[1] ?? "");
    const normalized = match?.[1] ? normalizePath(match[1]) : null;
    if (normalized) paths.add(normalized);
  }
  const migrations = new Set<string>();
  for (const m of markdown.matchAll(MIGRATION_NAME)) {
    if (m[1]) migrations.add(m[1]);
  }
  return { paths: [...paths].sort(), migrations: [...migrations].sort() };
}

export function pathExists(root: string, path: string): boolean {
  const full = join(root, path);
  if (existsSync(full)) return true;
  return IMPLICIT_EXTENSIONS.some(
    (ext) => existsSync(full + ext) || existsSync(join(full, `index${ext}`)),
  );
}

export function migrationExists(root: string, name: string): boolean {
  return existsSync(join(root, "packages", "db", "migrations", `${name}.sql`));
}

export interface Allowlist {
  [reference: string]: string;
}

export interface Dead {
  file: string;
  reference: string;
  kind: "path" | "migration";
}

export interface AdrCheckResult {
  dead: Dead[];
  /** On the allow-list but now present: remove the entry. */
  staleAllowed: string[];
  /** On the allow-list but cited by no ADR: remove the entry. */
  unusedAllowed: string[];
  checkedFiles: number;
}

export function checkAdrReferences(
  root: string,
  files: ReadonlyArray<{ name: string; text: string }>,
  allow: Allowlist,
): AdrCheckResult {
  const dead: Dead[] = [];
  const cited = new Set<string>();
  for (const file of files) {
    const refs = extractReferences(file.text);
    for (const reference of refs.paths) {
      cited.add(reference);
      if (!pathExists(root, reference) && !(reference in allow)) {
        dead.push({ file: file.name, reference, kind: "path" });
      }
    }
    for (const reference of refs.migrations) {
      cited.add(reference);
      if (!migrationExists(root, reference) && !(reference in allow)) {
        dead.push({ file: file.name, reference, kind: "migration" });
      }
    }
  }
  const staleAllowed = Object.keys(allow).filter(
    (ref) => pathExists(root, ref) || migrationExists(root, ref),
  );
  const unusedAllowed = Object.keys(allow).filter((ref) => !cited.has(ref));
  return {
    dead,
    staleAllowed: staleAllowed.sort(),
    unusedAllowed: unusedAllowed.sort(),
    checkedFiles: files.length,
  };
}

export function readAdrFiles(
  root: string,
): Array<{ name: string; text: string }> {
  const dir = join(root, "docs", "decisions");
  return readdirSync(dir)
    .filter((f) => /^ADR-\d+.*\.md$/.test(f))
    .sort()
    .map((f) => ({
      name: `docs/decisions/${f}`,
      text: readFileSync(join(dir, f), "utf8"),
    }));
}

export function isFailure(result: AdrCheckResult): boolean {
  return (
    result.dead.length > 0 ||
    result.staleAllowed.length > 0 ||
    result.unusedAllowed.length > 0
  );
}
