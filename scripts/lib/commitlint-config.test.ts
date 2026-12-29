import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, it } from "node:test";

const ROOT = resolve(import.meta.dirname, "..", "..");

/** Runs the real commitlint with the repository's config on one message, as the "Validate commit messages" job does. */
function lint(message: string): { ok: boolean; output: string } {
  const run = spawnSync(
    "pnpm",
    ["exec", "commitlint", "--config", "commitlint.config.ts"],
    {
      cwd: ROOT,
      input: message,
      encoding: "utf8",
      // On Windows pnpm is a .cmd file, which only a shell can start. The arguments above are fixed.
      shell: process.platform === "win32",
    },
  );
  return { ok: run.status === 0, output: run.stdout + run.stderr };
}

describe("commitlint.config.ts scopes", () => {
  it("accepts the scope Dependabot gives a devDependency update", () => {
    const result = lint("chore(deps-dev): bump vite from 6.4.5 to 6.4.6");
    assert.equal(result.ok, true, result.output);
  });

  it("still accepts deps, which Dependabot gives a runtime dependency update", () => {
    const result = lint("chore(deps): bump hono from 4.13.11 to 4.13.16");
    assert.equal(result.ok, true, result.output);
  });

  it("still rejects a scope that is not in the list", () => {
    const result = lint("chore(not-a-scope): do something");
    assert.equal(result.ok, false);
    assert.match(result.output, /scope must be one of/);
  });
});

describe("commitlint.config.ts body line length", () => {
  const long = `| ${"a".repeat(200)} |`;
  const signed = "Signed-off-by: dependabot[bot] <support@github.com>";

  it("accepts a long line in a Dependabot commit", () => {
    const result = lint(
      `chore(deps): bump the minor-and-patch group\n\n${long}\n\n${signed}`,
    );
    assert.equal(result.ok, true, result.output);
  });

  it("rejects a long line in any other commit", () => {
    const result = lint(`fix(api): correct a thing\n\n${long}`);
    assert.equal(result.ok, false);
    assert.match(result.output, /body's lines must not be longer than 150/);
  });

  it("still checks the header of a Dependabot commit", () => {
    const result = lint(`chore(not-a-scope): bump x\n\n${long}\n\n${signed}`);
    assert.equal(result.ok, false);
    assert.match(result.output, /scope must be one of/);
  });
});
