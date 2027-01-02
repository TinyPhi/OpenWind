# 2027-01-01: Release versions (#1737, part 1)

- Production API, worker, web and bootstrap images are named and labelled by version, taken from the git tag by
  `scripts/release-env.sh`. Before this, each build overwrote the last one, so there was nothing to go back to.
- The version and commit are logged at API and worker start, and shown to platform admins through
  `GET /platform-admin/version`. `/health` and `/ready` stay silent about it.
- `pnpm release:prepare <version>` checks the state of `main` and writes the version section of `CHANGELOG.md`.
- New runbook: `docs/runbooks/releasing.md`.
- Still open in #1737: the upgrade and rollback runbook, rehearsed on throwaway data, and the first tag, `v0.1.0`.
