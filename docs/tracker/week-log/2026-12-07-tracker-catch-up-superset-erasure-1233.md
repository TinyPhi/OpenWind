# 2026-12-07 — Tracker catch-up for the Superset erasure work (#1233)

Docs only, no code. Raised in the review of #1218 (G3) and held until #1218 and #1214 had both merged.

## Done

- **Tracker.** Header, 3D, 3F and 3G rows and the Open Tickets table reflect the merges since 2026-12-01: #1213 and #1218
  (erasure requests table and the sweep that reads it), #1214 (Stage 2 sign-off record), #1216 (security alerting),
  #1223 (schedule floor warning volume). Open Tickets regenerated: 49 open, 49 listed (nine rows added: #1212, #1222,
  #1224, #1227, #1228, #1229, #1231, #1232, #1233).
- **Stage 2 sign-off record.** Criteria 7 and 8 moved from Pending to Verified, with the evidence: the reconcile sweep reads
  `superset_erasure_requests`, and `superset-erasure-reconcile.isolation.test.ts` covers a request past day 90 and a
  missed 30-day target. "Checked By" stays `_Pending_`: the gate owner countersigns.

## Left alone

- #641 and #1212 are done in code but still open at the time of writing; their rows say so and should be dropped from the
  Open Tickets table when they are closed.
- Criteria 17 and 19 to 22 of the sign-off record and the prerequisite environment are human steps; #728 stays open.
- #1208 item 1 (script placement) needs its own change and a `/security-review`.
