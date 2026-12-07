# 2026-12-07 — The "not owed" close asks Superset, not Redis (#1231)

Follow-up G4 from the #1218 review. Design chosen by the owner on 2026-12-07 from three options (live re-check; HMAC with a new config secret; OpenBao Transit HMAC): the live re-check, because it needs no new secret, config or ADR-023 decision.

## Done

- `confirmStage2Off` (`apps/worker/src/superset-selfcheck-probe.ts`): opens a session, reads Superset's status route, and returns the time of the check only if Stage 2 is off, erasure is available and the smoke erase is a no-op; null otherwise, and for any failure to ask. It never reads or writes the Redis key.
- `runSupersetErasureReconcile` uses the stored check only to decide whether a close is worth trying. It then calls `confirmStage2Off`; with null it closes nothing and logs `the stored self-check says Stage 2 is off but Superset did not confirm it just now`. The close uses the live check's time (`erasedAt` and the audit summary).
- The probe helpers moved out of `superset-erasure-selfcheck.ts` (it builds a BullMQ worker on import) into `superset-selfcheck-probe.ts`; the self-check re-exports what its tests and `index.ts` import. Its 24 existing tests pass unchanged, and so does the rest of the worker's `src/` unit suite (672 tests).
- Tests: six for the probe (on, erasure unavailable, smoke not a no-op, unreachable, bad status, success) and three for the sweep (planted value closes nothing, live time used, no probe when the stored value could not close anything). With the sweep trusting the stored value again, the first two fail.
- Runbook paragraph and CHANGELOG updated; the runbook links the behaviour to #1231.

## Left alone

- The stored check is still unsigned and still read by the API and the tenant purge to choose their mode. A forged "Stage 2 off" there could make `cache-only` look verified when Superset has Stage 2 on, but only where this service's own setting is already `cache-only`, which is the mismatch the self-check's alerts exist for. The issue was about the destructive close; signing the key for every reader stays an option if that risk is judged to matter (it needs a config secret, ADR-023).
- One more request to Superset per sweep, and only when the stored check says the close could happen: a login, a status call and a smoke erase every 5 minutes against a limit of 10 requests a minute. Probing lazily, only when a tenant has an unverified open request, would save that and was not done: it needs a new database read for little gain.
- `/security-review` (no blocking findings) noted that the live answer is not authenticated either: `SUPERSET_INTERNAL_URL` defaults to plain http, so someone on the path between the worker and Superset could answer it. That is a network position, not just Redis access, so it is strictly harder, and the runbook now says so. `docs/deployment-hardening.md` does not yet require a private network or TLS for that URL; that is a policy line left for the owner.
