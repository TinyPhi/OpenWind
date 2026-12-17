# 2026-12-09 — #1283: dedupe rows and the retention window, decided

The owner accepted option A: the automation-execution success rows that dedupe an event are deleted with the rest of the table at the retention window, and the residual (an event older than the window could run a rule again) is recorded, not engineered away.

Reasoning kept in `docs/specs/retention-classes.md` item 7: dedupe covers delivery retries (minutes to hours); the only replay path for an old event is an admin replaying a dead-lettered one; `dead_letter_events` is swept at the same age. Options not taken: a longer-lived dedupe row (a second retention class holding event data that can carry personal data) and a hash-only record (new schema for a case with no known path).
