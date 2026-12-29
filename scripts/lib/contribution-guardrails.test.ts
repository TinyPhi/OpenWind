import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, it } from "node:test";

const ROOT = resolve(import.meta.dirname, "..", "..");

function guardrails(base: string): { status: number | null; out: string } {
  const run = spawnSync(
    "bash",
    ["scripts/check-contribution-guardrails.sh", base],
    { cwd: ROOT, encoding: "utf8" },
  );
  return { status: run.status, out: run.stdout + run.stderr };
}

// On Windows `bash` can be WSL, whose git cannot open a worktree made by Windows git.
const bashSeesRepo =
  spawnSync("bash", ["-c", "git rev-parse --verify HEAD"], { cwd: ROOT })
    .status === 0;

describe("check-contribution-guardrails.sh", () => {
  it("stops with an error when the base commit cannot be found, instead of checking an empty list", () => {
    const run = guardrails("no-such-base-commit");
    assert.equal(run.status, 1, run.out);
    assert.match(run.out, /cannot compare with no-such-base-commit/);
    assert.doesNotMatch(run.out, /PASS/);
  });

  it(
    "still passes when nothing changed",
    {
      skip:
        process.platform === "win32" && !bashSeesRepo
          ? "this bash's git cannot open the checkout"
          : false,
    },
    () => {
      const run = guardrails("HEAD");
      assert.equal(run.status, 0, run.out);
      assert.match(run.out, /contribution guardrails: PASS/);
    },
  );
});
