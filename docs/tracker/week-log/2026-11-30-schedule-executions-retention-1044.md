# 2026-11-30 — `schedule_executions` retention decision (#1044)

The open question in #1044 (sweep aged execution rows, or not) answered as "not", as an ADR-017
addendum for the owner to accept.

## Done

- ADR-017 addendum 2026-11-30 (Status: Accepted 2026-11-30 by PrabhuVijit; A1 unconditionally, A2 with conditions C1 and C2): aged `schedule_executions` rows are not swept and
  the table stays append-only, with the reasons, the rejected alternative (a narrow retention role on
  the 90-day noise window) and the triggers that would reopen it.
- `docs/specs/retention-classes.md` item 7 now says the table is outside the sweep by decision.

## Checked before writing it

- Rows hold ids, times, a status and a sanitized `error_code`: no personal data.
- No unique constraint on `(rule_id, scheduled_at)`, and only the history endpoint reads the table
  (`apps/api/src/routes/admin/schedule-rules.ts`), so nothing depends on old rows.
- The cron validator (`packages/scheduler/src/cron.ts`) checks only that an expression parses; the
  spec says minute-level 5-field cron. There is no frequency floor, so the worst case is one row a
  minute per rule, about 525,600 a year. The ADR answers it with Decision A2, a 60-minute floor.

- Besides tenant purge, a sandbox reset (`apps/worker/src/sandbox-reset-worker.ts`) also deletes the
  rows through a privileged path; the app role still cannot.

## Not done

- No code, migration or grant change in this PR. A minimum fire interval for rules was decided as ADR-017 Decision A2 and is built separately.
