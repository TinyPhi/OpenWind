import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { findBlanketAllows } from "./claude-settings.js";

const SETTINGS = resolve(
  import.meta.dirname,
  "..",
  "..",
  ".claude",
  "settings.json",
);

function readAllow(): string[] {
  const parsed: unknown = JSON.parse(readFileSync(SETTINGS, "utf8"));
  assert.ok(parsed !== null && typeof parsed === "object");
  const permissions = (parsed as { permissions?: { allow?: unknown } })
    .permissions; // shape asserted just below; JSON.parse gives unknown
  assert.ok(
    Array.isArray(permissions?.allow),
    "permissions.allow must be an array",
  );
  return permissions.allow.map(String);
}

describe(".claude/settings.json permissions", () => {
  it("parses and has an allow list", () => {
    assert.ok(readAllow().length > 0);
  });

  it("pre-approves no whole tool", () => {
    assert.deepEqual(findBlanketAllows(readAllow()), []);
  });
});

describe("findBlanketAllows", () => {
  it("flags a rule that approves every sub-command of a tool", () => {
    assert.deepEqual(
      findBlanketAllows([
        "Bash(playwright-cli *)",
        "Bash(docker:*)",
        "Bash(*)",
      ]),
      ["Bash(playwright-cli *)", "Bash(docker:*)", "Bash(*)"],
    );
  });

  it("flags the same rule written without a space, and behind a package runner", () => {
    assert.deepEqual(
      findBlanketAllows([
        "Bash",
        "Bash(playwright-cli*)",
        "Bash(npx playwright-cli *)",
        "Bash(pnpm exec *)",
        "Bash(pnpm dlx tool:*)",
      ]),
      [
        "Bash",
        "Bash(playwright-cli*)",
        "Bash(npx playwright-cli *)",
        "Bash(pnpm exec *)",
        "Bash(pnpm dlx tool:*)",
      ],
    );
  });

  it("lets the read-only commands the project allows on purpose through", () => {
    assert.deepEqual(findBlanketAllows(["Bash(ls*)", "Bash(grep*)"]), []);
  });

  it("accepts rules that name what they approve", () => {
    assert.deepEqual(
      findBlanketAllows([
        "Bash(git status)",
        "Bash(playwright-cli snapshot*)",
        "Bash(playwright-cli open http://localhost:3001/*)",
        "Bash(find . *)",
        "Bash(pnpm typecheck*)",
        "Bash(npx tsx scripts/check-docker-services.ts*)",
        "Bash(.claude/hooks/*)",
      ]),
      [],
    );
  });
});
