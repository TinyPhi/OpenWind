# 2026-12-28: checks that could pass without checking (#ISSUE)

PR #PULL.

- `turbo.json`: `test:isolation` is no longer cached, like `test:e2e`. It hashed only its own test files, so after a change in the app's own source turbo could answer with an old pass.
- `turbo.json`: `test` also hashes the files outside a package that tests read: module seeds, observability config, compose files, `Dockerfile.bootstrap`, the sign-in claim names in `auth` and `admin-ui`, the worker isolation fixtures and the Superset erasure runbook. A change to one of them runs every package's tests again.
- Migrations need no entry: `@platform/db` is a dependency of the root package, so a migration change already alters every hash.
- CI results were not affected: its test job restores no turbo cache. This is about local runs.
- Not covered: architecture tests in `api` and `worker` that scan the source of other packages. `test` in those two apps also runs `tests/isolation` and is still cached.
- `check-contribution-guardrails.sh` stops with an error when git cannot compare with the base commit. Before, both file lists were empty and it printed PASS.
- Eight tests that always failed on a Windows checkout now pass or skip there: CRLF in `index.css`, `pnpm` being a `.cmd` file, and no Unix file modes or `O_NOFOLLOW`. The conditions apply to Windows only.
