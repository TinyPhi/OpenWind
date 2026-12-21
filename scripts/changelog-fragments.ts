/**
 * pnpm changelog:check   validate every fragment in changelog.d/ (exit 1 on a problem)
 * pnpm changelog:build   assemble the fragments into CHANGELOG.md, newest first, and delete them
 *
 * See changelog.d/README.md for what a fragment is.
 */
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  assemble,
  fragmentProblems,
  type Fragment,
} from "./lib/changelog-fragments.js";

const ROOT = resolve(import.meta.dirname, "..");
const DIR = join(ROOT, "changelog.d");
const CHANGELOG = join(ROOT, "CHANGELOG.md");

function readFragments(): Fragment[] {
  return readdirSync(DIR)
    .filter((name) => name.endsWith(".md") && name !== "README.md")
    .map((name) => ({ name, text: readFileSync(join(DIR, name), "utf8") }));
}

function main(command: string | undefined): number {
  if (command !== "check" && command !== "build") {
    console.error("usage: changelog-fragments.ts check | build");
    return 2;
  }
  const fragments = readFragments();
  const problems = fragments.flatMap(fragmentProblems);
  if (problems.length > 0) {
    for (const problem of problems) console.error(`  ✗ ${problem}`);
    return 1;
  }
  if (command === "check") {
    console.log(
      `changelog.d: ${fragments.length} fragment(s), all well formed`,
    );
    return 0;
  }
  if (fragments.length === 0) {
    console.log("changelog.d: nothing to build");
    return 0;
  }
  writeFileSync(
    CHANGELOG,
    assemble(readFileSync(CHANGELOG, "utf8"), fragments),
  );
  for (const fragment of fragments) rmSync(join(DIR, fragment.name));
  console.log(
    `CHANGELOG.md: added ${fragments.length} section(s); fragments removed`,
  );
  return 0;
}

process.exitCode = main(process.argv[2]);
