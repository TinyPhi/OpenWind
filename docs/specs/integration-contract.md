# Integration contract between a product and OpenWind

> One small, fixed, versioned contract that every product (ours or a customer's) uses to hand a work
> item to OpenWind and learn its outcome. OpenWind runs the process; the product keeps the thing.

status: accepted
created: 2026-12-24
updated: 2026-12-26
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
  transition and SLA breach, using only what this spec defines.
- A tool that will never call our API can still feed work items, through an inbound webhook.
- An admin can see when a connection is broken, before a dashboard is quietly wrong.
- Every rule below names what a test would observe.
- Nothing in it exists for one product only. Its first likely consumer, AssetFlow, is not
  confirmed (abmish and PrabhuVijit), and the contract does not depend on it.

The contract is the top rung of a ladder. A work item a person creates and closes needs no
integration at all, and this spec changes nothing for that case.

ADR-020 test: this is the one contract every product uses. It replaces a bespoke seam per product.

### What this spec is not

Five workflow features any workflow can use came up while writing this spec. Review asked for each
to stand on its own, so the contract can be accepted without them. Each is a separate draft spec. The
contract works without any of them; each adds fields to it as an additive change under D6.

| feature                                     | spec                                          | what it adds to the contract when it lands                               |
| ------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------ |
| transition outcomes (approved, returned, …) | [transition-outcomes](transition-outcomes.md) | `outcome` on `work_item.transitioned`; defines a **deciding transition** |
| evidence on close                           | [evidence-on-close](evidence-on-close.md)     | `evidence` on `work_item.transitioned`                                   |
| trust levels                                | [trust-levels](trust-levels.md)               | `trustLevel` on a close; `sourceDone` on a source update                 |
| stale work: check-in and escalation         | [stale-work-check-in](stale-work-check-in.md) | `work_item.stale`                                                        |
| SLA warning point                           | [sla-warning-point](sla-warning-point.md)     | `work_item.sla_warning`                                                  |

R6 and R7 (decisions) need the deciding transitions that transition-outcomes defines, so T8 waits on
it. Until it lands, D9's rule treats **every transition into a terminal state** as deciding, so Phase 1
is safe without it.

## §C Constraints

| constraint          | value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| authentication      | a product calling the API acts as a **service key** (ADR-012 Amendment 1, build #1473): one registered service in one tenant, actor `service:<id>`, the six ticket verbs, access to what it created, no person token. A partner key acting with a person (ADR-012 Decision 1) keeps today's ticket API and cannot send a source block (422 `SOURCE_NOT_REGISTERED`), because a source belongs to a registered service                                                                                |
| source identity     | the **source system is the caller's, never claimed**, and is stored in **one place**: a `source_slug` column on `registered_services` (#1489), unique per tenant. An inbound webhook installation acts as a registered service (R13) and uses that service's slug. A slug stays with its service while the service exists, disabled or not, and moves to another service only by an admin transfer (D3)                                                                                              |
| idempotency         | `Idempotency-Key` is **mandatory** on a service's create and transition calls (ADR-012 S8). It stays optional for a partner key                                                                                                                                                                                                                                                                                                                                                                      |
| outbound delivery   | an ADR-010 Decision 3 **event subscription** (`event_subscriptions`, build #1237, not started): a URL and an event filter registered in the caller's own tenant, delivered on the ADR-009 infrastructure (its own queue and retry tail, HMAC over `deliveryId.timestamp.body` in `X-OpenWind-Signature`, a stable `X-OpenWind-Delivery-Id`, a per-attempt SSRF check, a per-attempt record, the per-installation kill switch). Not the automation `webhook` action, and not a connector installation |
| write-back          | through an ADR-009 connector installation (`ConnectorContext.callApi()`: credentials never seen by connector code, the per-connector egress allow-list, a per-call SSRF check, the attempt record, the kill switch). No named connector exists yet (#368)                                                                                                                                                                                                                                            |
| inbound webhook     | through the ADR-009 gateway `POST /webhooks/{connectorId}/{tenantId}`: the same signature, ±5 min tolerance, replay dedupe that fails closed, and the same 401 for every failure                                                                                                                                                                                                                                                                                                                     |
| outbound payload    | an explicit field allowlist. Entity fields tagged `pii` or `financial` are redacted (ADR-009 Decision 10). **One listed exception:** the assignee's email in assignment events (D7, Q-6), sent only to an endpoint a tenant admin installed and recorded in the tenant's record of processing (R12)                                                                                                                                                                                                  |
| module layer        | the copied fields are configuration (seed SQL or admin UI). No TypeScript in `modules/` (ADR-004)                                                                                                                                                                                                                                                                                                                                                                                                    |
| API versioning      | ADR-010 Decision 4: the URL path carries the API version (`/api/v1`). `contractVersion` (D6) versions the work-item contract on top of it, so a field can be added without a new path                                                                                                                                                                                                                                                                                                                |
| existing ticket API | `POST /api/v1/tickets` requires `title`, `assignedTo`, `dueDate` and `remark` (`apps/api/src/routes/third-party/tickets.ts`, `docs/specs/mandatory-ticket-fields.md`). The contract adds to that call and does not loosen it, except as Q-3 decides                                                                                                                                                                                                                                                  |
| out of scope        | the five features in "What this spec is not"; inbound email (it needs `/security-review` before it is specified; see Phase 5); sheet or CSV import (after that); any domain field, calculation or capture channel in OpenWind; anything only one product needs; cross-tenant or platform-level callers (ADR-010 Tier 2 stays deferred); parallel approval (#65)                                                                                                                                      |

## §D Decisions in this spec

The author agreed these on 2026-12-24. The ADR-level ones are ADR-012 Amendment 2, placed as Proposed on
2026-12-25 (#1589) after the reviewer's decisions (see "Questions"), and accepted by the owner the same day (#1590).

**D1. One fact, one owner.** The product owns the thing's state and fields. OpenWind owns the work
item's state, assignee, due date and decision. Neither side writes the other's facts. OpenWind may put
**status and notes** back where people already work, in one of two ways, and never writes a domain
field in either:

- a product that subscribes receives the events (§I) and updates its own record;
- a tool that will never subscribe (a CRM, an accounting package) gets a **write-back** through a
  connector: the work item's state, a note and a link to the work item, posted where that tool keeps
  status and notes (a deal's timeline, a record's comment). Which place that is, is the named
  connector's own definition (#368), not this contract (R4, Q-11).

**D2. Copied fields are a declared list, and the source wins.** A work item may carry a few summary
fields copied from the source so a reviewer can decide without leaving OpenWind. Which fields is
configuration on the workflow; once the module manifest exists, a process pack declares the list there.
The product may update them at any time; OpenWind users cannot edit them.

**D3. The source reference is the identity across systems, and the caller owns its half.**
(`sourceSystem`, `externalRef`) names one source record in a tenant. `sourceSystem` is the caller's
registered service's `source_slug` and is never accepted from a request (§C), so one service cannot
claim another's records. At most one **open**, not deleted, work item per workflow carries a given pair
(R2).

A slug is never reused by an unrelated service. To replace a service, a tenant admin **transfers** its
slug to the successor in one audited action: the old service is disabled if it is not already, its
`source_slug` is cleared, and the successor takes the slug. Registered services are **disabled, never
hard-deleted** (no `DELETE` route; the `api_keys` foreign key also blocks removing a referenced
service), so a retired service's row and `source_slug` stay reserved until an admin transfers the
slug or releases it once none of its work items is open. Disable-only is a recorded decision
(2026-12-24, [#1508](https://github.com/TinyPhi/OpenWind/issues/1508#issuecomment-8034894991)).

**How a transfer reaches work items: through the slug, never by rewriting history.** `created_by`
stays `service:<old id>` for good (ADR-012 S2). For a **service caller**, "what it created" (S5) is
decided by one **precedence rule**:

1. **If the work item has a `source_system`, the slug decides.** The service reaches it only when that
   value equals the caller's `source_slug`, and `created_by` is ignored for a service caller.
2. **If it has none, `created_by` decides, as today.** This covers work items a service created
   through the existing third-party ticket API, with no source block, after #1473 enables minting and
   before T3 lands. Such an item is never moved by a slug transfer: it stays with the service that
   created it. When that service is replaced, a tenant admin reassigns or closes its open pre-T3 items
   by hand; the successor never reaches them through the slug (#1505, #1508).

Every work item carries the column (C1), so the check reads two values on the row and needs no join.
For an item with a `source_system`, it gives the same answer as the creator test until a transfer,
because `source_system` is always the creator's slug (V3). It is one shared check, used by every
third-party route and by the service branch of `hasEntityAccess`. A person's access (creator,
assignee, `__accessUsers`, workflow admin) is unchanged.

Rule 1 is what keeps a re-enabled old service out: its former items carry a `source_system` it no
longer holds, so `created_by` cannot give access back.

The same rule applies to the workflow engine's actor guards when the actor is a service.
`actor_is_creator` passes, and `actor_not_creator` fails, for any service holding the work item's
slug. A successor therefore counts as the creator, and cannot pass a separation-of-duties check that
the original service could not. A person actor is still compared with `created_by` as today.
Notifications to "the creator" go to people only; a service receives none, before or after a
transfer.

**Closed work items stay closed to the successor.** A work item that closed before the transfer, and
so may carry a decision snapshot, is **read-only** to the successor. Reads succeed, and show the
decision and its snapshot. A transition or a source update by id returns 403
`SOURCE_TRANSFERRED_READ_ONLY`. A by-key source update skips such items when it resolves, so it
reaches only an open work item, or one closed after the transfer. A work item still open at the
transfer is the successor's to update and transition, under D9.

**D4. A decision keeps what it was made on.** Every create or update carries the source record's
`sourceVersion` (opaque, compared only for equality) and `sourceRevision` (an integer the source raises
on every change). A deciding transition on a source-linked work item records the version **and a
snapshot of the copied fields the approver saw** (R6).

**D5. Updates and events are ordered.** Inbound updates are ordered by `sourceRevision` alone: a higher
revision applies, anything else does not and is counted on the connection's health (R5). A tool with no
integer revision derives one: a timestamp becomes epoch milliseconds. An etag or a hash cannot order
anything, so it can only be `sourceVersion`. A source with several writers takes the revision from one
serialised counter (a row version or a database sequence), not from each writer's clock. A
timestamp-derived revision is accepted, but two writers in the same millisecond produce a
`SOURCE_REVISION_CONFLICT`. It clears with the next change, and health counts how often it happens. A
timestamp-derived revision more than 5 minutes ahead of server time is refused where the inbound mapping
converts it, so a source whose clock runs fast cannot freeze later updates; the admin revision reset (R5)
stays for a runaway that gets past this check. Each outbound
event carries a per-work-item `sequence` that only ever increases, plus `occurredAt`; a receiver keeps
the highest sequence it has applied and ignores lower ones (R9).

**D6. The contract has a version, separate from the API path.** `contractVersion` is an integer
carried on every inbound call and every outbound envelope. Within a version, changes are additive:
new optional fields, new event types a receiver may ignore. Removing or changing the meaning of a
field needs a new version (R11).

**D7. People are named by email and resolved through the org directory.** A person named by an
external system is matched on a verified email in the org directory. This covers an assignee and also
the person an external tool says **performed** something (`performedBy`). If nobody matches, the work
item is still created, and the miss is shown to an admin. It is never dropped (R12). A reported
performer is recorded as reported by the source; the audit's actor stays the service.

**D8. A broken connection is visible.** Every connection (a service key with its event subscription,
an inbound webhook installation, or a write-back connector installation) has a health status an admin
can see. A work item from an unhealthy connection says so wherever it is shown (R14).

**D9. A service makes only the transitions a workflow permits it, and never a decision.** Each
transition has a `servicePermitted` flag, **false by default**. A service (actor `service:<id>`) may make
a transition only where the flag is true. Any other transition returns 403 `TRANSITION_FORBIDDEN`. A
workflow cannot mark as service-permitted a deciding transition, or any transition into a terminal
state whatever its outcome: saving one returns 422 (owner, 2026-12-25, transition-outcomes Q-7).
Segregation of duties: the side that asked is not the side that decides.

This rule covers **every** transition a service makes, whether or not the work item has a source block,
so it does not depend on R1 or on the order in which #1473 and T3 land. A service can reach work items
without a source block: those created through the existing ticket API before T3 (D3, precedence rule
2). On those, D9 still applies, and R6's version check does not, because there is no source version
to check. A person acting through a partner key is a person, and this rule does not apply to them.

**The order is enforced, not promised.** #1489 (#1473 PR 1) refuses to mint any service key (501).
When #1473 turns minting on, `entity:ticket:transition` stays refused for a service key at mint and
rotate (422 `SERVICE_VERB_NOT_YET_AVAILABLE`), and the third-party transitions route refuses a
service caller (403 `TRANSITION_FORBIDDEN`), until T20 is merged. T20 lifts both in the same change
that adds the flag. A source update needs `transition` (Q-4), so it waits on T20 too. A service
therefore never holds a usable `transition` verb without the D9 check. T20 has now landed: the
gate is lifted and the D9 check is in the workflow engine.

Residual risk, **accepted by the reviewer (abmish) on 2026-12-24** for now ([PR #1484 comment](https://github.com/TinyPhi/OpenWind/pull/1484#issuecomment-8030024402), point 3): an admin can mark a non-terminal
transition that is in fact an approval as service-permitted before transition-outcomes lands. The flag
is off by default, is set per transition and audited, and once outcomes exist a deciding transition can
no longer carry it. **When transition-outcomes lands, every transition already flagged
service-permitted is reviewed:** the release lists each one per tenant for its admins, and a flagged
transition that is then given a deciding outcome loses the flag.

## §I Interfaces

Shapes are illustrative: field names are fixed by this spec; transport details follow ADR-012 and
ADR-009. Everything below is `contractVersion: 1`.

### Work item source block (new on create; returned on read)

| field             | type             | required | rule                                                                                                                                                          |
| ----------------- | ---------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contractVersion` | integer          | yes      | a version OpenWind supports, or 422 `CONTRACT_VERSION_UNSUPPORTED`                                                                                            |
| `externalRef`     | string ≤ 256     | yes      | the record's id in the product; opaque to OpenWind; any printable characters; only ever sent in a request body, never in a path                               |
| `sourceUrl`       | https URL ≤ 2048 | no       | the deep link back to the record; shown as a link with its host beside it, and never fetched by OpenWind                                                      |
| `sourceVersion`   | string ≤ 128     | yes      | opaque; equality is all OpenWind compares                                                                                                                     |
| `sourceRevision`  | integer ≥ 1      | yes      | raised by the source on every change to the record; orders updates (R5); a tool without one derives it (D5)                                                   |
| `sourceUpdatedAt` | ISO 8601         | no       | when the product last changed the record; shown, never used for ordering                                                                                      |
| `summary`         | object           | no       | copied fields; only keys on the workflow's declared list are accepted, others are 422 (R3); each value ≤ 4000 characters serialised, the whole object ≤ 16 KB |

`sourceSystem` is not in the request. A read returns it, taken from the caller's registered service
(D3). A request that sends a `sourceSystem` other than the caller's returns 422 naming the field.

The create call is today's `POST /api/v1/tickets` (`workflowId`, `title`, `assignedTo`, `dueDate`,
`remark`, `fields`, `attachmentIds`) plus a `source` object with the fields above.

### Source update (new)

`PUT /api/v1/tickets/{id}/source` with `contractVersion`, `sourceVersion`, `sourceRevision`, `summary`,
optionally `sourceUpdatedAt`, and optionally `performedBy: { email }` (who did the change in the
source). `externalRef` never changes. Requires the `transition` verb (Q-4): a source update rewrites
what an approver decides on, so only a key trusted to move work may send one.

So a product need not store our id, the same update is also accepted as
`POST /api/v1/workflows/{workflowId}/source-updates` with `externalRef` in the body. The key is
(`workflowId`, the caller's `sourceSystem`, `externalRef`), among the work items the caller created,
and resolves to:

1. the one **open** work item for that key, if there is one;
2. otherwise the most recently closed one;
3. otherwise nothing: 404, identical to a missing work item.

The response says whether it was applied: `{ applied: true }`, or `{ applied: false, reason }` where
`reason` is `older_revision` or `same_revision`.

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
    "sourceVersion": "string",
    "sourceRevision": 12
  },
  "event": {}
}
```

`timestamp` is the send time of the attempt (ADR-009); `occurredAt` is when the event happened. Only
`sequence` orders events.

| `eventType`                               | `event` carries                                                                                                      |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `work_item.created`                       | the initial state; whether the assignee was matched (R12)                                                            |
| `work_item.assigned`                      | assignee as `{ email, matched }`, or `team`; never a raw internal user id                                            |
| `work_item.transitioned`                  | `fromState`, `toState`, comment text if the transition requires one, and on a deciding transition `decidedOnVersion` |
| `work_item.sla_breached`                  | the SLA's due time                                                                                                   |
| `work_item.source_changed_after_decision` | the decided version and the new one (R7)                                                                             |

The split-out specs add fields and event types to this table when they land (§G).

### Write-back (status and notes into a tool that will not subscribe)

| field      | carries                                                    |
| ---------- | ---------------------------------------------------------- |
| `state`    | the work item's state label                                |
| `note`     | text ≤ 4000: the comment on a transition, or a status line |
| `link`     | the work item's URL in OpenWind                            |
| `sequence` | as in events, so the tool's copy can be kept in order      |

Nothing else; transition-outcomes adds `outcome` when it lands. Where these land in the tool is the
named connector's definition.

## §R Requirements

R1: A product creates a work item with a source block.
✓ A create with a valid source block returns 201, and a read of the work item returns the same
`externalRef`, `sourceUrl`, `sourceVersion`, `sourceRevision` and `summary`, and the caller's
`sourceSystem`.
✓ A create without `source`, or missing a required source field, returns 422 naming the field.
✓ A create whose `source` names a `sourceSystem` other than the caller's returns 422 naming the field.
✓ A service-key create without `Idempotency-Key` returns 400 (ADR-012 S8).
✓ A partner-key create with a `source` block returns 422 `SOURCE_NOT_REGISTERED`; without one it
behaves as today, with `Idempotency-Key` still optional.
✓ A service whose registration has no `source_slug` cannot create through the contract: 422
`SOURCE_NOT_REGISTERED`.

R2: A source record maps to at most one open work item per workflow, within the caller's own source.
✓ Two creates by one caller with different `Idempotency-Key`s but the same `externalRef` in one
workflow while the first is open: the second returns 409 `SOURCE_REF_OPEN` with the existing work
item's id, and one work item exists.
✓ A second caller sending the same `externalRef` in the same workflow creates its own work item: its
`sourceSystem` differs, so there is no 409 and no hint the other exists.
✓ The same `externalRef` is accepted again once the first work item is in a terminal state; a read by
the key returns both, newest first.
✓ The same pair in another tenant, or another workflow, creates its own work item.
✓ A soft-deleted work item does not hold the pair: a create after the open work item is deleted
succeeds.
✓ After an admin transfers a slug, the successor reads, updates and transitions the old service's
**open** work items, and their `created_by` is unchanged. The transfer is in the audit log.
✓ The successor reads a work item that closed, with a decision, before the transfer: 200, with the
decision and its snapshot. A transition or a source update on it returns 403
`SOURCE_TRANSFERRED_READ_ONLY`, and a by-key update does not resolve to it.
✓ A segregation-of-duties guard on a transferred work item: with `actor_not_creator`, the successor's
transition is refused, as the original service's would be. With `actor_is_creator`, it passes. A
person's transition under the same guards is decided by `created_by`, as before the transfer.
✓ The old service's key is refused with 401 once the transfer disables it. If an admin re-enables it,
it has no slug, and every read, update or transition on its former work items returns 404, identical
to a missing one.
✓ For every service-created work item **with a `source_system`**, the slug test and the creator test
agree before any transfer, checked across all third-party routes.
✓ A work item a service created through the existing ticket API, with no source block, stays readable,
updatable and transitionable (under D9) by that service after T3 switches the access check. A slug
transfer does not move it to the successor.
✓ A re-enabled old service cannot read a work item that has a `source_system` it no longer holds,
even though `created_by` names it: 404, identical to a missing one.
✓ A second service registered with a slug already held in the tenant, including by a disabled
(retired) service, returns 409 `SOURCE_SLUG_TAKEN`.
✓ A same-key retry of a create returns the cached first response (existing idempotency behaviour);
a same-key call with a different body returns 409 (existing).

R3: Copied fields are a declared list, read-only in OpenWind.
✓ A `summary` key not on the workflow's list returns 422 naming the key.
✓ A `summary` value over 4000 characters, or a `summary` over 16 KB, returns 422 naming the field.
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

R5: A source update keeps the copy current, in revision order, and every ignored update is counted.
✓ An update with a `sourceRevision` higher than the stored one replaces `sourceVersion`,
`sourceRevision` and `summary`, returns `applied: true`, and is in the work item's timeline,
attributed to the service.
✓ An update with a lower `sourceRevision` returns 200 `{ applied: false, reason: "older_revision" }`
and changes nothing.
✓ An update with the same `sourceRevision` and the same `sourceVersion` returns 200
`{ applied: false, reason: "same_revision" }` and changes nothing.
✓ An update with the same `sourceRevision` and a different `sourceVersion` returns 409
`SOURCE_REVISION_CONFLICT` and changes nothing. Sending it again with a higher revision applies it.
✓ Every update that is not applied, and every 409, is counted on the connection's health (R14).
✓ An admin can reset a work item's stored revision from the connection's health (for a source that
sent a runaway revision); the reset is audited and the next update applies.
✓ An update for a work item the caller did not create returns 404, identical to a missing one.
✓ Sent by key, an update reaches the open work item of that workflow, not one of the same pair in
another workflow, not one from another caller's source, and not an older closed one.
✓ Sent by key with no open work item, it reaches the most recently closed one; with none at all, it
returns 404.
✓ An `externalRef` with `/`, `%`, spaces or non-ASCII characters is matched exactly when sent in the
body.
✓ A source update sent with a key that has `comment` but not `transition` returns 403 as any scope
denial does.

R6: On a source-linked work item, a decision keeps what it was made on.
Applies only to work items with a source block, and only to deciding transitions as
[transition-outcomes](transition-outcomes.md) defines them. On a source-linked work item, a transition
into a terminal state with no declared outcome is also deciding; a workflow opts one out by labelling it
`completed` or `cancelled` (owner, 2026-12-25, transition-outcomes Q-1). An ordinary work item's
transitions are unchanged. Who may make the transition at all is R17.
✓ A deciding transition records the work item's `sourceVersion` and `sourceRevision` and a snapshot of
its `summary`, stored as its own row keyed by work item and transition and linked from the audit
entry. The work item shows that snapshot next to the decision, and a later source update does not
change it.
✓ The outbound `work_item.transitioned` carries the version as `decidedOnVersion`.
✓ A deciding transition made by a person through `POST /entities/:id/transitions`
(`execute-transition.ts`) carries the `sourceVersion` they were shown. The admin-ui transition modal
(`transition-modal.tsx`, opened from the workflow records list and the workflow detail page) shows
the copied fields it is deciding on and sends the version it showed. If the version no longer equals
the work item's, the transition is refused with 409 `SOURCE_CHANGED` and nothing is recorded (Q-2).
Without it, the transition returns 422 `SOURCE_VERSION_REQUIRED`.
✓ A bulk state change (`POST /entities/bulk/state`) takes an optional `sourceVersion` per item. A
deciding move of a source-linked item without one, or with a stale one, fails as that item's entry
in the response's `errors` (`SOURCE_VERSION_REQUIRED` or `SOURCE_CHANGED`), and the other items
proceed.
✓ A deciding transition made by an automation or the SLA path, or an admin state override into a
terminal state (`override-state.ts`), reads the work item's current version when it runs, records it
with the snapshot, and is never refused for `SOURCE_CHANGED`.
✓ A transition on a work item without a source block needs no version and records none.
✓ The snapshot keeps each field's sensitivity tag. A `pii` or `financial` value in it is shown only to
a role that may see that field on the live work item, and is redacted in every third-party read and
outbound event, as R3 does for the live copy. A test reads the snapshot as each role and as a partner
key.
✓ A user erasure (ADR-015) clears the erased person's data from decision snapshots by the same rule it
applies to the work item's own `pii` fields, keeping the field names and "erased on <date>". A tenant
purge deletes the snapshots. Because a snapshot is its own row, not text inside the audit entry, the
erasure sweep reaches it.

R7: A copied field that changes after a decision is flagged.
✓ A source update applied after a deciding transition sets a visible "source changed after decision"
flag on the work item, showing the decided and new versions next to the decision's snapshot.
✓ It sends `work_item.source_changed_after_decision` once per new version.
✓ It does not change the work item's state, the recorded decision or its snapshot.

R9: Outbound events carry a per-work-item sequence.
✓ For one work item, the `sequence` of successive events strictly increases, including across
retries (a retry resends the same `deliveryId` and the same `sequence`).
✓ Two events for different work items have independent sequences.
✓ A test receiver that applies only `sequence > lastApplied`, fed the events in shuffled order, ends
in the same state as one fed them in order.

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
✓ The tenant's **outbound personal-data register** has an entry for the assignee email sent to each
subscription: purpose (routing work back to the source), recipient (the registered service), data (a
work contact's email), and that the receiver keeps its own copy. The entry is created when a
subscription with assignment events is registered, and an admin of that tenant can read and export
the register.
✓ No such register exists in the product today. `docs/client-onboarding.md` §6.1 is a manual Art.
30(2) template marked TBD. Building the register (T21) is a prerequisite of T7 and T10, and §6.1 gains
a processing category for "assignee email delivered to tenant-installed endpoints".

R13: A tool that cannot call our API can send work items by inbound webhook.
✓ An admin installs a generic inbound connection: a signing secret, a field mapping (payload path →
source-block or copied field), and the registered service it acts as, whose slug it uses.
✓ The mapping names the payload field for `sourceRevision`: an integer field, or a timestamp field
converted to epoch milliseconds (D5). A mapping that sends an etag or hash to `sourceRevision` is
refused when it is saved. A payload with no usable revision is recorded as a failed delivery on the
connection's health.
✓ A payload whose timestamp-derived revision is more than 5 minutes ahead of server time is refused,
changes nothing, and is recorded as a failed delivery on the connection's health (D5). The 5 minutes
is a fixed limit in code, not a setting: no admin, tenant or environment variable changes it. An integer
revision field is not checked against the clock.
✓ A signed payload creates or updates a work item exactly as R1–R5 would, attributed to that
service.
✓ An unsigned, wrongly signed, replayed or out-of-window payload is refused with the gateway's single
401, and creates nothing.
✓ A payload that maps to an invalid source block is recorded as a failed delivery on the
connection's health (R14), not silently dropped.

R14: Connection health is shown to an admin.
✓ For each connection an admin sees: status (healthy, degraded, failing, disabled), last successful
inbound call, last successful delivery, deliveries failed or exhausted in the last 24 hours, updates
not applied and revision conflicts in the last 24 hours (R5), unmatched people.
✓ A connection with an exhausted delivery, or with events waiting and no successful delivery for one
hour (configurable per tenant), shows as failing, and the tenant admins are notified once per change
of status.
✓ A connection whose service key expires within 14 days shows as degraded, naming the expiry date.
✓ A work item from a failing connection carries a visible "source connection failing" note in its
list row and detail page.
✓ Disabling a connection (the ADR-009 kill switch pattern) shows as disabled and stops deliveries.
Events raised while it is disabled are held in the event subscription's delivery store (#1237's
table, tenant-scoped with RLS) for 7 days and delivered when it is enabled again; older ones are
dropped, counted on the connection's health, and the receiver can re-read the work items.
✓ Each held event stores the assignee's user id beside its payload (never sent), so a user erasure can
find it. Held events follow ADR-015: a tenant purge deletes them, and a user erasure removes the
erased person's email from the held payloads before they are sent.

R15: Tenant isolation holds everywhere.
✓ Tenant A's service key, webhook installation or admin cannot read, update or see the health,
unmatched people or events of tenant B; each attempt returns 404 or 401 as the route's rule says.
✓ The new rows (source block, decision snapshots, unmatched people, health, held events) are covered
by the RLS isolation suite.

R17: A service makes only service-permitted transitions, and never a decision.
✓ A transition saved without `servicePermitted` reads back as false.
✓ A service making a transition whose flag is false returns 403 `TRANSITION_FORBIDDEN`, and nothing
is recorded.
✓ Saving a workflow that marks as service-permitted a transition into a terminal state, whatever its
outcome, or a deciding transition, returns 422 naming the transition.
✓ No transition into a terminal state can be marked service-permitted, before or after
transition-outcomes lands.
✓ A person's transition, including one through a partner key, is unaffected by the flag.
✓ Setting the flag is in the workflow's audit history.
✓ Before T20 is merged, minting or rotating a service key with `entity:ticket:transition` returns 422
`SERVICE_VERB_NOT_YET_AVAILABLE`, and a service caller on the third-party transitions route gets 403.
✓ When transition-outcomes lands, each tenant's admins get the list of transitions flagged
service-permitted. A flagged transition given a deciding outcome loses the flag, and that change is
audited.

R8, R10 and R16 of the first draft moved to the split-out specs (§G).

## §V Invariants

- V1: OpenWind stores no domain field beyond the declared copied fields. Its only outbound calls are
  event delivery to a subscription's own URL and status-and-notes write-back to a connector's allowed
  hosts. It never writes a domain field in the source.
- V2: A copied field is written only by its source. No UI, internal route or automation writes it.
- V3: At most one open work item per (tenant, workflow, `sourceSystem`, `externalRef`); "open" is
  the work item's own `closed_at` being empty, kept by every transition. `sourceSystem` is always the
  creator's own.
- V4: Every deciding transition on a source-linked work item records the version and a snapshot of
  the copied fields it was made on, and nothing changes them afterwards.
- V5: Per work item, outbound `sequence` never repeats for a new event and never decreases.
- V6: A service makes only transitions its workflow marks service-permitted. No deciding transition,
  and no transition into a terminal state whatever its outcome, is ever service-permitted.
- V7: An unmatched person is always a visible row; no inbound name is dropped.
- V8: Nothing in this contract exists for one product only. A rule only one product needs belongs in
  that product.
- V9: A service never gains access it did not create (ADR-012 S5), and a mention in its text resolves
  to nothing (S6). Nothing in this contract widens either.
- V10: An inbound update that is not applied is always counted on its connection's health.

## §STRIDE Abuse cases

| threat                 | abuse case                                                                    | blocked by                                                                                                                                                                                                |
| ---------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| spoofing               | an attacker posts to the inbound webhook as a product                         | HMAC per installation; one 401 for every failure (R13)                                                                                                                                                    |
| spoofing               | a service names another tenant's `workflowId` or work item                    | tenant from the key row; 404 (R15)                                                                                                                                                                        |
| spoofing               | service B claims service A's source to block A with a 409 or learn its ids    | `sourceSystem` comes from the caller's registration, never the request (D3, R1, R2)                                                                                                                       |
| spoofing               | a compromised product hides a phishing link behind `sourceUrl`                | the host shown beside the link (§I)                                                                                                                                                                       |
| spoofing               | a source names someone else in `performedBy` to blame them or pass a guard    | recorded as reported by the source; the actor stays the service; no access or guard effect (R12)                                                                                                          |
| tampering              | a product rewrites history by sending an old version                          | ordering on `sourceRevision`; old updates not applied, and counted (R5)                                                                                                                                   |
| tampering              | a key with only `comment` rewrites the copied fields an approver decides on   | a source update needs `transition` (R5)                                                                                                                                                                   |
| tampering              | a source approves its own request                                             | only service-permitted transitions, off by default, and never a deciding or terminal one (D9, R17)                                                                                                        |
| tampering              | a write-back is used to change a domain field in the source tool              | write-back output limited to the §I fields; egress allow-list (R4)                                                                                                                                        |
| tampering              | a user edits a copied field to steer an approval                              | copied fields read-only in OpenWind (R3, V2)                                                                                                                                                              |
| tampering              | the record changes between review and decision                                | `SOURCE_CHANGED` refusal and the post-decision flag (R6, R7)                                                                                                                                              |
| repudiation            | a product denies it changed a record after approval                           | the decision's snapshot and version, and the update in the timeline, attributed (R5, R6)                                                                                                                  |
| information disclosure | the 409 on a duplicate source ref reveals another caller's or workflow's item | scoped to the caller's own source, tenant and workflow (R2)                                                                                                                                               |
| information disclosure | an email lookup used as an "is this person here" oracle                       | **accepted**: no synchronous error, so no fast lookup; the event does show a match to a service already inside the tenant, installed by its admin and rate-limited; misses are listed for the admin (R12) |
| information disclosure | a sensitive copied field leaves in an event                                   | ADR-009 redaction of `pii`/`financial` (R3)                                                                                                                                                               |
| denial of service      | a product floods creates or updates                                           | ADR-012 per-key and per-tenant rate limits; the gateway's IP flood guard                                                                                                                                  |
| denial of service      | a source sends a runaway `sourceRevision` and freezes the copy                | updates not applied are counted on health, and an admin can reset the revision (R5)                                                                                                                       |
| spoofing               | a new service takes over a retired service's slug to reach its work items     | slugs are unique and reserved; only an audited admin transfer moves one, and it gives no write on items closed before it (D3, R2)                                                                         |
| information disclosure | a decision snapshot keeps a personal value after the live copy is redacted    | snapshots keep sensitivity tags, are redacted like the live copy, and are reached by erasure (R6)                                                                                                         |
| elevation of privilege | a service uses a mention or assignment to reach other tickets                 | ADR-012 S5 and S6 unchanged (V9)                                                                                                                                                                          |

## Questions

The author (PrabhuVijit) agreed every answer on 2026-12-24. The reviewer (abmish) recorded a decision on
each, with conditions, in a dated comment on PR #1484 the same day. Those decisions do not accept the
five split-out specs. The reviewer approved the second-review fixes at `5fa19bf5`, and a human placed
ADR-012 Amendment 2 as Proposed on 2026-12-25 (#1589); the owner accepted it the same day (#1590), and T1 is done. Q-5, Q-7, Q-8 and Q-12
moved with their features to the split-out specs.

| id   | question                                                                      | answer                                                                                                                                                    | reviewer, 2026-12-24                                                                                                                                                                     |
| ---- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q-1  | Where does the source block live?                                             | Platform columns on every work item, so V3 can be a constraint                                                                                            | **Accepted.** Condition: the partial index also covers `deleted_at IS NULL` (done: R2, C1); the slug's storage is settled before the migration (done: §C, D3)                            |
| Q-2  | If the source changes while an approver is looking, refuse or flag?           | Refuse with `SOURCE_CHANGED`; the approver reloads and decides again                                                                                      | **Accepted.** Condition: scope stays source-linked work items and deciding transitions; the route and screen are named (done: R6)                                                        |
| Q-3  | May a product name a team in place of `assignedTo`?                           | Yes; on a miss, the team if named, otherwise unassigned and listed (R12)                                                                                  | **Accepted.** Condition: amend mandatory-ticket-fields to align the third-party create with the internal rule (done: its R6)                                                             |
| Q-4  | Which verb does a source update need, and how is it addressed without our id? | `transition`; by (`workflowId`, the caller's `sourceSystem`, `externalRef` in the body)                                                                   | **Accepted.** No condition                                                                                                                                                               |
| Q-6  | Does an outbound event carry the assignee's email?                            | Yes, as the one listed exception to outbound redaction, to admin-installed endpoints only; never the internal user id                                     | **Accepted.** Condition: name where the record lives, build it first if none exists (done: R12, T21); store the assignee id beside held payloads (done: R14)                             |
| Q-9  | How long is a contract version accepted after the next ships?                 | 12 months, matching a service key's lifetime                                                                                                              | **Accepted.** No condition                                                                                                                                                               |
| Q-10 | How does a product receive events?                                            | One subscription per service, for the work items it created, on #1237                                                                                     | **Accepted as sequencing only.** #1237 is not signed off by this; it needs its own spec, and OQ-5 is answered before Phase 2. Phase 1 (T3 to T6, T20) does not depend on it              |
| Q-11 | What counts as "status and notes" in a given tool?                            | The named connector defines it (#368), within the §I write-back fields                                                                                    | **Accepted.** No condition                                                                                                                                                               |
| Q-13 | May a service make a deciding transition on its own work item?                | No. A service makes only transitions marked service-permitted, off by default; a deciding or unlabelled terminal transition can never be marked (D9, R17) | **Accepted in principle**, final once the safe default is in and C2, D9, R6 and V6 agree (done; the reviewer approved at `5fa19bf5`, and C2 was accepted with Amendment 2 on 2026-12-25) |
| Q-14 | How are inbound updates ordered?                                              | By a source-supplied `sourceRevision`                                                                                                                     | **Accepted.** Condition: say how a webhook or a tool with no integer revision supplies one (done: D5, R13)                                                                               |

## §T Tasks

| id  | task                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | phase | status      | depends                     |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ----------- | --------------------------- |
| T1  | Reviewer decisions recorded 2026-12-24; reviewer approved the fixes at `5fa19bf5`; ADR-012 Amendment 2 placed as Proposed and accepted by the owner 2026-12-25 (#1589, #1590)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | 0     | done        | —                           |
| T2  | `/spec-review` on this spec; fix blockers; status → review                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | 0     | done        | —                           |
| T3  | Source block on create and read; slug transfer and release, with registered services **disabled, never hard-deleted** (no `DELETE` route, #1508), and the D3 precedence rule (slug when the item has a `source_system`, `created_by` when it has none) as the one service access check in every third-party route and the service branch of `hasEntityAccess`, and in the actor guards for a service actor; contract version check; duplicate open ref 409 (R1, R2, R11, V3). The `source_slug` column comes from #1489. Setting it on a new inline service (`POST /api-keys`) and transfer (`POST /api-keys/services/:id/transfer-slug`) are built (PR #1524); T3 adds setting it on an existing service, and release, which has no route yet. Split into PRs A to C ([phase 1 plan](integration-contract-phase1-tasks.md)); PR A (columns, `closed_at`, the V3 index) built 2026-12-26; Slices B–C built on `feat/PLAT-1600-contract-phase1` | 1     | done        | T1, #1473                   |
| T4  | Copied-field list on the workflow, read-only in OpenWind, size caps, redaction (R3, V2)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | 1     | done        | T3                          |
| T5  | Source update by id and by key, revision ordering, counted ignored updates, revision reset, timeline entry (R5, V10)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 1     | done        | T3, T20                     |
| T6  | Isolation tests for every new row and route (R15)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 1     | done        | T3–T5                       |
| T7  | Event emission with per-item sequence over an event subscription (Q-10); envelope and contract tests; held events and their erasure (R4, R9, R14, V5)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | 2     | todo        | T3, T21, #1237              |
| T8  | Decision version and snapshot with redaction and erasure, `SOURCE_CHANGED` on the single and bulk routes and the transition modal, post-decision flag and event (R6, R7, V4)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | 2     | todo        | T5, T7, transition-outcomes |
| T10 | Email → org directory matching on verified email; unmatched-people list and resolution; register entry (R12, V7)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | 2     | todo        | T3, T21                     |
| T20 | `servicePermitted` on transitions, off by default; the 422 save check; 403 for a service (R17, V6). Lifts the service-key `transition` gate that #1473 keeps until this merges (D9)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | 1     | done        | #1473                       |
| T21 | Outbound personal-data register per tenant, readable and exportable by its admin; §6.1 processing category (R12)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | 2     | todo        | T1                          |
| T13 | Connection health screen, status changes, admin notice, note on work items (R14)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | 3     | todo        | T7, T10                     |
| T14 | Generic inbound webhook connection with source slug and field mapping, acting as a service (R13)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | 4     | todo        | T3–T5, T13                  |
| T15 | Inbound email: design and `/security-review` before any spec text. A free-text reply never counts as an approval; an approval goes through a signed confirm link                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | 5     | todo        | T14                         |
| T16 | Sheet or CSV import                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | 6     | todo        | T14                         |
| T17 | `docs/third-party-api-design.md`: the contract, its versions, the events; partner reference kept in step                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | each  | todo        | T3                          |
| T19 | Write-back contract for connectors: the fields, the output check, failure handling (R4). PR 1 (strict `WriteBackPayloadSchema`, `assertWriteBackOutputSchema`, and registration/delivery guards in `@platform/connector-sdk`) built 2026-12-26; #1708 (`assertWriteBackAction`, `deliveryKind: "write_back"`, and `enqueueWriteBackDelivery()` fail-closed worker guard) added 2026-12-27; worker emission wiring, T21 withholding, and named connectors remain blocked on T7 and #368                                                                                                                                                                                                                                                                                                                                                                                                                                                         | 4     | in progress | T7, #368                    |

T9, T11, T12 and T18 moved to the split-out specs. Task ids are kept so earlier references still
resolve.

phase gate: all unit, integration and isolation tests pass before the next phase. Every phase touches
routes, auth or new tables, so every phase gets `/security-review`.

## §B Bugs / Backprop Log

| id  | what failed | root cause | promoted to §V? |
| --- | ----------- | ---------- | --------------- |

---

_spec is source of truth — update as decisions are made_
