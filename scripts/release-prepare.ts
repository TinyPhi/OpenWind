/**
 * pnpm release:prepare 0.1.0
 *
 * Starts a release: on a new branch `release/v0.1.0`, puts every changelog fragment and unreleased section under one
 * version heading. It commits, pushes and tags nothing; docs/runbooks/releasing.md has the steps that follow.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { releaseChangelog } from "./lib/changelog-fragments.js";
import { releaseProblems } from "./lib/release.js";

const ROOT = resolve(import.meta.dirname, "..");
const CHANGELOG = join(ROOT, "CHANGELOG.md");

function run(command: string, ...args: string[]): string {
  return execFileSync(command, args, { cwd: ROOT, encoding: "utf8" }).trim();
}

/** The result of the last CI run for this commit on main, or what stopped us from finding out. */
function ciResult(commit: string): string {
  try {
    const out = run(
      "gh",
      ...["run", "list", "--workflow", "CI", "--branch", "main"],
      ...["--commit", commit, "--limit", "1"],
      ...["--json", "status,conclusion"],
      ...[
        "--jq",
        '.[0] | if .status == "completed" then .conclusion else .status end',
      ],
    );
    return out === "" || out === "null" ? "no run found" : out;
  } catch {
    return "could not be read (is `gh` installed and signed in?)";
  }
}

function main(version: string | undefined): number {
  if (!version) {
    console.error("usage: pnpm release:prepare <version>, for example 0.1.0");
    return 2;
  }
  run("git", "fetch", "--quiet", "--tags", "origin", "main");
  const head = run("git", "rev-parse", "HEAD");
  const problems = releaseProblems({
    version,
    tags: run("git", "tag", "--list", "v*").split("\n").filter(Boolean),
    dirty: run("git", "status", "--porcelain") !== "",
    head,
    main: run("git", "rev-parse", "origin/main"),
    ci: ciResult(head),
  });
  if (problems.length > 0) {
    for (const problem of problems) console.error(`  ✗ ${problem}`);
    return 1;
  }

  run("git", "switch", "--create", `release/v${version}`);
  run("pnpm", "changelog:build");
  writeFileSync(
    CHANGELOG,
    releaseChangelog(
      readFileSync(CHANGELOG, "utf8"),
      version,
      new Date().toISOString().slice(0, 10),
    ),
  );
  run("pnpm", "exec", "prettier", "--write", "CHANGELOG.md");
  console.log(
    `CHANGELOG.md now has a ${version} section, on branch release/v${version}. Nothing is committed.\n` +
      "Read it through, then follow docs/runbooks/releasing.md from step 2.",
  );
  return 0;
}

process.exitCode = main(process.argv[2]);
