# 2026-12-07 — Tracker catch-up for the Superset erasure work (#1233)

Docs only, no code. Raised in the review of #1218 (G3) and held until #1218 and #1214 had both merged.

## Done

- **Tracker.** Header, 3D, 3F and 3G rows and the Open Tickets table reflect the merges since 2026-12-01: #1213 and #1218
  (erasure requests table and the sweep that reads it), #1214 (Stage 2 sign-off record), #1216 (security alerting),
  #1223 (schedule floor warning volume). Open Tickets regenerated: 44 open, 44 listed (nine rows added: #1222,
  #1224, #1227, #1228, #1229, #1231, #1233, #1236 and #1237; #641, #1212, #1205, #1207, #1232, #200 and #344 were closed 2026-12-07 and dropped; #1236 and #1237 were filed
  for what #200 and #344 left over).
- **Stage 2 sign-off record.** Criteria 7 and 8 moved from Pending to Verified, with the evidence: the reconcile sweep reads
  `superset_erasure_requests`, and `superset-erasure-reconcile.isolation.test.ts` covers a request past day 90 and a
  missed 30-day target. "Checked By" stays `_Pending_`: the gate owner countersigns.

## Left alone

- Criteria 17 and 19 to 22 of the sign-off record and the prerequisite environment are human steps; #728 stays open.
- #1208 item 1 (script placement) needs its own change and a `/security-review`.
