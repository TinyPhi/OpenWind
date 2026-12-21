/**
 * A permission rule that pre-approves every sub-command of one tool: `Bash`, `Bash(*)`, `Bash(tool *)`,
 * `Bash(tool:*)`, `Bash(tool*)`, and the same behind a package runner (`npx`, `pnpm exec`, `pnpm dlx`, `bunx`).
 * Such a rule let `playwright-cli attach`, `run-code` and `upload` run with no prompt (review of #1399); an allow
 * rule has to name the sub-commands it approves.
 */
const BLANKET_BASH_ALLOW =
  /^Bash(?:\((?:(?:npx|pnpm exec|pnpm dlx|bunx) )?[\w.-]*(?: \*|:\*|\*)\))?$/;

/** Read-only commands the project allows with a trailing `*` on purpose. */
const KNOWN_READ_ONLY = new Set(["Bash(ls*)", "Bash(grep*)"]);

export function findBlanketAllows(allow: readonly string[]): string[] {
  return allow.filter(
    (rule) => BLANKET_BASH_ALLOW.test(rule) && !KNOWN_READ_ONLY.has(rule),
  );
}
