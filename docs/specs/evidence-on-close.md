# Evidence on close

> A transition into a terminal state (a **closing transition**) can require evidence (a file, a link or a reference number), and OpenWind keeps
> what it accepted as part of the decision's audit.

status: draft
created: 2026-12-24
updated: 2026-12-24
issue: split out of #1472 in review (PR #1484) (owner of the spec: PrabhuVijit; reviewer: abmish)

---

## §G Goal

A work item can be closed only with the proof its workflow asks for, and the proof stays with the
decision. Any workflow can use it, whether or not the work item came from a source system.

## §C Constraints

| constraint | value                                                                                                                                                                                                                                                                                        |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| files      | the existing upload, malware scan and storage path (`@platform/files`; ADR-012 Phase D for the third-party API)                                                                                                                                                                              |
| links      | never fetched by OpenWind (no SSRF surface, no content OpenWind did not choose to accept)                                                                                                                                                                                                    |
| erasure    | ADR-015: user erasure and tenant purge must still be able to remove personal data                                                                                                                                                                                                            |
| closing    | a closing transition is any transition into a state the workflow marks terminal. It sets the work item's `closed_at` (ADR-012 Amendment 2 C1, a platform column on every work item). This spec does not depend on transition-outcomes; it shows a transition's outcome where one is declared |

## §I Interfaces

| kind        | carries                                   | OpenWind keeps                                                            |
| ----------- | ----------------------------------------- | ------------------------------------------------------------------------- |
| `file`      | an attachment id                          | the file, scanned, and its SHA-256                                        |
| `link`      | an https URL, and optionally a file copy  | the URL as given (immutable once accepted); any attached copy as a `file` |
| `reference` | a string ≤ 256 (such as a receipt number) | the string                                                                |

Every accepted item records who uploaded or gave it, who accepted it (the person or service that made
the transition), when, and on which transition. A link is a pointer that can break or change; only an attached copy captures
the page, and a transition's rule can require one.

Declared on the workflow: per closing transition, which evidence kinds are required (none, any, or a named
kind), and whether a link needs a file copy.

## §R Requirements

R1: A transition can require evidence.
✓ A closing transition configured to require evidence, called without it, returns 422 and the state is
unchanged.
✓ A closing transition whose rule requires a copy with a link, given a link without one, returns 422.

R2: OpenWind keeps what it accepted.
✓ With a file, the stored SHA-256 equals the hash of the uploaded bytes; a file that fails the
malware scan is not accepted.
✓ With a link, the stored URL is returned on read and in `work_item.transitioned`; OpenWind makes no
request to it.
✓ Each accepted item returns who uploaded or gave it, who accepted it, when, and the transition, and
the same appears in the transition's audit entry.

R3: Evidence is immutable to users and services, and erasure still works.
✓ Accepted evidence cannot be edited or removed by a user or a service through any API.
✓ OpenWind cannot read a file or a screenshot to tell whether it holds a person's data, so a user
erasure applies one narrow rule. It removes the content of an evidence item only where the erased
person uploaded or gave that item, or accepted it, plus any item an admin has flagged as holding that
person's data. Evidence is otherwise the tenant's business record, often under a retention duty, so
being the work item's assignee or the transition's `performedBy` (integration contract D7) does not
remove it: those roles stay as names in the audit trail, which erasure already pseudonymises. Each
removed item keeps a tombstone: the file's hash, when it was accepted, the transition, and "erased on
<date>". A data subject's request about their personal data inside evidence someone else uploaded,
gave or accepted goes through the admin flag: a tenant admin flags the item as holding that person's
data, and erasing the person then removes it. The order matters: flag the item first, then erase the
person, because once the person is erased nothing links the item to them and a flag set afterwards
has nothing to match. If the person was erased before the item was flagged, the content cannot be
matched to them any more, so a platform operator removes it by hand, item by item, with the same
tombstone and the reason recorded in the platform audit log.
✓ Erasing the person who uploaded or gave an evidence item removes its content and keeps a tombstone.
✓ Erasing the person who accepted an evidence item removes its content and keeps a tombstone.
✓ Erasing a person an admin flagged on an evidence item removes that item's content, even on a work
item where the person has no other role, and keeps a tombstone.
✓ The flag links the person to the item, so it is their data too: erasing the flagged person removes the
flag with the content, and the tombstone does not name who was flagged.
✓ Erasing the assignee of a work item, or the `performedBy` of its closing transition, leaves evidence
they neither uploaded nor accepted unchanged; their references in the audit trail are pseudonymised.
✓ Erasing a person with none of these roles on a work item leaves its evidence unchanged.
✓ A tenant purge removes all evidence content in the tenant.
✓ If the erased person is the one who accepted the evidence, the tombstone's "accepted by" is
pseudonymised as ADR-015 pseudonymises every other actor reference, not kept as their id.
✓ A link that is erased is removed outright; nothing of it is kept, since its URL is the content.
✓ A platform operator's removal of an item whose person was erased before it was flagged removes its content,
keeps the same tombstone, and records the reason in the platform audit log.

## §V Invariants

- V1: Accepted evidence is immutable to users and services; only erasure and purge remove content,
  where erasure includes a platform operator's removal of an item whose person was erased before it
  was flagged (R3), and a tombstone never holds the erased person's identity.
- V2: OpenWind never requests a link given as evidence.

## Questions

| id  | question                                                    | proposed answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q-1 | Should OpenWind fetch a snapshot of a page given as a link? | No. The rule can require the person to attach a copy. Deliberately narrower than a snapshot by OpenWind                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Q-2 | Is this ADR-level?                                          | Likely an amendment to ADR-002 (what a transition can require); a human decides and writes it. It must record the retention trade-off in R3: erasure removes only evidence the person uploaded, gave or accepted, plus admin-flagged items, so evidence on work they were merely assigned to or performed is kept as the tenant's record. The cost is that such evidence can still show the person (a photo, a signature) until an admin flags it; the gain is that one erasure request cannot wipe the records of every job the person held, other people's data and dispute evidence included |

## §T Tasks

| id  | task                                                                                                                                                                                | phase | status | depends            |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------ | ------------------ |
| T1  | Owner sign-off; `/spec-review`; any ADR text written by a human                                                                                                                     | 0     | todo   | —                  |
| T2  | Evidence rule on transitions; kinds; refusal without evidence (R1)                                                                                                                  | 1     | todo   | T1, C1 `closed_at` |
| T3  | Storage, hashes, who and when, audit entry (R2)                                                                                                                                     | 1     | todo   | T2                 |
| T4  | Immutability; erasure by the R3 rule (uploader, acceptor, admin flag; not assignee or `performedBy`) and purge, with tombstones; the admin flag; isolation tests for each case (R3) | 1     | todo   | T3                 |

## §B Bugs / Backprop Log

| id  | what failed | root cause | promoted to §V? |
| --- | ----------- | ---------- | --------------- |
