/**
 * A permission rule that pre-approves every sub-command of one tool: `Bash(tool *)`, `Bash(tool:*)` or `Bash(*)`.
 * Such a rule let `playwright-cli attach`, `run-code` and `upload` run with no prompt (review of #1399); an allow
 * rule has to name the sub-commands it approves.
 */
const BLANKET_BASH_ALLOW = /^Bash\((?:\*|[\w.-]+(?: \*|:\*))\)$/;

export function findBlanketAllows(allow: readonly string[]): string[] {
  return allow.filter((rule) => BLANKET_BASH_ALLOW.test(rule));
}
