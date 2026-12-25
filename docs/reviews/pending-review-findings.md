# Pending Review Findings

**Reconciled:** 2026-08-06 — checked every row below against current `gh issue` state. #162
(tender costing-review automation) closed via PR #343, and #202 (`docker compose down -v`
foot-gun) has since closed; both rows removed per this doc's own rule below. Both ADR-backlog
items ("connector SDK shape", "write the phase-3-primer") are done — ADR-009 (accepted
2026-08-06) covers the connector SDK shape, and `.claude/context/phase-3-primer.md` now exists —
both bullets removed. #199 (`packages/ui` hollow) is also closed — verified directly against
current code (not just PR titles): the design-token layer, the `Table` primitive on all 4
previously-deferred files, and full `useHoverStyle` adoption are all shipped (see
`roadmap-tracker.md`'s #199 row for the PR list); row removed. #161 (non-idempotent seed SQL)
closed via PR #342, which fully implemented the fix with regression tests; row removed. Prior
reconciliation (2026-08-03): #194, #196, #197, and #201 closed
(rows removed); #192 and #198 still open by deliberate scope decision, not neglect; #200 has
scaffolding merged (PR #272) but was still marked "untouched" — corrected. The July-2026
internal security audit (issues #221–#267, tracked in
[roadmap-tracker.md](../tracker/roadmap-tracker.md)) is a separate, later audit round and isn't
folded into this doc.

**Consolidated:** 2026-07-24, from a full audit of `docs/reviews/2026-06-29-consulting-review.md`,
`cto-architecture-review.md`, `product-capability-review.md`, and `ux-adoption-review.md` (all
dated 2026-06-23/29). Those four files are now removed — every finding that was already resolved
is left out entirely; this doc keeps **only what's still open**, deduplicated across the four
sources, with a note on whether it already has a tracked GitHub issue.

**Why this exists:** the audit found the security/architecture findings from these reviews mostly
became tracked issues (#120–#129) and got closed. The product/UX findings from the _same reviews,
same date_ mostly never got filed as issues at all, and have sat with zero progress since
2026-06-23 as a direct result. If you pick anything up from this list, file it as an issue first —
that's the difference between the two halves of this list.

---

## Already has a tracked issue — just needs a person

**Reconciled 2026-08-19:** #143 (automation-triggered transitions absent from outbox) closed —
both phases done per `docs/tracker/week-log/archive/week-log.md`'s 2026-08-12 entries (PR #372, #380); row
removed per this doc's own rule below.

**Added 2026-09-27:** #678 and #679, both found while building #606 (`docs/specs/vendor-approval.md` §B).

**Added 2026-08-31:** #540 (rate-limit.ts trusts first X-Forwarded-For hop, spoofable if a
fronting proxy appends instead of overwrites) — found during a security review of the fix that
first made the third-party API reachable via a reverse proxy at all (previously the backend
published no host port, so this was unreachable/unexploitable). This diff's own doc uses the safe
overwrite form, but the underlying trust assumption in `rate-limit.ts` has no enforcement — see
the issue for suggested fix directions.

**Reconciled 2026-09-18:** #192 (backup/DR runbook) closed and actually resolved, not just
mechanically shipped — `docs/local-setup.md`'s "Backup & Disaster Recovery" section documents the
RPO/RTO policy this doc's row said was still pending (RPO 24h, RTO measured-not-pre-committed),
with a working nightly cron/systemd-timer scheduling section; row removed. #198's "close vs.
leave open" maintainer decision resolved the same day — **keep open**: direct repo check
confirms both deferred items (`workflow-canvas.tsx`'s slide-in panel, `record-detail.tsx`'s
access-denied overlay) are still plain, un-ARIA'd markup, not partially addressed elsewhere; the
mid-market-buyer direction confirmed the same day (see #622) makes accessibility procurement
requirements more likely to surface, not less. Row updated below, not removed.

| Finding                                                                                                                                                                                                                                                          | Issue                    | Owner      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | ---------- |
| No accessibility floor on modals — waves 1 & 2 shipped (PR #285, PR #298); 2 items deliberately deferred (workflow-canvas slide-in panel, access-denied overlay) — **decided 2026-09-18: keep open**, not a maintainer-decision gap anymore, just unstaffed work | [#198](../../issues/198) | Unassigned |
| Zero internationalization — scaffolding shipped (PR #272), ~55 of 57 files still hardcoded English                                                                                                                                                               | [#200](../../issues/200) | Unassigned |
| `rate-limit.ts` trusts the first `X-Forwarded-For` hop with no enforcement that a fronting proxy overwrites (not appends) it — spoofable rate-limit bypass if misconfigured                                                                                      | [#540](../../issues/540) | Unassigned |
| Per-user erasure misses user ids inside tenant-defined `user_ref` custom fields and free-text mentions in `entity_instances.fields` (found during #635)                                                                                                          | [#688](../../issues/688) | Unassigned |

---

## No tracked issue yet — file before picking up

### Found during #678 (automation trigger_config scoping, 2026-09-27)

- **System-template entity types are protected from tenant renames by RLS alone.**
  `updateEntityType` (`packages/entity-engine/src/entity-types.ts` ~197–235) explicitly includes
  `tenant_id IS NULL` rows in its SELECT and UPDATE. Only the `tenant_type_write` RLS policy
  (migration 0037) stops a tenant admin from renaming one; the explicit-filter layer doesn't. The
  comment there saying `entity_types` has no RLS is stale. Since #678, rules scoped by
  `{"entityType": name}` match system templates by name, so a regression here would let one
  tenant change what every tenant's name-scoped rules match. Fix: exclude NULL-tenant rows from
  the tenant update path explicitly.

### Found during #973 review (mandatory ticket fields, 2026-10-16)

- **A sub-task's remark comment can fail without the caller knowing.** `create-child.ts` posts
  the remark as the first comment after the sub-task commits, best effort: a failure is only
  logged and the route still returns 201. The remark itself is stored on the record
  (`entity_instances.remark`), but the comment thread misses it. Fix: report the failure in the
  response (a non-fatal warning) and show it in the UI, or retry the comment from the outbox.

### Found during the inspection spec review (2026-12-23)

- **Tender's `submitted_at` and `submitted_by` are never written.** The tender seed calls both
  engine-written, but `readOnly` on a field is a form hint that only admin-ui reads, `set-field`
  writes a fixed value, and no engine code stamps either field. A tender record's two fields stay
  empty unless a client sets them through the update route. Fix options: read the times from
  `GET /entities/:id/transitions/history` (as the inspection spec does), or stamp them at transition
  (an engine change). Tracked in #1455. **Resolved 2026-12-25 (owner decision, #1515 option A):** the two
  fields are removed from the tender seed, and the times are read from the transition history.

### ADR backlog (all from the 2026-06-29 consulting review, still open)

ADRs are human-authored per `CLAUDE.md` convention — these are intentionally **not**
filed as GitHub issues; they're tracked here and via `CLAUDE.md`'s Phase 3 table instead.

- ADR-002 addendum for a design gap surfaced during the consulting review (see the review itself
  in git history for detail if picked up — not re-summarized here)
- MT-02/WE-05 triage items (see git history for the original review for detail)
- ADRs still needed for: AI layer (3C), observability (3D)

### Found during the demo-pack phone audit (2026-12-08)

Found by driving the real admin-ui at 390×844 and 360×800 against the real API and a pack-applied
sandbox (harness in the local-only `demo-packs/_tools/phone-audit/`). Evidence is in
`docs/specs/demo-packs.md` (N17–N20). None has an issue yet.

- **Agent/admin board loads one page and never more.** `apps/admin-ui/src/pages/records/workflow-records.tsx`
  fetches `/entities?entityTypeId=…&rootOnly=true` once; the API orders oldest first and returns 50
  by default (100 max). With more than 50 records the board shows the 50 oldest, so the newest work —
  the part people open the board for — is missing, and the count badge reads 50. A comment in the file
  already admits a ticket "past the first page" is a known edge. Highest impact: affects any customer
  past 50 requests per workflow.
- **Raising a request is not quick.** The create form requires title, due date and remark (severity
  defaults to Medium). Defaults (due date from the SLA, remark optional or pre-filled) would change
  the ease-of-raising story for residents and floor staff; the mandatory-ticket-fields spec owns this.
- **Request detail asks an admin-only endpoint for ordinary users.** `GET /admin/labels` returns 403 for
  the `user` role on every request page load (noise, and one more call against the access-check rate limit).
- **Phone polish.** Attachment box says "Click or drag files" on a touch screen; the file picker has no
  type hint, so Android may not offer the camera; text is 9–11px on board, list and detail screens; the
  create form's "Mandate" tab label is jargon to a resident; completing work means choosing a state in a
  dropdown (no one-tap "mark done"); the board is a sideways-scrolling set of columns with no list view.
- **Access check is rate limited at 10 per minute per client**, and every full page load calls it, so
  rapid reloads or a shared office address can lock a user out for a minute.

---

## How to use this doc

1. Before starting anything above, run `gh issue list --state all --search "<keyword>"` to
   double check it hasn't been filed/closed since 2026-08-03.
2. File a GitHub issue before implementing — that's the exact gap that let the UX findings sit
   untouched for a month while the security findings from the same review session got fixed.
   (As of 2026-07-24, every non-ADR finding here now has one — see the table above.)
3. When something here is closed, delete its row (don't mark it done in place) — this doc's
   entire value is being _only_ the pending list, not a history. `docs/tracker/week-log/` is where closures
   get logged.
