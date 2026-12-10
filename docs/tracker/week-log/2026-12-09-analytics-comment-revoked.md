# 2026-12-09 — reporting role loses `workflow_events.comment`

Owner decision (option A, in conversation): the reporting role no longer reads `workflow_events.comment`.

- Migration 0118 had kept the column granted because "all five datasets read it". I checked `docker/superset/bootstrap.py`: no dataset selects the column (the five use `event_type`, and the only `comment` matches are `event_type = 'comment'` filters). The reason had gone stale; the grant only let SQL access in Superset read every comment in a tenant.
- Migration 0178 revokes `SELECT (comment)` (guarded on the role existing). The grant-set test drops the column from its list; a new test shows the role is refused it; the two own-rows tests in `reporting-grants` now read `actor_id` instead.
- Can it fail: re-granting the column on the test database fails three tests (the two grant-set comparisons and the refusal); revoking it again passes all 35.
- `docs/specs/reporting-metadata-masking-repair.md`: OQ-1 closed, decision table updated.
- **For the owner (ADR edit):** ADR-001 Amendment 1's `workflow_events` row still lists `comment` among the readable columns. The 0118 header comment says the same, left as history.
