# Draft: ADR-012 Amendment 2, the integration contract

> Agent-drafted text for a human to place in `docs/decisions/ADR-012-third-party-api-ticket-access.md`
> and accept (`docs/decisions/README.md`: agents draft, humans place and accept). ADR files are
> protected from agent edits, so the text lives here until then. Delete this file in the PR that
> places it.

status: draft. **Do not place yet.** The reviewer (abmish) recorded a decision on every answer on
2026-12-24 (PR #1484), with conditions; this revision meets them. It is placed as Proposed only after
the reviewer re-reviews the fixes for their second review.
created: 2026-12-24
updated: 2026-12-24
spec: [integration-contract](integration-contract.md) (#1472, PR #1484)

## How to place it (once decided)

1. Append the section below to the end of ADR-012, with each decision as the reviewer decided it.
2. In ADR-012's header, change **Amended by:** to
   `Amendment 1 (2026-12-23, accepted 2026-12-23); Amendment 2 (<date>, Proposed), at the end of this document`.
3. In `docs/decisions/README.md`, set ADR-012's **Amended by** cell to `Amendments 1, 2 (2 Proposed)`
   (it reads `—` today, which already misses Amendment 1), and ADR-010's to
   `ADR-012 Amendment 2 (Proposed)`.
4. Add a one-line note under ADR-010 Decision 3 (after its 2026-12-23 status note):
   `> **Note (<date>).** ADR-012 Amendment 2 (Proposed) lets a service key register one subscription in its own tenant, and makes this decision's build (#1237) a prerequisite of the integration contract's event phase.`
5. Run `pnpm check-adr-references`.

---

## Amendment 2 (<date>): the integration contract

**Status:** Proposed. Drafted from the integration-contract spec (#1472, PR #1484). Nothing here is
built. Every build phase gets `/security-review`.

**Amends:** Decision 9 (idempotency) with a second deduplication rule, the create payload of the
ticket API (Phases B and E), and Amendment 1 **S2 and S5 for a slug transfer**: the creator stamp
stays the creating service, and what a service reaches is decided by the work item's source slug (C1).
It also amends S5 for a service's own event subscription (C7). It depends on ADR-010 Decision 3 (event subscriptions) and ADR-009 (connector
runtime), and does not change either. Evidence on close, trust levels, stale-work check-ins, the SLA
warning point and transition outcomes are separate specs and are not decided here.

### Context

On 2026-12-24 the owner set the boundary: OpenWind runs the process and holds the work item (owner,
due date, state, decision, and a reference back to the source), and a product or customer tool holds
the thing. The two meet at one contract that every product uses, ours or a customer's
(`docs/specs/integration-contract.md`). Amendment 1 gave a product an identity. This amendment fixes
what that product sends and receives. Facts checked against the code on 2026-12-24:

- `POST /api/v1/tickets` requires `assignedTo`, `dueDate`, `remark` and `title`
  (`apps/api/src/routes/third-party/tickets.ts`).
- Deduplication today is only the `Idempotency-Key` cache: 24 hours, keyed on the caller
  (`apps/api/src/lib/idempotency.ts`). Nothing stops two creates for one source record with
  different keys.
- vendor-approval carries `source_system` and `external_ref` as ordinary entity fields
  (`modules/vendor-approval/seed/001_entity_types.sql`), so no database constraint can hold across
  them.
- No event-subscription mechanism exists.

### Decision C1: the source reference is a platform column, and its system is the caller's (Q-1)

A work item may carry a source block: `source_system`, `external_ref`, `source_url`,
`source_version`, `source_revision` and `source_updated_at`. These are platform columns on every work
item, not fields each workflow declares, so that at most one **open**, not deleted, work item per
(tenant, workflow, `source_system`, `external_ref`) can be a database constraint.

`source_system` is never taken from a request. It is stored in one place, a `source_slug` column on
`registered_services` (Amendment 1's table, #1489), unique per tenant. An inbound webhook installation
acts as a registered service and uses its slug. A partner key acting with a person cannot send a
source block (422 `SOURCE_NOT_REGISTERED`). So one caller cannot claim another's records, block them
with a 409 or learn their ids. A slug stays with its service while the service exists, disabled or not.
It moves only by an audited admin **transfer** to a successor service. A disabled (retired) service's
slug stays reserved until it is transferred, or released once none of its work items is open.

A transfer never rewrites `created_by` (S2 keeps the true creator). For a service caller, S5's "what it
created" follows one precedence rule. **If the work item has a `source_system`, the slug decides:** the
service reaches it only when that equals its slug, and `created_by` is ignored. **If it has none,
`created_by` decides, as today:** this covers items a service created through the ticket API before
the contract's source block existed, and a transfer never moves them. This is one check on the row,
used by every third-party route and by the service branch of `hasEntityAccess`. For items with a
`source_system` it agrees with the creator test until a transfer. Rule 1 is also what keeps a
re-enabled old service away from its former items. When the actor is a service, `actor_is_creator` and
`actor_not_creator` resolve the same way, so a successor counts as the creator for separation of
duties. A person's access and guards are unchanged. Work items that closed before the transfer are
read-only to the successor (403 `SOURCE_TRANSFERRED_READ_ONLY` on a transition or source update); open
ones are its own, under C2.

A second create by the same caller for an open pair returns 409 `SOURCE_REF_OPEN` with the existing
id. The pair may be reused once the work item is terminal or deleted. Whether a state is terminal is
workflow configuration in another table, and a partial unique index cannot refer to one, so the work
item gets its own `closed_at`, empty while open, set and cleared by every transition (including bulk,
automation and state-override ones). The index is partial on `closed_at IS NULL AND deleted_at IS
NULL`. This changes the entity-engine data model, so the build follows the migration rules (RLS, an
explicit tenant filter, an analytics annotation, isolation tests).

### Decision C2: a decision keeps what it was made on, and a service never decides (Q-2, Q-13)

**The version check** applies only to work items with a source block, and only to deciding
transitions (outcome `approved` or `rejected`, as the transition-outcomes spec defines them). Other
transitions and ordinary work items are unchanged. A deciding transition made by a person carries
the `source_version` they were shown, on the internal transition route, the bulk state route (per
item) and the admin-ui transition modal. If it no longer equals the work item's, the transition is
refused with 409 `SOURCE_CHANGED` and nothing is recorded; in a bulk call, only that item fails. An
accepted decision records the version, the revision and a **snapshot of the copied fields**, as its
own row linked from the audit entry, so what was approved can always be shown. The snapshot keeps the
fields' sensitivity tags, is redacted as the live copy is, and is reached by user erasure and tenant
purge (ADR-015). An automation, SLA or admin-override transition reads the current version and is
never refused.

**Who may transition:** a service (actor `service:<id>`) may make only transitions its workflow marks
`servicePermitted`, false by default; any other returns 403 `TRANSITION_FORBIDDEN`. A deciding
transition, or a transition into a terminal state with no declared outcome, cannot be marked (422 on
save). Until outcomes exist, that means no terminal transition can be marked. The flag applies to
every transition a service makes, with or without a source block on the work item; the version check
applies only where there is one. It does not apply to a person acting through a partner key.

**Order:** S5's six verbs are unchanged, but a service key cannot hold a usable `transition` before
`servicePermitted` exists. Until that build (the spec's T20) merges, mint and rotate refuse
`entity:ticket:transition` on a service key (422 `SERVICE_VERB_NOT_YET_AVAILABLE`), and the
third-party transitions route refuses a service caller (403). The same change lifts both.

**Residual, accepted by the reviewer (abmish) 2026-12-24** ([PR #1484 comment](https://github.com/TinyPhi/OpenWind/pull/1484#issuecomment-8030024402), point 3): before outcomes exist, an admin could flag a
non-terminal step that is really an approval. It is off by default, per transition and audited. When
transition-outcomes lands, every flagged transition is reviewed, and one given a deciding outcome loses
the flag.

### Decision C3: a team may stand in for a person on create (Q-3)

Through this contract, a create may name a `team` in place of `assignedTo`. A named person who does
not match one org-directory person by a verified email falls back to the team if one is named;
otherwise the work item is created unassigned and listed for an admin. It is never refused, so a
create cannot be used as a fast, scriptable lookup (the existing rule in `post-system-comment.ts`).
The assignment events do tell the calling service whether its email matched; that is accepted,
because the service lives in one tenant, an admin installed it, its rate limits bound the pace, and
every miss is listed for the admin. `docs/specs/mandatory-ticket-fields.md` is amended to match.

### Decision C4: a source update needs `transition`, is ordered by revision, and never fails silently (Q-4, Q-14)

The six verbs of Decision 3 stay six (Amendment 1 S5). Updating a work item's source block requires
`transition`, because it rewrites the copied fields an approver decides on.

A product may send the update without our id, to `POST /api/v1/workflows/{workflowId}/source-updates`
with `external_ref` in the body (it is opaque and may hold any printable characters, so it never
sits in a path). The key is (`workflowId`, the caller's `source_system`, `external_ref`), among the
work items that caller created, and resolves to the open work item, else the most recently closed
one, else the standard 404.

Updates are ordered by `source_revision`, an integer the source raises on every change, not by the
source's clock. A tool without one derives it from a timestamp as epoch milliseconds (an inbound
webhook's mapping says which field); an etag or hash can only be `source_version`. A source with
several writers takes the revision from one serialised counter. A higher revision applies. A lower or equal one does not, the response says why, and
it is counted on the connection's health; the same revision with a different version is 409
`SOURCE_REVISION_CONFLICT`, which the source recovers from by sending a higher revision. An admin can
reset a work item's stored revision, audited, for a source that sent a runaway value. `summary` is
capped at 4000 characters a value and 16 KB in all.

### Decision C5: an assignee's email is the one listed exception to outbound redaction (Q-6)

An outbound event names an assignee by email, never by internal user id, and only to a subscription
or connector that a tenant administrator installed. Registering such a subscription adds an entry to
the tenant's outbound personal-data register (purpose, recipient, data, and that the receiver keeps its
own copy), which is built first because none exists in the product today.
Events held while a connection is disabled sit in the subscription's own delivery store under RLS,
for at most 7 days, each with the assignee's user id stored beside it (never sent); a tenant purge
deletes them, and a user erasure removes the person's email from
them before they are sent. What has been delivered cannot be recalled by erasure, so the erasure
runbook notes that the source system holds a copy.

### Decision C6: the contract has its own version (Q-9)

Every call and every outbound envelope carries `contractVersion`, an integer, on top of the `/v1`
path of ADR-010 Decision 4. Within a version, changes are additive, which is how the separate specs
add their fields. A version stays accepted for 12 months after the next one ships, matching a service
key's lifetime (Amendment 1 S7). An unsupported version returns 422 `CONTRACT_VERSION_UNSUPPORTED`.

### Decision C7: a service receives events through its own event subscription (Q-10)

A service key may register one ADR-010 Decision 3 subscription in its own tenant, filtered to the
work items it created. This extends Amendment 1 S5's "what it created" rule to events and widens
nothing else. ADR-010 Decision 3 (#1237) is built before the contract's event phase, and ADR-010
OQ-5 (no combined cap across the automation `webhook` action, connector outbound and subscriptions)
is answered before that phase starts.

### Decision C8: write-back is status and notes only, through a named connector (Q-11)

For a tool that will never subscribe, OpenWind may write back the work item's state, a note, its link
and the event sequence, and nothing else, through an ADR-009 connector (`callApi()`, its egress
allow-list and per-call SSRF check). A connector action whose declared output has any other key is
refused. Where those fields land in a given tool is that connector's definition (#368). OpenWind
never writes a domain field in a source.

### Consequences

- **Build work, none started:** the source columns and constraint; `source_slug` on
  `registered_services` (#1489), with transfer and release; slug-based service access and actor guards; `servicePermitted` on transitions and the service-key `transition` gate until it lands; the
  outbound personal-data register; the create, update and transition payload changes; the decision snapshot; the error
  codes `SOURCE_REF_OPEN`, `SOURCE_CHANGED`, `SOURCE_REVISION_CONFLICT`,
  `SOURCE_VERSION_REQUIRED`, `SOURCE_NOT_REGISTERED`, `SOURCE_SLUG_TAKEN`, `SOURCE_TRANSFERRED_READ_ONLY`, `SERVICE_VERB_NOT_YET_AVAILABLE` and `CONTRACT_VERSION_UNSUPPORTED` in the error handler; the subscription registration for a service;
  the write-back field check in the connector runtime. The phase plan is the spec's §T.
- **Depends on:** #1473 (Amendment 1's service key), #1237 (ADR-010 Decision 3) for events, the
  transition-outcomes spec for C2, #368 for any named write-back connector.
- **Tests:** the spec names an observable test for every rule, including tenant isolation for every
  new column, row and route.
- **Risks:** a source that sends a wrong version can block a person's decision (C2); the approver
  reloads and decides again, and the refusal is visible. A named assignee's email reaches an external
  system (C5), bounded to endpoints an admin installed. Two copies of the source reference in older
  modules (vendor-approval's entity fields and the new columns) until that module adopts the columns.
