# Draft: ADR-012 Amendment 2, the integration contract

> Agent-drafted text for a human to place in `docs/decisions/ADR-012-third-party-api-ticket-access.md`
> and accept (`docs/decisions/README.md`: agents draft, humans place and accept). ADR files are
> protected from agent edits, so the text lives here until then. Delete this file in the PR that
> places it.

status: draft (for placement as **Proposed**)
created: 2026-12-24
spec: [integration-contract](integration-contract.md) (#1472, PR #1484)

## How to place it

1. Append the section below to the end of ADR-012.
2. In ADR-012's header, change **Amended by:** to
   `Amendment 1 (2026-12-23, accepted 2026-12-23); Amendment 2 (2026-12-24, Proposed), at the end of this document`.
3. In `docs/decisions/README.md`, set ADR-012's **Amended by** cell to `Amendments 1, 2 (2 Proposed)`
   (it reads `—` today, which already misses Amendment 1). Also set ADR-010's to
   `ADR-012 Amendment 2 (Proposed)` and ADR-002's to `Amendment 1; ADR-012 Amendment 2 (Proposed)`.
4. Add a one-line note under ADR-010 Decision 3 (after its 2026-12-23 status note):
   `> **Note (2026-12-24).** ADR-012 Amendment 2 (Proposed) lets a service key register one subscription in its own tenant, and makes this decision's build (#1237) a prerequisite of the integration contract's event phase.`
5. Add a one-line note at the end of ADR-002 Amendment 1:
   `> **Note (2026-12-24).** ADR-012 Amendment 2 (Proposed), Decision C8, adds an SLA warning point to the workflow engine, usable by any workflow.`
6. Run `pnpm check-adr-references`.

---

## Amendment 2 (2026-12-24): the integration contract

**Status:** Proposed. Drafted from the integration-contract spec (#1472), whose proposed answers
PrabhuVijit agreed on 2026-12-24 in PR #1484. Nothing here is built. Every build phase gets
`/security-review`.

**Amends:** Decision 9 (idempotency) with a second deduplication rule, the create payload of the
ticket API (Phases B and E), and Amendment 1 S5 (what a service reaches) for its own event
subscription. It depends on ADR-010 Decision 3 (event subscriptions) and ADR-009 (connector
runtime), and does not change either.

### Context

On 2026-12-24 the owner set the boundary: OpenWind runs the process and holds the work item (owner,
due date, state, evidence, decision, and a reference back to the source), and a product or customer
tool holds the thing. The two meet at one contract that every product uses, ours or a customer's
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
- No event-subscription mechanism exists. The workflow engine emits `workflow.sla_breached` and no
  warning before it.

### Decision C1: the source reference is a platform column on every work item (Q-1)

A work item may carry a source block: `source_system`, `external_ref`, `source_url`,
`source_version` and `source_updated_at`. These are platform columns on every work item, not fields
each workflow declares, so that at most one **open** work item per (tenant, workflow,
`source_system`, `external_ref`) can be a database constraint. A second create for an open pair
returns 409 `SOURCE_REF_OPEN` with the existing id. The pair may be reused once the work item is
terminal. Whether a state is terminal is workflow configuration in another table, and a partial
unique index cannot refer to one, so the work item gets its own `closed_at`, empty while open, set and
cleared by every transition (including bulk, automation and state-override ones). The index is
partial on `closed_at IS NULL`. This changes the entity-engine data model, so the build follows the migration rules (RLS,
an explicit tenant filter, an analytics annotation, isolation tests).

### Decision C2: a decision names the version it was made on, and is refused if it moved (Q-2)

A deciding transition (outcome `approved` or `rejected`) carries the `source_version` the approver
was shown. If that no longer equals the work item's, the transition is refused with 409
`SOURCE_CHANGED` and nothing is recorded. The audit entry of an accepted decision records the
version.

### Decision C3: a team may stand in for a person on create (Q-3)

Through this contract, a create may name a `team` in place of `assignedTo`. A named person who does
not match one org-directory person by email falls back to the team if one is named; otherwise the
work item is created unassigned and listed for an admin. It is never refused, so a create cannot be
used as a fast, scriptable lookup (the existing rule in `post-system-comment.ts`). Only an email the
identity provider marks verified matches. The assignment events do tell the calling service whether
its email matched; that is accepted, because the service lives in one tenant, an admin installed it,
its rate limits bound the pace, and every miss is listed for the admin. `docs/specs/mandatory-ticket-fields.md`
is amended to match.

### Decision C4: a source update needs the `transition` verb and may name the source key (Q-4)

The six verbs of Decision 3 stay six (Amendment 1 S5). Updating a work item's source block requires
`transition`, because it rewrites the copied fields and version an approver decides on; a key that
may only read and comment cannot. A product may address the work item by (`workflowId`,
`source_system`, `external_ref`) in place of its id, among the work items that caller created. That
resolves to the open work item, else the most recently closed one, else the standard 404. A
`source_updated_at` more than 5 minutes ahead of server time is refused, so one bad clock cannot
freeze the copy, and `summary` is capped (4000 characters a value, 16 KB in all).

### Decision C5: an assignee's email leaves the tenant only to an admin-installed endpoint (Q-6)

An outbound event names an assignee by email, never by internal user id, and only to a subscription
or connector that a tenant administrator installed. The tenant's record of processing lists it. What
has been delivered cannot be recalled by erasure, so the erasure runbook notes that the source system
holds a copy.

### Decision C6: OpenWind never fetches link evidence, and erasure leaves a tombstone (Q-7)

Evidence given as a link is kept as the URL and the SHA-256 of the URL string, which proves only that
the string did not change. OpenWind makes no request to it. A transition's evidence rule may require
a file copy with the link, which goes through the existing upload, scan and storage path.

Accepted evidence is immutable to users and services. User erasure and tenant purge (ADR-015) remove
content that holds the erased person's data and keep a tombstone: the hash, who accepted it, when,
the transition and the erasure date. This is the rule for the copies OpenWind holds; C5 covers the
copies already delivered.

### Decision C7: the contract has its own version (Q-9)

Every call and every outbound envelope carries `contractVersion`, an integer, on top of the `/v1`
path of ADR-010 Decision 4. Within a version, changes are additive. A version stays accepted for 12
months after the next one ships, matching a service key's lifetime (Amendment 1 S7). An unsupported
version returns 422 `CONTRACT_VERSION_UNSUPPORTED`.

### Decision C8: an SLA warning point in the workflow engine (Q-8)

A workflow's SLA may set a warning point before its due time. The engine emits a warning event at
that point, alongside the existing breach event. It is an engine feature for every workflow, not
only for work items from a source.

### Decision C9: a service receives events through its own event subscription (Q-10)

A service key may register one ADR-010 Decision 3 subscription in its own tenant, filtered to the
work items it created. This extends Amendment 1 S5's "what it created" rule to events and widens
nothing else. ADR-010 Decision 3 (#1237) is built before the contract's event phase, and ADR-010
OQ-5 (no combined cap across the automation `webhook` action, connector outbound and subscriptions)
is answered before that phase starts.

### Decision C10: write-back is status and notes only, through a named connector (Q-11)

For a tool that will never subscribe, OpenWind may write back the work item's state, outcome, a note,
its link and the event sequence, and nothing else, through an ADR-009 connector (`callApi()`, its
egress allow-list and per-call SSRF check). A connector action whose declared output has any other
key is refused. Where those fields land in a given tool is that connector's definition (#368).
OpenWind never writes a domain field in a source.

### Consequences

- **Build work, none started:** the source columns and constraint; the create, update and transition
  payload changes; `SOURCE_REF_OPEN`, `SOURCE_CHANGED`, `SOURCE_VERSION_CONFLICT`,
  `SOURCE_TIMESTAMP_IN_FUTURE` and `CONTRACT_VERSION_UNSUPPORTED` in the error handler; the SLA warning point; the subscription
  registration for a service; the write-back field check in the connector runtime. The phase plan is
  the spec's §T.
- **Depends on:** #1473 (Amendment 1's service key), #1237 (ADR-010 Decision 3) for events, #368 for
  any named write-back connector.
- **Tests:** the spec names an observable test for every rule (R1 to R16), including tenant isolation
  for every new column, row and route.
- **Risks:** a source that sends a wrong version can block a decision (C2); the approver reloads and
  decides again, and the refusal is visible. A named assignee's email reaches an external system
  (C5), bounded to endpoints an admin installed. Two copies of the source reference in older
  modules (vendor-approval's entity fields and the new columns) until that module adopts the columns.

### Not decided here

The spec's own defaults: the update interval and check-in wait per state (Q-5), and building trust
levels together with evidence on close (Q-12). Both are configuration or sequencing, not
architecture.
