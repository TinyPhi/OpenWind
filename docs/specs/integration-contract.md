# Integration contract between a product and OpenWind

> One small, fixed, versioned contract that every product (ours or a customer's) uses to hand a work
> item to OpenWind and learn its outcome. OpenWind runs the process; the product keeps the thing.

status: review
created: 2026-12-24
updated: 2026-12-24
issue: #1472 (owner of the spec: PrabhuVijit; reviewer: abmish)

---

## §G Goal

On 2026-12-24 the owner set the boundary:

| side         | holds                                                                                                                                                   | never holds                                                |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| **OpenWind** | the **work item**: owner, due date, state, approvals, overdue and escalation, evidence accepted, decision and its audit, a reference back to the source | the domain record, a domain calculation, a capture channel |
| **product**  | the **thing** (an asset, an invoice, a lead, a form response) and its own evidence                                                                      | the work item's state or decision                          |

Done means:

- A product can create a work item, keep its copied summary up to date, and learn every assignment,
  transition, outcome and SLA event, using only what this spec defines.
- A tool that will never call our API can still feed work items, through an inbound webhook.
- An admin can see when a connection is broken, before a dashboard is quietly wrong.
- Every rule below names what a test would observe.
- Nothing in it exists for one product only. Its first likely consumer, AssetFlow, is not
  confirmed (abmish and PrabhuVijit), and the contract does not depend on it.

The contract is the top rung of a ladder. A work item a person creates and closes with evidence needs
no integration at all, and this spec changes nothing for that case.

ADR-020 test: this is the one contract every product uses. It replaces a bespoke seam per product.

## §C Constraints

| constraint          | value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| authentication      | a product calling the API acts as a **service key** (ADR-012 Amendment 1, build #1473): one registered service in one tenant, actor `service:<id>`, the six ticket verbs, access to what it created, no person token. A partner key acting with a person (ADR-012 Decision 1) may use the same contract unchanged                                                                                                                                                                                    |
| idempotency         | `Idempotency-Key` is **mandatory** on a service's create and transition calls (ADR-012 S8). It stays optional for a partner key                                                                                                                                                                                                                                                                                                                                                                      |
| outbound delivery   | an ADR-010 Decision 3 **event subscription** (`event_subscriptions`, build #1237, not started): a URL and an event filter registered in the caller's own tenant, delivered on the ADR-009 infrastructure (its own queue and retry tail, HMAC over `deliveryId.timestamp.body` in `X-OpenWind-Signature`, a stable `X-OpenWind-Delivery-Id`, a per-attempt SSRF check, a per-attempt record, the per-installation kill switch). Not the automation `webhook` action, and not a connector installation |
| write-back          | through an ADR-009 connector installation (`ConnectorContext.callApi()`: credentials never seen by connector code, the per-connector egress allow-list, a per-call SSRF check, the attempt record, the kill switch). No named connector exists yet (#368)                                                                                                                                                                                                                                            |
| inbound webhook     | through the ADR-009 gateway `POST /webhooks/{connectorId}/{tenantId}`: the same signature, ±5 min tolerance, replay dedupe that fails closed, and the same 401 for every failure                                                                                                                                                                                                                                                                                                                     |
| outbound payload    | an explicit field allowlist. `pii` and `financial` fields are redacted (ADR-009 Decision 10). No per-connector grant exists yet, so nothing sensitive leaves unredacted under this contract                                                                                                                                                                                                                                                                                                          |
| module layer        | the outcome a transition reports, and the copied fields, are configuration (seed SQL or admin UI). No TypeScript in `modules/` (ADR-004)                                                                                                                                                                                                                                                                                                                                                             |
| API versioning      | ADR-010 Decision 4: the URL path carries the API version (`/api/v1`). `contractVersion` (D6) versions the work-item contract on top of it, so a field can be added without a new path                                                                                                                                                                                                                                                                                                                |
| existing ticket API | `POST /api/v1/tickets` requires `title`, `assignedTo`, `dueDate` and `remark` (`apps/api/src/routes/third-party/tickets.ts`, `docs/specs/mandatory-ticket-fields.md`). The contract adds to that call and does not loosen it, except as Q-3 decides                                                                                                                                                                                                                                                  |
| out of scope        | inbound email (it needs `/security-review` before it is specified; see Phase 5); sheet or CSV import (after that); any domain field, calculation or capture channel in OpenWind; anything only one product needs; cross-tenant or platform-level callers (ADR-010 Tier 2 stays deferred); parallel approval (#65)                                                                                                                                                                                    |

## §D Decisions in this spec (agreed 2026-12-24; the ADR-level ones are drafted as ADR-012 Amendment 2)

**D1. One fact, one owner.** The product owns the thing's state and fields. OpenWind owns the work
item's state, assignee, due date, evidence and decision. Neither side writes the other's facts. OpenWind
may put **status and notes** back where people already work, in one of two ways, and never writes a
domain field in either:

- a product that subscribes receives the events (§I) and updates its own record;
- a tool that will never subscribe (a CRM, an accounting package) gets a **write-back** through a
  connector: the work item's state, outcome, a note and a link to the work item, posted where that
  tool keeps status and notes (a deal's timeline, a record's comment). Which place that is, is the
  named connector's own definition (#368), not this contract (R4, Q-11).

**D2. Copied fields are a declared list, and the source wins.** A work item may carry a few summary
fields copied from the source so a reviewer can decide without leaving OpenWind. Which fields is
configuration on the workflow (the list in §I); once the module manifest exists, a process pack declares
the list there. The product may update them at any time; OpenWind
users cannot edit them. A copied field that changes after a decision is flagged on the work item (R7).

**D3. The source reference is the identity across systems.** (`source_system`, `external_ref`) names
one source record in a tenant. At most one **open** work item per workflow carries it (R2).

**D4. A decision names the version it was made on.** Every create or update carries the source
record's version (`sourceVersion`: an opaque string, such as a revision number or a content hash). The
approval records the version shown to the approver (R6).

**D5. Events are ordered per work item.** Each outbound event carries a per-work-item `sequence` that
only ever increases, plus `occurredAt`. A receiver keeps the highest sequence it has applied and
ignores lower ones (R9). Inbound updates are ordered by `sourceVersion` and `sourceUpdatedAt` (R5).

**D6. The contract has a version, separate from the API path.** `contractVersion` is an integer
carried on every inbound call and every outbound envelope. Within a version, changes are additive:
new optional fields, new event types a receiver may ignore. Removing or changing the meaning of a
field needs a new version (R11).

**D7. People are named by email and resolved through the org directory.** A person named by an
external system is matched on the org directory's `email`. This covers an assignee and also the person an external
tool says **performed** something (`performedBy`). If nobody matches, the work item is still created,
and the miss is shown to an admin. It is never dropped (R12). A reported performer is recorded as
reported by the source; the audit's actor stays the service.

**D8. A broken connection is visible.** Every connection (a service key with its event subscription,
an inbound webhook installation, or a write-back connector installation) has a health status an admin can see. A work item from an unhealthy connection says so
wherever it is shown (R14).

**D9. Every closed work item says how sure we are it is done.** A closing transition records a trust
level, shown on the work item, in every list and count, and in the event (R16):

| level         | when                                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------------------- |
| self-reported | a person closed it with no evidence                                                                           |
| evidenced     | it closed with the evidence its rule requires (R8)                                                            |
| verified      | the source system confirmed it: the service made the closing transition, or a source update sent `sourceDone` |

Whether OpenWind builds trust levels now is the owner's call (Q-12).

## §I Interfaces

Shapes are illustrative: field names are fixed by this spec; transport details follow ADR-012 and
ADR-009. Everything below is `contractVersion: 1`.

### Work item source block (new on create; returned on read)

| field             | type             | required | rule                                                                                                                                                          |
| ----------------- | ---------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contractVersion` | integer          | yes      | a version OpenWind supports, or 422 `CONTRACT_VERSION_UNSUPPORTED`                                                                                            |
| `sourceSystem`    | string ≤ 64      | yes      | lower-case slug, `[a-z0-9-]`; names the product, such as `assetflow` or `hubspot`                                                                             |
| `externalRef`     | string ≤ 256     | yes      | the record's id in the product; opaque to OpenWind                                                                                                            |
| `sourceUrl`       | https URL ≤ 2048 | no       | the deep link back to the record; shown as a link with its host beside it, and never fetched by OpenWind                                                      |
| `sourceVersion`   | string ≤ 128     | yes      | opaque; equality is all OpenWind compares                                                                                                                     |
| `sourceUpdatedAt` | ISO 8601         | yes      | when the product last changed the record; orders updates (R5); at most 5 minutes ahead of server time                                                         |
| `summary`         | object           | no       | copied fields; only keys on the workflow's declared list are accepted, others are 422 (R3); each value ≤ 4000 characters serialised, the whole object ≤ 16 KB |

The create call is today's `POST /api/v1/tickets` (`workflowId`, `title`, `assignedTo`, `dueDate`,
`remark`, `fields`, `attachmentIds`) plus a `source` object with the fields above.

### Source update (new)

`PUT /api/v1/tickets/{id}/source` with `contractVersion`, `sourceVersion`, `sourceUpdatedAt`,
`summary`, and optionally `performedBy: { email }` (who did the change in the source) and
`sourceDone: true` (the source considers the work on its record done; it feeds the trust level, R16,
and never moves the work item's state). `sourceSystem` and `externalRef` never change. Requires the
`transition` verb (Q-4): a source update rewrites what an approver decides on, so only a key trusted to
move work may send one.

It is also reachable as `PUT /api/v1/workflows/{workflowId}/sources/{sourceSystem}/{externalRef}`, so
a product need not store our id. The key is (`workflowId`, `sourceSystem`, `externalRef`), among the
work items the caller created, and resolves to:

1. the one **open** work item for that key, if there is one;
2. otherwise the most recently closed one (so `sourceDone` can still raise its trust level, R16);
3. otherwise nothing: 404, identical to a missing work item.

### Outbound event envelope

The ADR-009 envelope as an event subscription sends it (`version`, `deliveryId`, `eventType`,
`tenantId`, `timestamp`, `data`; the subscription's id where the connector envelope has
`connectorId`), where `data` is:

```json
{
  "contractVersion": 1,
  "sequence": 7,
  "occurredAt": "2026-12-24T10:15:00Z",
  "workItem": {
    "id": "uuid",
    "workflowId": "uuid",
    "state": "string",
    "dueDate": "ISO 8601"
  },
  "source": {
    "sourceSystem": "string",
    "externalRef": "string",
    "sourceVersion": "string"
  },
  "event": {}
}
```

`timestamp` is the send time of the attempt (ADR-009); `occurredAt` is when the event happened. Only
`sequence` orders events.

| `eventType`                               | `event` carries                                                                                                                               |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `work_item.created`                       | the initial state; whether the assignee was matched (R12)                                                                                     |
| `work_item.assigned`                      | assignee as `{ email, matched }`, or `team`; never a raw internal user id unless Q-6 decides otherwise                                        |
| `work_item.transitioned`                  | `fromState`, `toState`, `outcome` (below), `decidedOnVersion`, comment text if the transition requires one, evidence, `trustLevel` on a close |
| `work_item.sla_warning`                   | the SLA's due time and how much is left                                                                                                       |
| `work_item.sla_breached`                  | the SLA's due time                                                                                                                            |
| `work_item.source_changed_after_decision` | the decided version and the new one (R7)                                                                                                      |
| `work_item.stale`                         | when it was last updated (R10)                                                                                                                |

`outcome` is one of `approved`, `returned`, `rejected`, `cancelled`, `completed`, or absent. Which
transitions report which outcome is workflow configuration. A transition with no outcome sends none.

### Write-back (status and notes into a tool that will not subscribe)

| field      | carries                                                    |
| ---------- | ---------------------------------------------------------- |
| `state`    | the work item's state label                                |
| `outcome`  | as in the events table, or absent                          |
| `note`     | text ≤ 4000: the comment on a transition, or a status line |
| `link`     | the work item's URL in OpenWind                            |
| `sequence` | as in events, so the tool's copy can be kept in order      |

Nothing else. Where these land in the tool is the named connector's definition.

### Evidence (on a closing transition)

| kind        | carries                                   | OpenWind keeps                                                                                                      |
| ----------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `file`      | an attachment id (ADR-012 Phase D upload) | the file, scanned, plus its SHA-256                                                                                 |
| `link`      | an https URL, and optionally a file copy  | the URL and the SHA-256 of the URL string; any attached copy (a PDF or screenshot) as a `file`; never fetched (Q-7) |
| `reference` | a string ≤ 256 (such as a receipt number) | the string                                                                                                          |

Every accepted item also records **who accepted it** (the person or service that made the transition),
**when**, and on which transition. A link alone is a pointer that can break or change; a transition
can require a copy with it (the evidence rule below). The hash of a link is of the **URL string**: it
proves the string did not change, not what the page said. Only an attached copy captures the page.

### Declared on the workflow (configuration)

| item              | meaning                                                                                                                                       |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| copied-field list | which `summary` keys a work item accepts, each mapped to an entity field                                                                      |
| outcome map       | transition → outcome                                                                                                                          |
| evidence rule     | transition → which evidence kinds are required (none, any, or a named kind), and whether a link needs a file copy                             |
| update interval   | per state: how long without an update before a work item is stale, and how long to wait for an answer to the check-in before escalating (Q-5) |
| SLA warning point | how long before the SLA due time the warning is sent (Q-8)                                                                                    |

## §R Requirements

R1: A product creates a work item with a source block.
✓ A create with a valid source block returns 201, and a read of the work item returns the same
`sourceSystem`, `externalRef`, `sourceUrl`, `sourceVersion` and `summary`.
✓ A create without `source`, or missing a required source field, returns 422 naming the field.
✓ A service-key create without `Idempotency-Key` returns 400; the same call with a partner key and a
person token still succeeds (ADR-012 S8).

R2: A source record maps to at most one open work item per workflow.
✓ Two creates with different `Idempotency-Key`s but the same (`sourceSystem`, `externalRef`) in one
workflow while the first is open: the second returns 409 `SOURCE_REF_OPEN` with the existing work
item's id, and one work item exists.
✓ The same pair is accepted again once the first work item is in a terminal state; a read by the
pair returns both, newest first.
✓ The same pair in another tenant, or another workflow, creates its own work item (no 409, no hint
the other exists).
✓ A same-key retry of a create returns the cached first response (existing idempotency behaviour);
a same-key call with a different body returns 409 (existing).

R3: Copied fields are a declared list, read-only in OpenWind.
✓ A `summary` key not on the workflow's list returns 422 naming the key.
✓ A copied field written by a user (UI or internal API) or by an automation action is refused (422,
or the action fails and is logged), and the field is unchanged.
✓ A copied field tagged `pii` or `financial` is redacted in every third-party read and every
outbound event, as any such field is today.

R4: OpenWind sends status and notes back, never a domain field.
✓ No outbound event carries an instruction or a value for a domain field; the envelope schema has no
place for one, checked by a schema test against the §I table.
✓ A write-back carries only the §I write-back fields. A connector action whose declared output has
any other key is refused when the connector is registered, and a payload with one is not sent.
✓ A write-back goes only to the connector's allowed hosts; a call to any other host fails and is
recorded on the connection's health (R14).
✓ A failed or exhausted write-back never blocks or undoes the transition that caused it; it shows on
the connection's health and on the work item.

R5: A source update keeps the copy current and ignores old updates.
✓ An update with a newer `sourceUpdatedAt` replaces `sourceVersion` and `summary` and is in the
work item's timeline, attributed to the service.
✓ An update with an older `sourceUpdatedAt` than the stored one, or the same `sourceUpdatedAt` and
`sourceVersion`, returns 200 with `applied: false` and changes nothing.
✓ An update with the same `sourceUpdatedAt` but a different `sourceVersion` returns 409
`SOURCE_VERSION_CONFLICT` and changes nothing.
✓ An update for a work item the caller did not create returns 404, identical to a missing one.
✓ Addressed by its key, an update reaches the open work item of that workflow, not one of the same
pair in another workflow and not an older closed one.
✓ Addressed by its key with no open work item, it reaches the most recently closed one; with none at
all, it returns 404.
✓ A `sourceUpdatedAt` more than 5 minutes ahead of server time returns 422
`SOURCE_TIMESTAMP_IN_FUTURE` and changes nothing, so one bad clock cannot freeze the copy.
✓ A `summary` value over 4000 characters, or a `summary` over 16 KB, returns 422 naming the field.
✓ A source update sent with a key that has `comment` but not `transition` returns 403 as any scope
denial does.

R6: An approval names the version it was made on.
✓ A transition whose outcome is `approved` (or `rejected`) records the work item's `sourceVersion` at
that moment in the transition's audit entry, and the outbound `work_item.transitioned` carries it as
`decidedOnVersion`.
✓ A deciding transition carries the `sourceVersion` the approver was shown. If it no longer equals
the work item's, the transition is refused with 409 `SOURCE_CHANGED` and nothing is recorded (Q-2).
✓ A deciding transition without that version returns 422 when a person or a service makes it.
✓ A deciding transition made by an automation or the SLA path reads the work item's current
`sourceVersion` when it runs, records it, and is never refused for `SOURCE_CHANGED`.

R7: A copied field that changes after a decision is flagged.
✓ A source update after an `approved` or `rejected` transition sets a visible "source changed after
decision" flag on the work item, showing the decided and new versions.
✓ It sends `work_item.source_changed_after_decision` once per new version.
✓ It does not change the work item's state or the recorded decision.

R8: A closing transition can require evidence, and OpenWind keeps what it accepted.
✓ A transition configured to require evidence, called without it, returns 422 and the state is
unchanged.
✓ With a file, the stored SHA-256 equals the hash of the uploaded bytes; a file that fails the
malware scan is not accepted as evidence.
✓ With a link, the stored URL and hash are returned on read and in the outbound event; OpenWind makes
no request to the URL.
✓ A transition whose rule requires a copy with a link, given a link without one, returns 422.
✓ Each accepted item returns who accepted it, when, and the transition, and the same appears in the
transition's audit entry.
✓ Evidence accepted on a transition cannot be edited or removed by a user or a service through any
API (it is part of the decision's audit).
✓ A user erasure or tenant purge (ADR-015) removes evidence content that holds the erased person's
data, and keeps a tombstone: the hash, who accepted it, when, the transition, and "erased on
<date>". The decision's audit still shows that evidence was accepted.

R9: Outbound events carry a per-work-item sequence.
✓ For one work item, the `sequence` of successive events strictly increases, including across
retries (a retry resends the same `deliveryId` and the same `sequence`).
✓ Two events for different work items have independent sequences.
✓ A test receiver that applies only `sequence > lastApplied`, fed the events in shuffled order, ends
in the same state as one fed them in order.

R10: Work not updated within its state's interval is checked in on, then escalated, and always shown
as stale.
✓ A work item with no transition, comment or source update for longer than its current state's update
interval shows as stale in every list, on the work item and in every count, never as on track, and
`work_item.stale` is sent once.
✓ At that moment its owner is asked "still on track?" with one-tap answers (on track, blocked, need
more time). On track clears the flag and restarts the interval; blocked or more time records the
answer in the timeline and keeps the flag.
✓ With no answer within the state's check-in wait, the owner's manager from the org directory is
notified; with no manager on record, the workflow's owner is.
✓ Any transition, comment or source update clears the flag.
✓ The interval, the check-in and the escalation are workflow configuration usable by any workflow,
not only by work items from a source (they run on the existing scheduler).

R11: The contract is versioned.
✓ A call with an unsupported `contractVersion` returns 422 `CONTRACT_VERSION_UNSUPPORTED` naming the
supported versions.
✓ A version-1 receiver ignores an unknown field or an unknown event type without failing (shown by a
contract test that adds both).
✓ The supported versions, and the date a version stops being accepted, are listed in
`docs/third-party-api-design.md`.

R12: People named by email go through the org directory; misses are shown, never dropped.
✓ An assignee email that matches one active org directory person, on an email the identity provider
marks verified, assigns the work item to them. An unverified email counts as unmatched. (The org
directory does not hold the verified flag today; the build adds it from the identity provider.)
✓ An email with no match, or more than one, still creates the work item, unassigned (or on the
named team, Q-3), and adds a row to an "unmatched people" list an admin of that tenant can see:
email, source, work item, first seen.
✓ Resolving the row (mapping the email to a person) assigns the waiting work items and clears it.
✓ A source update or inbound payload with `performedBy` shows "reported by <service>, performed by
<person>" in the timeline when the email matches, and the email with "unmatched" when it does not,
plus an unmatched-people row. The audit entry's actor is the service in both cases.
✓ A `performedBy` person never gains access to the work item, and never counts as the actor for a
segregation-of-duties condition.
✓ A miss never produces a synchronous error, so a create cannot be used as a fast, scriptable lookup
(the existing rule in `post-system-comment.ts`).
✓ The assignment events do tell the calling service whether an email it sent matched. This is
accepted, not blocked: the service key lives in one tenant, an admin installed it, its rate limits
bound how fast it can try emails, and every miss is listed for the admin.

R13: A tool that cannot call our API can send work items by inbound webhook.
✓ An admin installs a generic inbound connection for a source system: a signing secret, a field
mapping (payload path → source-block or copied field), and the service it acts as.
✓ A signed payload creates or updates a work item exactly as R1–R5 would, attributed to that
service.
✓ An unsigned, wrongly signed, replayed or out-of-window payload is refused with the gateway's single
401, and creates nothing.
✓ A payload that maps to an invalid source block is recorded as a failed delivery on the
connection's health (R14), not silently dropped.

R14: Connection health is shown to an admin.
✓ For each connection an admin sees: status (healthy, degraded, failing, disabled), last successful
inbound call, last successful delivery, deliveries failed or exhausted in the last 24 hours,
unmatched people, stale work items.
✓ A connection with an exhausted delivery, or with events waiting and no successful delivery for one
hour (configurable per tenant), shows as failing, and the tenant admins are notified once per change
of status.
✓ A connection whose service key expires within 14 days shows as degraded, naming the expiry date.
✓ A work item from a failing connection carries a visible "source connection failing" note in its
list row and detail page.
✓ Disabling a connection (the ADR-009 kill switch pattern) shows as disabled and stops deliveries.
Events raised while it is disabled are kept for 7 days and delivered when it is enabled again; older
ones are dropped, counted on the connection's health, and the receiver can re-read the work items.

R15: Tenant isolation holds everywhere.
✓ Tenant A's service key, webhook installation or admin cannot read, update or see the health,
unmatched people or events of tenant B; each attempt returns 404 or 401 as the route's rule says.
✓ The new rows (source block, evidence hashes, unmatched people, health) are covered by the RLS
isolation suite.

R16: A closed work item carries its trust level.
✓ Closed by a person with no evidence: `self-reported`. Closed with the required evidence:
`evidenced`. Closed by the service, or followed by a source update with `sourceDone: true`:
`verified`.
✓ The level shows on the work item and in its list row, and a count of closed work can be split by
level.
✓ A `sourceDone` update on an open work item changes neither its state nor its level. A later
`sourceDone` update on a closed one raises `evidenced` or `self-reported` to
`verified`; nothing ever lowers a level.

## §V Invariants

- V1: OpenWind stores no domain field beyond the declared copied fields. Its only outbound calls are
  event delivery to a subscription's own URL and status-and-notes write-back to a connector's allowed
  hosts. It never writes a domain field in the source.
- V2: A copied field is written only by its source. No UI, internal route or automation writes it.
- V3: At most one open work item per (tenant, workflow, `sourceSystem`, `externalRef`); "open" is
  the work item's own `closed_at` being empty, kept by every transition.
- V4: Every recorded `approved` or `rejected` decision names the `sourceVersion` it was made on.
- V5: Per work item, outbound `sequence` never repeats for a new event and never decreases.
- V6: Accepted evidence is immutable to users and services and carries its hash, who accepted it and
  when. Only erasure and purge remove its content, and they leave a tombstone.
- V7: An unmatched person is always a visible row; no inbound name is dropped.
- V8: Nothing in this contract exists for one product only. A rule only one product needs belongs in
  that product.
- V9: A service never gains access it did not create (ADR-012 S5), and a mention in its text resolves
  to nothing (S6). Nothing in this contract widens either.
- V10: A trust level is never lowered, and `verified` comes only from the source system.

## §STRIDE Abuse cases

| threat                 | abuse case                                                                    | blocked by                                                                                                                                                                                                |
| ---------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| spoofing               | an attacker posts to the inbound webhook as a product                         | HMAC per installation; one 401 for every failure (R13)                                                                                                                                                    |
| spoofing               | a service names another tenant's `workflowId` or work item                    | tenant from the key row; 404 (R15)                                                                                                                                                                        |
| tampering              | a product rewrites history by sending an old version                          | ordering on `sourceUpdatedAt`; old updates not applied (R5)                                                                                                                                               |
| tampering              | a key with only `comment` rewrites the copied fields an approver decides on   | a source update needs `transition` (R5)                                                                                                                                                                   |
| denial of service      | a future `sourceUpdatedAt` freezes the copy                                   | refused beyond 5 minutes ahead (R5)                                                                                                                                                                       |
| spoofing               | a compromised product hides a phishing link behind `sourceUrl`                | the host shown beside the link (§I)                                                                                                                                                                       |
| tampering              | a write-back is used to change a domain field in the source tool              | write-back output limited to the §I fields; egress allow-list (R4)                                                                                                                                        |
| tampering              | a user edits a copied field to steer an approval                              | copied fields read-only in OpenWind (R3, V2)                                                                                                                                                              |
| tampering              | the record changes between review and decision                                | `SOURCE_CHANGED` refusal and the post-decision flag (R6, R7)                                                                                                                                              |
| spoofing               | a source names someone else in `performedBy` to blame them or pass a guard    | recorded as reported by the source; the actor stays the service; no access or guard effect (R12)                                                                                                          |
| repudiation            | a product denies it changed a record after approval                           | `decidedOnVersion` and the update in the timeline, attributed (R5, R6)                                                                                                                                    |
| information disclosure | the 409 on a duplicate source ref reveals another tenant's or workflow's item | scoped to the caller's own tenant and workflow (R2)                                                                                                                                                       |
| information disclosure | an email lookup used as an "is this person here" oracle                       | **accepted**: no synchronous error, so no fast lookup; the event does show a match to a service already inside the tenant, installed by its admin and rate-limited; misses are listed for the admin (R12) |
| information disclosure | a sensitive copied field leaves in an event                                   | ADR-009 redaction of `pii`/`financial` (R3)                                                                                                                                                               |
| denial of service      | a product floods creates or updates                                           | ADR-012 per-key and per-tenant rate limits; the gateway's IP flood guard                                                                                                                                  |
| elevation of privilege | a service uses a mention or assignment to reach other tickets                 | ADR-012 S5 and S6 unchanged (V9)                                                                                                                                                                          |
| elevation of privilege | an evidence link is used to make OpenWind call an internal host               | OpenWind never fetches a link (R8)                                                                                                                                                                        |

## Questions (answered 2026-12-24)

PrabhuVijit agreed every proposed answer below on 2026-12-24 (PR #1484). The answers that change the
schema or API contract of an existing package are drafted as **ADR-012 Amendment 2**, decisions C1
to C10, in [adr-012-amendment-2-draft.md](adr-012-amendment-2-draft.md): Q-1, Q-2, Q-3, Q-4, Q-6,
Q-7, Q-8, Q-9, Q-10 and Q-11. A human places that text in ADR-012 as Proposed and accepts it; until
then they are not settled. Q-5 and Q-12 are this spec's own defaults.

| id   | question                                                                                                                                                                                                                                                                             | answer (agreed)                                                                                                                                                                                                                                                                      |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Q-1  | Where does the source block live: platform columns on every work item, or entity fields each workflow declares (the vendor-approval pattern)?                                                                                                                                        | Platform columns. V3 needs a unique constraint, and per-workflow fields cannot carry one. This changes the entity-engine contract, so it likely needs an ADR amendment                                                                                                               |
| Q-2  | If the source changes while an approver is looking, refuse the decision (R6 as written) or record it with a flag?                                                                                                                                                                    | Refuse, so a decision is always on the version shown. The approver reloads and decides again                                                                                                                                                                                         |
| Q-3  | `assignedTo` is mandatory on create today. May a product name a team instead (on-call resolution), and if a person does not match, does the work item go to the team?                                                                                                                | Allow `team` in place of `assignedTo`; on a miss, use the team if one is named, otherwise leave it unassigned and list it (R12). Needs an amendment to `mandatory-ticket-fields`                                                                                                     |
| Q-4  | Which verb does a source update need, and may it be addressed by (`sourceSystem`, `externalRef`)?                                                                                                                                                                                    | Changed in review (2026-12-24): require `transition`, not `comment`, because a source update rewrites what an approver decides on; no seventh verb (ADR-012 S5). Address by (`workflowId`, `sourceSystem`, `externalRef`): the open work item, else the latest closed one, else 404  |
| Q-5  | The default update interval and check-in wait per state.                                                                                                                                                                                                                             | Interval: half the state's SLA, or 2 working days where there is no SLA. Check-in wait: 1 working day                                                                                                                                                                                |
| Q-6  | Does an outbound event carry the assignee's email? It is personal data leaving the tenant.                                                                                                                                                                                           | Yes, but only to a connection the tenant admin installed, and listed in the data-processing record; never the internal user id                                                                                                                                                       |
| Q-7  | For link evidence, should OpenWind itself fetch a snapshot of the page, where it can?                                                                                                                                                                                                | No. Keep the URL and its hash, and let the rule require a copy the person attaches. A fetch adds an SSRF surface and stores content OpenWind did not choose to accept. This is narrower than a snapshot taken by OpenWind, on purpose                                                |
| Q-8  | There is no SLA warning event today (only `workflow.sla_breached`). A new warning point per SLA?                                                                                                                                                                                     | Yes, a configurable point before the due time, built in the workflow engine and usable by any workflow, not only this contract                                                                                                                                                       |
| Q-9  | How long is a contract version accepted after the next one ships?                                                                                                                                                                                                                    | 12 months, matching a service key's lifetime                                                                                                                                                                                                                                         |
| Q-10 | How does a product receive events? ADR-010 Decision 3 already decides the mechanism (`event_subscriptions`, #1237, not built and waiting for a sign-off and its own spec). May a service key register its own subscription, and is #1237 signed off as this contract's prerequisite? | Yes to both. A service registers one subscription in its own tenant, filtered to `work_item.*` for the work items it created. #1237 is built first and this spec's Phase 2 rides on it. ADR-010 OQ-5 (no combined cap across the three outbound paths) gets an answer before Phase 2 |
| Q-11 | For write-back, what counts as "status and notes" in a given tool?                                                                                                                                                                                                                   | The named connector defines it (#368), within the §I write-back fields. This spec only fixes the fields and the never-a-domain-field rule                                                                                                                                            |
| Q-12 | Build trust levels now (D9, R16), or after the generic gaps already planned?                                                                                                                                                                                                         | With evidence on close (T11), since `evidenced` needs that rule and costs little more                                                                                                                                                                                                |

## §T Tasks

| id  | task                                                                                                                                                             | phase | status | depends    |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------ | ---------- |
| T1  | Owner answers Q-1 to Q-12; any ADR amendment those answers need is written by a human                                                                            | 0     | done   | —          |
| T2  | `/spec-review` on this spec; fix blockers; status → review                                                                                                       | 0     | done   | —          |
| T3  | Source block on create and read, contract version check, duplicate open ref 409 (R1, R2, R11, V3); starts once ADR-012 Amendment 2 is accepted                   | 1     | todo   | T1, #1473  |
| T4  | Copied-field list on the workflow, read-only in OpenWind, redaction (R3, V2)                                                                                     | 1     | todo   | T3         |
| T5  | Source update with ordering, timeline entry (R5)                                                                                                                 | 1     | todo   | T3         |
| T6  | Isolation tests for every new row and route (R15)                                                                                                                | 1     | todo   | T3–T5      |
| T7  | Event emission with per-item sequence over an event subscription (Q-10); envelope and contract tests (R4, R9, V5)                                                | 2     | todo   | T3, #1237  |
| T8  | Outcome map on transitions; `decidedOnVersion`; `SOURCE_CHANGED`; post-decision flag and event (R6, R7, V4)                                                      | 2     | todo   | T5, T7     |
| T9  | SLA warning point in the workflow engine (Q-8); `sla_warning` and `sla_breached` events                                                                          | 2     | todo   | T7         |
| T10 | Email → org directory matching; unmatched-people list and resolution (R12, V7)                                                                                   | 2     | todo   | T3         |
| T11 | Evidence on closing transitions: rule, kinds, hashes, immutability (R8, V6)                                                                                      | 3     | todo   | T8         |
| T12 | Update interval per state, stale flag and event, check-in, escalation to the manager (R10)                                                                       | 3     | todo   | T7, T10    |
| T13 | Connection health screen, status changes, admin notice, note on work items (R14)                                                                                 | 3     | todo   | T7, T10    |
| T14 | Generic inbound webhook connection with field mapping, acting as a service (R13)                                                                                 | 4     | todo   | T3–T5, T13 |
| T15 | Inbound email: design and `/security-review` before any spec text. A free-text reply never counts as an approval; an approval goes through a signed confirm link | 5     | todo   | T14        |
| T16 | Sheet or CSV import                                                                                                                                              | 6     | todo   | T14        |
| T17 | `docs/third-party-api-design.md`: the contract, its versions, the events; partner reference kept in step                                                         | each  | todo   | T3         |
| T18 | Trust level on close; split counts by level (R16, V10)                                                                                                           | 3     | todo   | T11, Q-12  |
| T19 | Write-back contract for connectors: the fields, the output check, failure handling (R4)                                                                          | 4     | todo   | T7, #368   |

phase gate: all unit, integration and isolation tests pass before the next phase. Every phase touches
routes, auth or new tables, so every phase gets `/security-review`.

## §B Bugs / Backprop Log

| id  | what failed | root cause | promoted to §V? |
| --- | ----------- | ---------- | --------------- |

---

_spec is source of truth — update as decisions are made_
