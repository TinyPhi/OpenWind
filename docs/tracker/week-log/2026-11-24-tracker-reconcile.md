# 2026-11-24 — Roadmap tracker reconcile

Dedicated sync pass. The tracker header was last updated 2026-10-31 (reconcile #1146). Every claim
below was checked against `gh` (merge dates, closing PRs, open issues) on 2026-11-24.

## Previous header line (moved verbatim)

> **Last updated:** 2026-10-31 — dedicated sync pass: 3D/3E/3G rows and the sandbox, org-view, on-call and i18n efforts extended from merged PRs since 2026-10-09; Open Tickets regenerated (87 open, 77 listed).

## Done

- Rows extended from the 44 PRs merged 2026-11-01 to 11-23: 3D, 3E, 3G, 3H, and the org-directory,
  sandbox, on-call rotation and multi-lingual efforts. The scorecard now says 6 efforts outside the
  table (it said 2).
- Open Tickets regenerated: 43 open, all listed (was 87 open, 77 listed). Closed since 2026-10-31
  and removed from the table include #1137–#1140, #1142, #1143, #1132, #1133, #1076, #1078, #1079,
  #792, #793, #810, #916, #1108, and all the on-call and i18n review children (#1089–#1099, #1116–#1126).
- #1190 (review follow-ups from #1184) added; #611's note corrected (it said blocked on 3E, which has
  merged); #200's note now says every child issue is closed.

## Found

- **#1162 (on-call rotation DST arithmetic) was closed, but its fix was not merged.** #1185's body says
  "Fixes #1161. Does not fix #1162", and GitHub read "fix #1162" in the second sentence as a closing
  keyword: the issue was closed 3 seconds after #1185 merged (2026-11-20). The DST work is in open
  PR #1187, whose review found a one-hour error in `Australia/*` and `Pacific/Auckland` zones on
  transition days. The owner reopened it the same day, so it is back in the Open Tickets table (43 open).
- PR #1182 (#1141) showed `CHANGES_REQUESTED` on 2026-11-24. The author reported fixes for every
  must-fix in `0e5e4a49`, pending re-review.

## Not done

- No scorecard percentages changed; the track % values are estimates and nothing here moved a track's
  headline. `CLAUDE.md`'s Current focus table was left alone for the same reason.
- `docs/reviews/pending-review-findings.md` still lists #198, #540 and #688, which are no longer
  open. They were not checked individually here; verify before removing the rows.
- Specs' own task tables (org-directory still says `todo` throughout) were not touched.

## Update 2026-11-30 (review round 1 on #1193)

- **#1187 merged 2026-11-26** (`c9ee3229`), so the 3E row, the on-call rotation effort row and the
  Open Tickets rows for #1158 and #1162 now describe it as merged. Its body had no closing
  references, so #1158 and #1162 stayed open after the merge; both are now closed. Open Tickets
  went from 43 to 41, then to 42 with #1195 (non-blocking findings from the #1182 re-review), and the
  set matches `gh issue list --state open` exactly.
- **#1194 merged 2026-11-29** (#1190 G2, G4, S1–S4). #1190 stays open for G3, which waits for a
  migration number.
- **#1182 (#1141)** got changes requested again on 2026-11-29: one merge blocker (a sweep outside
  `full` mode resets every pending-erasure alert) and five non-blocking items. The 3D and 3G
  cells and the #1141 row say so.
