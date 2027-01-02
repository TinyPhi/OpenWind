import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";

const ROOT = resolve(import.meta.dirname, "..", "..");
const GOOD = "chore(dx): add a thing";
// A body paragraph that conventional-commits parses as a footer ("<word> #<n>:") and that is over 100 characters.
const FOOTER_TRAP = `Refs #1399: ${"x".repeat(100)}`;

let repo = "";
const env = {
  ...process.env,
  // commitlint colours its output when CI is set; the script has to recognise a failure either way.
  CI: "true",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  // The throwaway repo has no node_modules; the tools and the config come from the project checkout, as in a worktree.
  CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR ?? ROOT,
};

function git(...args: string[]): string {
  const run = spawnSync(
    "git",
    [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ],
    { cwd: repo, env, encoding: "utf8" },
  );
  assert.equal(run.status, 0, `git ${args.join(" ")}: ${run.stderr}`);
  return run.stdout.trim();
}

function commit(message: string, file = "f.txt"): void {
  writeFileSync(join(repo, file), `${Math.random()}\n`);
  git("add", file);
  git("commit", "-q", "-m", message);
}

function preflight(...args: string[]): { status: number; out: string } {
  const run = spawnSync("bash", ["scripts/pr-preflight.sh", ...args], {
    cwd: repo,
    env,
    encoding: "utf8",
  });
  const out = run.stdout + run.stderr;
  // A skipped check would make every "passes" case below pass for the wrong reason.
  assert.doesNotMatch(out, /is not installed/, out);
  return { status: run.status ?? -1, out };
}

function pushGate(command: string): { status: number; out: string } {
  const run = spawnSync("bash", [join(ROOT, ".claude/hooks/push-gate.sh")], {
    cwd: repo,
    env,
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command } }),
    encoding: "utf8",
  });
  return { status: run.status ?? -1, out: run.stdout + run.stderr };
}

/** A fresh feature branch off main, with no upstream. */
function freshBranch(name: string): void {
  git("checkout", "-q", "-B", name, "main");
}

describe("pr-preflight and the push gate", () => {
  before(() => {
    repo = mkdtempSync(join(tmpdir(), "preflight-"));
    mkdirSync(join(repo, "scripts"));
    for (const f of [
      "scripts/pr-preflight.sh",
      "scripts/check-contribution-guardrails.sh",
    ]) {
      copyFileSync(join(ROOT, f), join(repo, f));
    }
    git("init", "-q", "-b", "main");
    git("remote", "add", "origin", "https://example.invalid/none.git");
    commit("chore(dx): base");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
  });

  after(() => rmSync(repo, { recursive: true, force: true }));

  it("passes a conventional message", () => {
    freshBranch("good");
    commit(GOOD);
    const r = preflight("--quick");
    assert.equal(r.status, 0, r.out);
  });

  it("fails a header that is not conventional", () => {
    freshBranch("bad-header");
    commit("Add a thing");
    const r = preflight("--quick");
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /BEFORE pushing/);
  });

  it("fails a body paragraph that parses as an over-long footer", () => {
    freshBranch("footer-trap");
    commit(`${GOOD}\n\n${FOOTER_TRAP}`);
    const r = preflight("--quick");
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /footer-max-line-length/);
  });

  it("does not re-check commits that are already on the remote", () => {
    freshBranch("published");
    commit("Not conventional but already published");
    git("update-ref", "refs/remotes/origin/published", "HEAD");
    git("branch", "--set-upstream-to=origin/published", "published");
    const r = preflight("--quick");
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /no unpushed commits/);
  });

  it("blocks a git push when a message fails, and names the fix", () => {
    freshBranch("push-bad");
    commit("Add a thing");
    const r = pushGate("git push -u origin push-bad");
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, /PUSH GATE/);
  });

  it("allows a git push of a good message", () => {
    freshBranch("push-good");
    commit(GOOD);
    assert.equal(pushGate("git push -u origin push-good").status, 0);
  });

  it("ignores a branch delete, a dry run and a quoted mention", () => {
    freshBranch("push-ignored");
    commit("Add a thing");
    assert.equal(pushGate("git push origin --delete old-branch").status, 0);
    assert.equal(pushGate("git push --dry-run origin push-ignored").status, 0);
    assert.equal(pushGate('echo "git push origin x"').status, 0);
  });

  it("ignores commands that are not git push", () => {
    assert.equal(pushGate("git status").status, 0);
    assert.equal(pushGate("git commit -m 'Add a thing'").status, 0);
  });

  it("applies push flags only to the git push part of a chained command", () => {
    freshBranch("chain");
    commit("Add a thing", "chain.txt");
    for (const command of [
      "git push -u origin chain 2>&1 | tail -n 5",
      "git log --oneline -n 3; git push",
      "ls -d docs && git push",
    ]) {
      assert.equal(pushGate(command).status, 2, command);
    }
  });

  it("blocks one command that commits and pushes, since the new message cannot be checked first", () => {
    freshBranch("both");
    commit(GOOD, "both.txt");
    const r = pushGate(
      'git commit -m "chore(dx): x" && git push -u origin both',
    );
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, /separate command/);
  });

  it("reports a commitlint crash as could not run, and lets the push through", () => {
    freshBranch("crash");
    commit(GOOD, "crash.txt");
    const bin = join(repo, "node_modules", ".bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "commitlint"),
      '#!/bin/sh\necho "Error: Cannot find module x" >&2\nexit 1\n',
      { mode: 0o755 },
    );
    try {
      const r = preflight("--quick");
      assert.equal(r.status, 2, r.out);
      assert.match(r.out, /could not run/);
      assert.equal(pushGate("git push -u origin crash").status, 0);
    } finally {
      rmSync(join(repo, "node_modules"), { recursive: true, force: true });
    }
  });

  // Last: it moves main forward.
  it("does not check main's own commits after merging main into a published branch", () => {
    freshBranch("pub");
    commit(GOOD, "pub.txt");
    git("update-ref", "refs/remotes/origin/pub", "HEAD");
    git("branch", "--set-upstream-to=origin/pub", "pub");
    git("checkout", "-q", "main");
    // GitHub adds " (#123)" when squashing, which pushes many headers over the 100 character limit.
    commit(
      `chore(dx): ${"a header that runs well past the limit ".repeat(3)}`,
      "main.txt",
    );
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("checkout", "-q", "pub");
    git("merge", "-q", "--no-edit", "main");
    const merged = preflight("--quick");
    assert.equal(merged.status, 0, merged.out);
    assert.equal(pushGate("git push origin pub").status, 0);
    commit("Add a thing", "pub2.txt");
    assert.equal(
      preflight("--quick").status,
      1,
      "a new bad commit is still caught",
    );
  });
});
