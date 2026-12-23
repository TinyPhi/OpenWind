# 2026-12-23: inspection module spec, review fixes (#1442)

Docs only. No code, no migration, no ADR. Answers PrabhuVijit's changes-requested review of `04773565`.

## Done

- **M-1, fixed.** The spec said `started_at` and `submitted_at` are engine-written and refuse a client value. They are not: `readOnly` on a field is a form hint that no server code reads, and nothing in the workflow or automation engine writes tender's `submitted_at` either (checked: `set-field` writes a fixed value, and no non-test code under `packages/` or the API and worker apps mentions the column). The two fields are removed from the `inspection` record. The times are read from `workflow_events`, which is append-only and written by the engine at each transition (G14, D14, open, recommended).
- **M-2, fixed.** "Only the assignee can start and submit" cannot be configured: the engine has three actor conditions (`actor_is_creator`, `actor_not_creator`, `actor_not_prior_actor`) and none refers to the assignee. R4 is relaxed for phase 1 the way R10 is, and an `actor_is_assignee` condition is added to P5 so it is built once with worker scoping (G15, D15, open, recommended).
- **G-1 to G-4, fixed.** Each is now a gap and an open decision, with the spec's own claims corrected to match: who may download the evidence file, because its EXIF carries the GPS position (G16, D16); the 10 MB image cap, against the 100 MB the spec quoted (G17, D17); catch-up for fan-out rules, which a regulated cycle cannot lose silently (G18, D18, matching #1444's rule for WhatsApp summaries); and retention against erasure for worker location, which now has a decision row (G19, D19).
- **S-1 to S-3, fixed.** The P2 unique guard is keyed on `(rule, subject, period_key)`, not `scheduled_at`, so editing a schedule mid-cycle cannot make a second inspection. P4 now says solution packs keep the `app_user` and tenant guard and drop only the sandbox check. T19 and T20 follow T18 in the task table.
- Two backprop entries (B5, B6) record how the spec got these two claims wrong. Both were copied from a comment or assumed, not read from the code.

## Open for the owner

D14 to D19 are open decisions with a recommendation each; none is decided here. D19 needs legal input before the first customer.

## Found along the way, not fixed here

Tender has the same gap as M-1: its seed calls `submitted_at` and `submitted_by` engine-written, but nothing writes them. A tender record's two fields stay empty unless a client sets them. This is outside this PR; it goes through `docs/reviews/pending-review-findings.md` before anyone picks it up.

## Round 2: re-review of `22147bf7` (approved)

PrabhuVijit approved with no must-fix items. His two good-to-fix points and three suggestions are folded in, each as a proposal for the owner, not a decision:

- **G-1 (D14).** The retention sweep deletes the transition history that the times now come from, once the evidence window passes (default 2555 days, per tenant 365 to 7300). D14 now lists three options and leans to stating the loss for phase 1.
- **G-2 (D13, P2).** A NULL `period_key` defeats the unique guard because Postgres treats NULLs as distinct. P2 and D13 now require the key whenever a target is set, enforced at rule save and by a check constraint, with tests. Added while folding: a mistyped period token renders the same text every cycle and would block every later cycle, so unknown tokens are rejected at save. §V and B7 record it.
- **S-1.** List views and reports cannot read the times from the list response. T5 and D14 say so.
- **S-2.** Tender's never-written `submitted_at` and `submitted_by` are now in `docs/reviews/pending-review-findings.md`.
- **S-3.** D16 says every worker holding `agent` can download every evidence file with its GPS position, which follows from D10.

## Round 3: D13 to D19 decided (owner, 2026-12-23)

- **D13:** the period-key condition is confirmed (refuse an empty key or an unknown token at save, a check constraint, tests).
- **D14:** (c): the times come from the transition history; the loss after the evidence window is stated for phase 1 (R4, §V).
- **D15:** (a) now, (b) with worker scoping before the mobile client. **D16:** (b), downloads restricted to `detailsVisibleTo`. **D17:** (a), a per-field `maxBytes`. **D18:** (a), catch up the latest missed fire and record and alert the older ones.
- **D19:** (b), a forensic class that overrides erasure, conditional on counsel confirming a legal basis before the first customer (new T21). The earlier recommendation, (a) with location optional by default, stays the fallback. This also needs an ADR-015 amendment, which is the owner's.

## Round 4: the file-metadata note written into the spec

At the owner's instruction, P1 of `docs/specs/inspection-module-engine-proposals.md` is now the decision
note for file metadata (D1, D8, D16, D17, D19). It is part of the spec and takes no ADR number.

- D16 and D19 are recorded as decided, not recommended. The erasure risk now states the owner's choice (a
  forensic class that overrides erasure, conditional on counsel, T21) and the fallback.
- A phase 1 limit is stated: workers hold `agent`, which is in the default `detailsVisibleTo`, so the
  download rule does not hide a photo's position from other workers.
- T19 no longer waits on T20, since its note is written; the engine work builds nothing that depends on how
  T21 comes out.
