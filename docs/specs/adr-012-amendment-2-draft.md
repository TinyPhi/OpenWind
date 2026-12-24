# Draft: ADR-012 Amendment 2, the integration contract

> Agent-drafted text for a human to place in `docs/decisions/ADR-012-third-party-api-ticket-access.md`
> and accept (`docs/decisions/README.md`: agents draft, humans place and accept). ADR files are
> protected from agent edits, so the text lives here until then. Delete this file in the PR that
> places it.

status: draft. **Do not place yet:** the reviewer (abmish) records a decision on each answer it
rests on, as dated comments on PR #1484 (Q-1, Q-3 and Q-10 at least). Each decision below names its
question.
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
ticket API (Phases B and E), and Amendment 1 S5 (what a service reaches) for its own event
subscription. It depends on ADR-010 Decision 3 (event subscriptions) and ADR-009 (connector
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
item, not fields each workflow declares, so that at most one **open** work item per (tenant,
workflow, `source_system`, `external_ref`) can be a database constraint.

`source_system` is never taken from a request. It is the creating caller's own source slug, set when
the service is registered, the inbound webhook installed or the partner key minted, and unique in the
tenant. So one caller cannot claim another's records, block them with a 409 or learn their ids.

A second create by the same caller for an open pair returns 409 `SOURCE_REF_OPEN` with the existing
id. The pair may be reused once the work item is terminal. Whether a state is terminal is workflow
configuration in another table, and a partial unique index cannot refer to one, so the work item gets
its own `closed_at`, empty while open, set and cleared by every transition (including bulk,
automation and state-override ones). The index is partial on `closed_at IS NULL`. This changes the
entity-engine data model, so the build follows the migration rules (RLS, an explicit tenant filter,
an analytics annotation, isolation tests).

### Decision C2: a decision keeps what it was made on, and the source never decides (Q-2, Q-13)

Applies only to work items with a source block, and only to deciding transitions (outcome `approved`
or `rejected`, as the transition-outcomes spec defines them). Other transitions are unchanged.

A deciding transition made by a person carries the `source_version` they were shown. If it no longer
equals the work item's, the transition is refused with 409 `SOURCE_CHANGED` and nothing is recorded.
An accepted decision's audit entry records the version, the revision and a **snapshot of the copied
fields** at that moment, so what was approved can always be shown after later updates. An automation
or SLA transition reads the current version and is never refused.

A service may not make a deciding transition on any work item (403 `TRANSITION_FORBIDDEN`): the side
that asked is not the side that decides.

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
source's clock. A higher revision applies. A lower or equal one does not, the response says why, and
it is counted on the connection's health; the same revision with a different version is 409
`SOURCE_REVISION_CONFLICT`, which the source recovers from by sending a higher revision. An admin can
reset a work item's stored revision, audited, for a source that sent a runaway value. `summary` is
capped at 4000 characters a value and 16 KB in all.

### Decision C5: an assignee's email is the one listed exception to outbound redaction (Q-6)

An outbound event names an assignee by email, never by internal user id, and only to a subscription
or connector that a tenant administrator installed. Registering such a subscription adds an entry to
the tenant's record of processing: purpose, recipient, data and that the receiver keeps its own copy.
Events held while a connection is disabled sit in the subscription's own delivery store under RLS,
for at most 7 days; a tenant purge deletes them, and a user erasure removes the person's email from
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

- **Build work, none started:** the source columns and constraint; the caller's source slug on
  registration; the create, update and transition payload changes; the decision snapshot; the error
  codes `SOURCE_REF_OPEN`, `SOURCE_CHANGED`, `SOURCE_REVISION_CONFLICT` and
  `CONTRACT_VERSION_UNSUPPORTED` in the error handler; the subscription registration for a service;
  the write-back field check in the connector runtime. The phase plan is the spec's §T.
- **Depends on:** #1473 (Amendment 1's service key), #1237 (ADR-010 Decision 3) for events, the
  transition-outcomes spec for C2, #368 for any named write-back connector.
- **Tests:** the spec names an observable test for every rule, including tenant isolation for every
  new column, row and route.
- **Risks:** a source that sends a wrong version can block a person's decision (C2); the approver
  reloads and decides again, and the refusal is visible. A named assignee's email reaches an external
  system (C5), bounded to endpoints an admin installed. Two copies of the source reference in older
  modules (vendor-approval's entity fields and the new columns) until that module adopts the columns.
