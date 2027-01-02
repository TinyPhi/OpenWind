# 2027-01-02: Full restore rehearsal (#1736, part 2)

- Backed up a throwaway server (OpenBao, Zitadel, database, files) to encrypted storage, switched it off and restored it onto
  an empty one. Sign-in, the uploaded file and the stored credential all worked. Times are in the runbook.
- Found that SLA, due-date and reminder timers exist only in Redis once queued, so a restore lost them without any error. The
  runbook now has a tested step that queues them again.
- Found that the documented Zitadel restore (`--clean` over the existing database) ends with errors. Replaced it.
- Found that Zitadel reports ready with a wrong master key, so the runbook asks for a real sign-in.
- Took in the review notes on #1826: clear only the job queues, drain them before a rollback, and the wording on migrations.
- Still open in #1736: repeating this on the pilot server with the real OpenBao, and choosing the storage provider.
