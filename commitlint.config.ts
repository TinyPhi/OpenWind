import type { UserConfig } from "@commitlint/types";

const MAX_BODY_LINE = 150;
// Dependabot writes release tables and links into its commit bodies, and offers no way to wrap them.
const FROM_DEPENDABOT = /^Signed-off-by: dependabot\[bot\] </m;

const config: UserConfig = {
  extends: ["@commitlint/config-conventional"],
  plugins: [
    {
      rules: {
        "body-line-length-unless-dependabot": ({ raw, body }) => [
          FROM_DEPENDABOT.test(raw ?? "") ||
            (body ?? "").split("\n").every((l) => l.length <= MAX_BODY_LINE),
          `body's lines must not be longer than ${MAX_BODY_LINE} characters`,
        ],
      },
    },
  ],
  rules: {
    // Enforce scope from the list of known scopes
    "scope-enum": [
      2,
      "always",
      [
        // Packages
        "entity-engine",
        "workflow-engine",
        "automation-engine",
        "connector-sdk",
        "plugin-sdk",
        "auth",
        "notifications",
        "files",
        "audit",
        "ai",
        "db",
        "ui",
        "config",
        "logger",
        // Apps
        "api",
        "worker",
        "admin-ui",
        "portal",
        // Modules
        "crm",
        "helpdesk",
        "hrms",
        "reimbursements",
        "projects",
        "invoicing",
        "procurement",
        // Cross-cutting
        "deps",
        "deps-dev", // the scope Dependabot gives devDependency updates; a person would use "deps"
        "ci",
        "docs",
        "dx",
        "security",
        "perf",
      ],
    ],
    "type-enum": [
      2,
      "always",
      [
        "feat", // new feature
        "fix", // bug fix
        "perf", // performance improvement
        "refactor", // code change that neither fixes a bug nor adds a feature
        "test", // adding or updating tests
        "docs", // documentation only
        "chore", // build process, dependency updates, tooling
        "ci", // CI/CD changes
        "revert", // revert a previous commit
        "security", // security fix or improvement
      ],
    ],
    "subject-case": [2, "always", "lower-case"],
    "subject-max-length": [2, "always", 100],
    "body-max-line-length": [0],
    "body-line-length-unless-dependabot": [2, "always"],
  },
};

export default config;
