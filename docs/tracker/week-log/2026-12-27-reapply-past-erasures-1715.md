# 2026-12-27 — backfill for people erased before #1714 (#1715)

The issue offered a backfill or a runbook step to re-run erasure. A re-run is not possible from the app (an erased
person is no longer a member, so the route answers 404), so the backfill is a script that calls the same erasure
function for each id in the erasure audit entries. It therefore also covers #1713's templates once that is merged, and
anything erasure learns later. It skips anyone who is a member again. It needs running once per deployment.
