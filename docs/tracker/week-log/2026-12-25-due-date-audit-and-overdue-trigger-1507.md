# 2026-12-25 — due date edit audit and the overdue trigger in the wizard (#1507)

**Track:** none (due-date, `docs/specs/due-date.md`). **Decisions:** owner, 2026-12-25: audit due date edits; offer the overdue trigger.

## Done

- **Audit (R9).** The engine adds the old and new `dueDate` to the audit snapshots only when an edit changes it, on
  the four edit paths. The path for an edit of only the due date, which wrote no audit entry, now writes one for a due
  date change (and still none for an assignee or state change on its own). The isolation test failed on the old
  engine for all four paths.
- **Wizard (R10).** The API's trigger list gains `entity.due_date_overdue` with an `entityTypeId` scope; the wizard
  offers "Overdue", saves and reopens it, and every locale file has the strings.
- The spec: §C no longer lists audit as out of scope, R9 and R10, tasks T18 and T19 (T17 is #1530's), and B4 corrected.

## Found while building

- B4 said the overdue trigger "can be used only through the API". It could not: the API refused the trigger type, so
  no rule could be built on it at all.
- The mocked `updateEntity` due-date tests in `engine.test.ts` needed two more queued reads for the new audit lookup.
  The extra reads are queued inside the one test that reaches them, because a `mockReturnValueOnce` left unused leaks
  into the next test (it failed `deleteEntity` until moved).

## Not done

- The wizard change is not browser-verified; the stack on this machine runs older images.
- The record page does not show the audit trail of due date changes; it is in the audit log only.
