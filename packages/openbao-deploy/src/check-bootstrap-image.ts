/**
 * Rules for Dockerfile.bootstrap (ADR-023 OQ-8, #1279). That image creates secrets and seeds the
 * database, so a rebuild must not be able to pick up different tool versions:
 *   - no unpinned global install (`npm install -g tsx turbo`, `npm i -g pnpm`);
 *   - the dependency install is frozen to pnpm-lock.yaml;
 *   - pnpm comes from the `packageManager` field through corepack;
 *   - the workspace's node_modules/.bin is on PATH, so a bare `tsx` is the lockfile's;
 *   - nothing is fetched at build time outside the lockfile: no `npx`, `pnpm dlx`, `yarn dlx`, and no
 *     `@latest` (for example `corepack prepare pnpm@latest`), because each pulls whatever is newest that day.
 * Returns the problems found; an empty list means the file follows the rules.
 */
export function checkBootstrapDockerfile(text: string): string[] {
  const problems: string[] = [];
  // Join continuation lines so a command split across lines is still one command.
  const lines = text
    .replace(/\\\r?\n/g, " ")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#"));
  const runs = lines.filter((l) => /^RUN\s/i.test(l));

  for (const run of runs) {
    if (
      /\b(npm|yarn|pnpm)\s+(install|i|add)\b[^&|;]*\s(-g|--global)\b/.test(run)
    ) {
      problems.push(`unpinned global install: ${run}`);
    }
    if (/\b(npm|yarn|pnpm)\s+(install|i|add)\s+(-g|--global)\b/.test(run)) {
      problems.push(`unpinned global install: ${run}`);
    }
    if (/(^|[\s&|;(])(npx|pnpm\s+dlx|yarn\s+dlx|bunx)\s/.test(run)) {
      problems.push(`fetches a tool outside the lockfile: ${run}`);
    }
    if (/@latest\b/.test(run)) {
      problems.push(`an unpinned @latest version: ${run}`);
    }
    if (/\bpnpm\s+install\b/.test(run)) {
      if (/--no-frozen-lockfile/.test(run) || !/--frozen-lockfile/.test(run)) {
        problems.push(
          `the dependency install must be --frozen-lockfile: ${run}`,
        );
      }
    }
  }
  if (!runs.some((r) => /\bpnpm\s+install\b/.test(r))) {
    problems.push("no `pnpm install` step found");
  }
  if (!runs.some((r) => /\bcorepack\s+enable\b/.test(r))) {
    problems.push("pnpm must come from corepack (`RUN corepack enable`)");
  }
  if (!lines.some((l) => /^ENV\s+PATH=.*\/app\/node_modules\/\.bin/.test(l))) {
    problems.push("the workspace node_modules/.bin must be on PATH");
  }
  return [...new Set(problems)];
}
