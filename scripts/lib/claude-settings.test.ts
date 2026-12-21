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

  it("accepts rules that name what they approve", () => {
    assert.deepEqual(
      findBlanketAllows([
        "Bash(git status)",
        "Bash(playwright-cli snapshot*)",
        "Bash(playwright-cli open http://localhost:3001/*)",
        "Bash(find . *)",
        "Bash(.claude/hooks/*)",
      ]),
      [],
    );
  });
});
