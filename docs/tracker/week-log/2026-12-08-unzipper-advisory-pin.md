# 2026-12-08 — Pin unzipper past a new high advisory (GHSA-2756-j7rr-9464)

The daily dependency audit on main went red after a new high-severity advisory was published for `unzipper` 0.12.3 and older (zip-slip through a sibling-prefix path check bypass). It is not caused by any change in the repository; open PRs only warn.

## Done

- **Pin:** `unzipper: ">=0.12.4 <0.13"` in `pnpm-workspace.yaml`, with the advisory, why it is not reachable, and when to revisit. The lockfile now resolves 0.12.5 (it was 0.10.14).
- **Why it is not reachable:** only `exceljs` 4.4.0 pulls it in, and the export code only writes workbooks; nothing extracts an archive to disk. The pin keeps the audit green and removes the question.
- **Checked on the new version:** the worker export tests (17) and the api entity-type export tests (46) pass. They read written workbooks back through exceljs, which is the path that uses unzipper.
- `pnpm audit --audit-level=high` now reports no high findings (14 left: 12 moderate, 2 low).

## Left alone

- exceljs still asks for `unzipper ^0.10`; the pin overrides that. Drop it when exceljs moves to a patched version or is replaced.
