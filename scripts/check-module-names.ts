#!/usr/bin/env tsx
/**
 * check-module-names.ts (issue #1475)
 *
 * The engines and the apps must not know a module by name (ADR-004, ADR-020): a module is seed SQL plus a one-line
 * stub. Fails when a module slug from modules/<slug> appears in the source of packages/<name>/src or
 * apps/<name>/src more often than scripts/module-name-baseline.json allows. The baseline records today's hits,
 * each with a reason, and can only shrink: a new hit fails, and an entry whose hits went down or away fails until it
 * is lowered or removed.
 *
 * Usage:
 *   pnpm check-module-names            check
 *   pnpm check-module-names --shrink   lower the baseline to today's counts (never adds or raises an entry)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  compareToBaseline,
  isFailure,
  listEngineAndAppSources,
  readModuleSlugs,
  scanModuleNames,
  shrinkBaseline,
  type Baseline,
} from "./lib/module-names.js";

const root = process.cwd();
const baselinePath = join(root, "scripts", "module-name-baseline.json");
const parsed: unknown = JSON.parse(readFileSync(baselinePath, "utf8"));
const baseline: Baseline = {};
if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
  for (const [key, value] of Object.entries(parsed)) {
    if (key === "_comment") continue;
    if (
      typeof value === "object" &&
      value !== null &&
      "max" in value &&
      typeof value.max === "number" &&
      "reason" in value &&
      typeof value.reason === "string" &&
      value.reason.trim() !== ""
    ) {
      baseline[key] = { max: value.max, reason: value.reason };
    } else {
      console.error(
        `[check-module-names] ${key}: needs a numeric "max" and a non-empty "reason".`,
      );
      process.exit(1);
    }
  }
}

const slugs = readModuleSlugs(root);
const counts = scanModuleNames(root, slugs);

if (process.argv.includes("--shrink")) {
  const next = shrinkBaseline(counts, baseline);
  const comment: unknown = (parsed as Record<string, unknown>)._comment;
  writeFileSync(
    baselinePath,
    JSON.stringify({ _comment: comment, ...next }, null, 2) + "\n",
  );
  console.log(
    `[check-module-names] baseline now has ${Object.keys(next).length} entries (was ${Object.keys(baseline).length}).`,
  );
  process.exit(0);
}

const result = compareToBaseline(
  counts,
  baseline,
  listEngineAndAppSources(root).length,
);

for (const e of result.excess) {
  const [file, slug] = e.key.split("::");
  console.error(
    `[check-module-names] ${file}: the module name \`${slug}\` appears ${e.found} time(s), the baseline allows ${e.allowed}. ` +
      `Engines and apps must not know a module by name; if this is a legitimate use, add it to scripts/module-name-baseline.json with a reason and say why in the PR.`,
  );
}
for (const e of result.stale) {
  const [file, slug] = e.key.split("::");
  console.error(
    `[check-module-names] ${file}: \`${slug}\` appears ${e.found} time(s), the baseline allows ${e.allowed}. Lower or remove the entry (pnpm check-module-names --shrink).`,
  );
}

if (isFailure(result)) process.exit(1);
console.log(
  `[check-module-names] OK: ${result.checkedFiles} files, ${slugs.length} modules, ${Object.keys(baseline).length} baseline entries.`,
);
