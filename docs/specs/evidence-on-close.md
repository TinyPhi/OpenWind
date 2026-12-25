# Evidence on close

> A transition into a terminal state (a **closing transition**) can require evidence (a file, a link or a reference number), and OpenWind keeps
> what it accepted as part of the decision's audit.

status: approved
created: 2026-12-24
updated: 2026-12-25
issue: split out of #1472 in review (PR #1484) (owner of the spec: PrabhuVijit; reviewer: abmish); sign-off #1593
adr: [ADR-002 Amendment 2](../decisions/ADR-002-workflow-engine.md#amendment-2-2026-12-25-evidence-on-a-closing-transition) (Proposed, placed 2026-12-25)

---

## §G Goal

A work item can be closed only with the proof its workflow asks for, and the proof stays with the
decision. Any workflow can use it, whether or not the work item came from a source system.

## §C Constraints

| constraint | value                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| files      | the existing upload, malware scan and storage path (`@platform/files`; ADR-012 Phase D for the third-party API)                                                                                                                                                                                                                                                                           |
| links      | never fetched by OpenWind (no SSRF surface, no content OpenWind did not choose to accept)                                                                                                                                                                                                                                                                                                 |
| erasure    | ADR-015: user erasure and tenant purge must still be able to remove personal data                                                                                                                                                                                                                                                                                                         |
| closing    | a closing transition is any transition into a state the workflow marks terminal. It sets the work item's `closed_at` (ADR-012 Amendment 2 C1, a platform column on every work item). This spec does not depend on transition-outcomes; it shows a transition's outcome where one is declared. `closed_at` comes from ADR-012 Amendment 2, which is drafted but not placed: T2 waits on it |
| non-goals  | evidence on a transition that does not close; OpenWind fetching or snapshotting a link (Q-1); editing or replacing accepted evidence; a service closing a work item (PR #1567 refuses a service a transition into a final step, so today the acceptor is always a person)                                                                                                                 |

## §I Interfaces

| kind        | carries                                   | OpenWind keeps                                                            |
| ----------- | ----------------------------------------- | ------------------------------------------------------------------------- |
| `file`      | an attachment id                          | the file, scanned, and its SHA-256                                        |
| `link`      | an https URL, and optionally a file copy  | the URL as given (immutable once accepted); any attached copy as a `file` |
| `reference` | a string ≤ 256 (such as a receipt number) | the string                                                                |

Every accepted item records who gave it, who accepted it (the person who made the closing transition:
a service cannot close, PR #1567, and an automation cannot pass an evidence rule, R1), when, and on
which transition. The giver of a `file` is the person who uploaded it; passing an attachment id
someone else uploaded does not make the closer its giver. The giver of a `link` or a `reference` is
the person who made the closing transition, since they are given in that call (Q-12). A link is a pointer that can break or change; only an attached copy captures
the page, and a transition's rule can require one.

Declared on the workflow: per closing transition, which evidence kinds are required (none, any one
kind, or one named kind: `file`, `link` or `reference`), and whether a link needs a file copy.

Evidence is given in the same call as the transition, on the admin-ui route and on the third-party
transition route. The transition's audit entry and `work_item.transitioned` carry each item's id,
kind, hash (for a file) and who and when. They carry a link's URL and a reference's string only in
the outbound event, not in the append-only audit entry, so that erasing an item does not need to edit
the audit log (R3).

## §R Requirements

R1: A closing transition can require evidence.
✓ A closing transition configured to require evidence, called without it, returns 422 and the state is
unchanged.
✓ A closing transition whose rule requires a copy with a link, given a link without one, returns 422.
✓ A closing transition whose rule names one kind, given only another kind, returns 422.
✓ `getAvailableTransitions` reports the evidence rule of each closing transition, so the UI can ask
for it before the call.
✓ A workflow whose closing transitions carry an evidence rule refuses a direct state write
(`POST /entities/bulk/state` and any other column write) as it does for an actor rule today
(`state-write-lock.ts`), so its records move only by a transition or the recorded override (Q-9).
✓ The admin state override (ADR-002 Amendment 1) into a terminal state does not run the evidence rule:
it stays the one audited exception path (admin person, reason required), and the close is
`self-reported` (trust-levels Q-4) (Q-10).
✓ An automation's `transition` action on a closing transition with an evidence rule fails the rule like
any call without evidence; the state is unchanged and the failure shows in the rule's run history
(Q-11).

R2: OpenWind keeps what it accepted.
✓ With a file, the stored SHA-256 equals the hash of the uploaded bytes; a file that fails the
malware scan is not accepted. A file is accepted only where `isServableScanStatus` (`@platform/files`)
accepts it, the same rule downloads and next-steps use; any other `scan_status`, `deleted` included,
returns 422. A file whose scan has not finished returns 422 and the state is unchanged (Q-3). On a deployment
where scanning is off, an `unscanned` file is accepted; `pending` and failed are always refused (Q-8,
matching next-steps O1 and ADR-033 Decision 4 as drafted in PR #1583).
✓ A file given as evidence must belong to the same tenant and the same work item; any other id returns
422 (or 404 if the caller cannot see it).
✓ A link must be `https://`, at most 2048 characters and carry no user info (`user:pass@`); any other
returns 422.
✓ With a link, the stored URL is returned on read and in `work_item.transitioned`; OpenWind makes no
request to it.
✓ A link's URL and a reference's string are listed in the tenant's outbound personal-data register
(integration contract T21) before any phase sends them in `work_item.transitioned`, since either can
be personal data.
✓ The erasure runbook states that evidence fields already delivered in an event cannot be recalled
and the receiver holds a copy (as event-subscriptions R9 states for its payloads).
✓ Each accepted item returns who uploaded or gave it, who accepted it, when, and the transition, and
the same appears in the transition's audit entry.

R3: Evidence is immutable to users and services, and erasure still works.
✓ Accepted evidence cannot be edited or removed by a user or a service through any API, including
the file delete route for an attachment that is accepted evidence.
✓ OpenWind cannot read a file or a screenshot to tell whether it holds a person's data, so a user
erasure applies one narrow rule. It removes the content of an evidence item only where the erased
person uploaded or gave that item, plus any item an admin has flagged as holding that person's data.
Evidence is otherwise the tenant's business record, often under a retention duty, so being the work
item's assignee, the transition's `performedBy` (integration contract D7) or the acceptor (who is
always the person who made the closing transition) does not remove it: those roles stay as names in
the audit trail, which erasure already pseudonymises (Q-7). Each
removed item keeps a tombstone: the file's hash, when it was accepted, the transition, and "erased on
<date>". A data subject's request about their personal data inside evidence someone else uploaded
or gave goes through the admin flag: a tenant admin flags the item as holding that person's
data, and erasing the person then removes it. The order matters: flag the item first, then erase the
person, because once the person is erased nothing links the item to them and a flag set afterwards
has nothing to match. If the person was erased before the item was flagged, the content cannot be
matched to them any more, so a platform operator removes it by hand, item by item, with the same
tombstone and the reason recorded in the platform audit log.
✓ The erasure runbook lists "flag every evidence item holding this person's data" as the step before
erasing them, and the erasure screen asks the admin to confirm it before it runs.
✓ Only a person with the admin role can set or clear the admin flag; an API key, even with the admin
scope, is refused; each change is audited (Q-4).
✓ Erasing the person who uploaded or gave an evidence item removes its content and keeps a tombstone.
✓ Erasing a person an admin flagged on an evidence item removes that item's content, even on a work
item where the person has no other role, and keeps a tombstone.
✓ The flag links the person to the item, so it is their data too: erasing the flagged person removes the
flag with the content, and the tombstone does not name who was flagged.
✓ Erasing the assignee of a work item, or the person who made its closing transition and so accepted
its evidence, leaves evidence they did not upload or give unchanged; their references, the acceptor
included, are pseudonymised. The fixture has a closer who is not the uploader.
✓ Erasing a person with none of these roles on a work item leaves its evidence unchanged.
✓ A tenant purge removes all evidence content in the tenant.
✓ Wherever an erased person is an item's acceptor, its "accepted by" (on the item or on a tombstone)
is pseudonymised as ADR-015 pseudonymises every other actor reference, not kept as their id.
✓ A link that is erased is removed outright; nothing of it is kept, since its URL is the content.
✓ A platform operator's removal of an item whose person was erased before it was flagged removes its content,
keeps the same tombstone, and records the reason in the platform audit log.

## §V Invariants

- V1: Accepted evidence is immutable to users and services; only erasure and purge remove content,
  where erasure includes a platform operator's removal of an item whose person was erased before it
  was flagged (R3), and a tombstone never holds the erased person's identity.
- V2: OpenWind never requests a link given as evidence.
- V3: The append-only audit entry never holds a link's URL or a reference's string, so erasure never edits the audit log.

## Questions

| id   | question                                                                                                                                                           | proposed answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q-1  | Should OpenWind fetch a snapshot of a page given as a link?                                                                                                        | No. The rule can require the person to attach a copy. Deliberately narrower than a snapshot by OpenWind                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Q-2  | Is this ADR-level?                                                                                                                                                 | **Decided (owner, 2026-12-25):** Yes, ADR-level. placed as [ADR-002 Amendment 2](../decisions/ADR-002-workflow-engine.md#amendment-2-2026-12-25-evidence-on-a-closing-transition) (what a closing transition can require, and how its evidence is erased), Proposed 2026-12-25, for a human to accept. It must record the retention trade-off in R3: erasure removes only evidence the person uploaded or gave, plus admin-flagged items, so evidence on work they were merely assigned to, performed or closed (accepted) is kept as the tenant's record. The cost is that such evidence can still show the person (a photo, a signature) until an admin flags it; the gain is that one erasure request cannot wipe the records of every job the person held, other people's data and dispute evidence included |
| Q-3  | A file's malware scan is asynchronous (`@platform/files`). What happens when the file given as evidence has not finished its scan at the moment of the transition? | **Decided (owner, 2026-12-25):** Refuse with 422 until the scan is clean, so nothing still pending or failed is ever accepted. The alternative (accept now, revoke on a failed scan) would reopen a closed work item, which V1 forbids                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Q-4  | Who may set or clear the admin flag that ties an evidence item to a person (R3)?                                                                                   | **Decided (owner, 2026-12-25):** A person with the admin role only, audited; an API key, even with the admin scope, is refused (the same rule as the actor-rule gate in ADR-002 Amendment 1)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Q-5  | Evidence given on a closing transition whose rule requires none: kept or refused?                                                                                  | **Decided (owner, 2026-12-25):** Kept, under the same rules as required evidence; it does not make the close `evidenced` (trust-levels Q-2)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Q-6  | A work item reopened by the state override (ADR-002 Amendment 1) and closed again: is the first close's evidence still the evidence of the work item?              | **Decided (owner, 2026-12-25):** Yes: evidence belongs to the transition it was given on and is never removed by a reopen; the second close's rule applies again on its own                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Q-7  | The acceptor is always the closing transition's actor. Is acceptance a reason for erasure to remove evidence (PR #1616 review M-1)?                                | **Decided (owner, 2026-12-25):** No. Only the uploader or giver and the admin flag are; the acceptor is pseudonymised like any other actor. Otherwise erasing a supervisor would remove the evidence of every job they closed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Q-8  | A deployment with scanning off leaves files `unscanned` for good (PR #1616 review G-2).                                                                            | **Decided (owner, 2026-12-25):** accept `unscanned` only where scanning is off, as next-steps O1 does; `pending` and failed are always refused                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Q-9  | A direct state write (`POST /entities/bulk/state`) skips transition guards (abmish review of PR #1616, 1).                                                         | **Decided (owner, 2026-12-25):** a workflow with an evidence rule refuses direct state writes, as an actor rule does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Q-10 | The admin state override closes without running guards (abmish review, 2).                                                                                         | **Decided (owner, 2026-12-25):** it skips the evidence rule; it is the one audited exception path, and the close is `self-reported`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Q-11 | An automation's `transition` action meets an evidence rule (abmish review, 3).                                                                                     | **Decided (owner, 2026-12-25):** refused like any call without evidence, and logged in the rule's run history; only a person closes through an evidence rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Q-12 | What does "gave" mean (abmish review, 4)?                                                                                                                          | **Decided (owner, 2026-12-25):** a file's giver is its uploader, not whoever passes its id; a link's or reference's giver is the closer. So erasing a closer removes the links and references they typed at close, which is intended, and keeps files others uploaded                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

## §T Tasks

| id  | task                                                                                                                                                                                                  | phase | status | depends            |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------ | ------------------ |
| T1  | Owner sign-off (done 2026-12-25; Q-2 to Q-12 decided); `/spec-review` (done 2026-12-25); a human places ADR-002 Amendment 2 (open)                                                                    | 0     | todo   | —                  |
| T2  | Evidence rule on transitions; kinds; refusal without evidence; the direct-write lock, override and automation cases (R1)                                                                              | 1     | todo   | T1, C1 `closed_at` |
| T3  | Storage, hashes, who and when, audit entry; the scan check through `isServableScanStatus`, with a `deleted` fixture (R2)                                                                              | 1     | todo   | T2                 |
| T4  | Immutability; erasure by the R3 rule (giver as §I defines it, and admin flag; not assignee, `performedBy` or acceptor) and purge, with tombstones; the admin flag; isolation tests for each case (R3) | 1     | todo   | T3                 |

## §B Bugs / Backprop Log

| id  | what failed | root cause | promoted to §V? |
| --- | ----------- | ---------- | --------------- |
