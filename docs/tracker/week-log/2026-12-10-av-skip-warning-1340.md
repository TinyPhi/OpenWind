# 2026-12-10 — antivirus skip warning and prospect-server docs (#1340)

Owner decisions on #1340: Q1 yes (scan on any server prospects sign in to; skip only on a laptop or presenter-only demo), Q2 both (a loud warning and a distinct stored status).

- **This change:** `logAvScanSkipWarning` in `@platform/files`, called at startup by the API and the worker; three docs updated; a unit test for the warning (on, off, read from config).
- **Next, separate PR:** the `unscanned` status. It needs a migration on `files.scan_status` (a CHECK constraint on a large table, so the lock rules in `new-migration.md` apply), the engine path that sets it instead of `clean` when the scan is skipped, a read path that never serves it as if it were `clean` without a decision on whether it is served at all, and the UI label.
- **Not done from the issue:** S1 (a log line when ClamAV is unreachable and `SKIP_AV_SCAN` is unset) and the live `docker compose up` of each stack; S2 is the owner's (`.env.production.example` is a protected path).
