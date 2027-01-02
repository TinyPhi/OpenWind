# Event subscriptions

> A registered URL in one tenant receives a signed, ordered stream of that tenant's work-item events.
> Registered by a tenant admin, or by a service key for the work items its service created. ADR-010
> Decision 3, build #1237.

status: approved
created: 2026-12-25
updated: 2026-12-26
issue: #1597 (spec for #1237; part of #1505). OQ-5: #1598. Owner of the spec: PrabhuVijit; reviewer: abmish

---

## §G Goal

ADR-010 Decision 3 decided an `event_subscriptions` table on ADR-009's outbound delivery
infrastructure, and [ADR-012 Amendment 2](../decisions/ADR-012-third-party-api-ticket-access.md) C7
("Amendment 2 (2026-12-25): the integration contract", accepted 2026-12-25, placed by #1614) lets a service
key register one of them. Nothing is built. This spec says what the build must do.

Done means:

- A tenant admin registers a URL and a set of event types; the URL then receives every matching
  work-item event in that tenant, signed, at least once, with a per-work-item `sequence`.
- A service key registers one subscription for its service. It receives events only for the work
  items its service reaches under ADR-012 S5 and Amendment 2 C1, and only after a tenant admin
  approves the URL.
- A failing or disabled subscription holds its events for 7 days and loses none silently.
- Erasure and tenant purge reach every stored payload; isolation tests cover every new row and route.
- Every rule names what a test observes.

The integration contract's T7 (`docs/specs/integration-contract.md`) emits its `work_item.*` events
over this mechanism. This spec owns the mechanism: table, registration, envelope, sequence, signing,
delivery, held events, erasure, egress and limits. The contract owns what each event's `event` body
carries.

> **Approved as a spec only (owner, 2026-12-25). It is not a sign-off to build #1237.** Building waits for the
> human 3A scope call and the integration contract's Phase 2 decision (Q-7).

**This spec does not start the build.** #1237 is parked until a human decides a consumer needs it
and signs off 3A work (CLAUDE.md; abmish, #1237 comment 2026-12-07). ADR-010 OQ-5 is answered before
the contract's Phase 2 (contract Q-10); the owner decided it on 2026-12-25 (Q-1 below).

### Code facts this spec rests on (checked 2026-12-25)

| fact                                                                                                                                                                                                                                                                                                                                                   | where                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| No `event_subscriptions` table, route or worker exists                                                                                                                                                                                                                                                                                                 | `packages/db/src/schema`, `apps/worker/src`                                                |
| Signing is HMAC-SHA256 over `` `${deliveryId}.${timestamp}.${rawBody}` ``, header `X-OpenWind-Signature: t=<unix>,v1=<hex>`, plus `X-OpenWind-Delivery-Id`. The delivery id is inside the signed text (it closed a replay-relabel bypass found in #364's review). ADR-010's "`timestamp + body`" and the worker's own header comment are older wording | `packages/connector-sdk/src/outbound-envelope.ts` (`signOutboundPayload`)                  |
| Envelope: `version` (1), `deliveryId`, `eventType`, `tenantId`, `connectorId`, `timestamp` (send time of the attempt), `data`                                                                                                                                                                                                                          | `buildOutboundEnvelope`, same file                                                         |
| Connector outbound: 12 attempts, exponential from 45 s, so 11 waits, ≈ 25.6 h in total (it was 11 attempts, ≈ 12.8 h, until #1635 fixed #1626); 15 s timeout per attempt                                                                                                                                                                               | `apps/worker/src/queues.ts` (`connectorOutboundQueue`), `connector-outbound-worker.ts`     |
| Per attempt the worker re-checks: tenant active, kill switch (`connector_credentials.disabled_at`, fail closed on a missing row), SSRF (`assertEgressAllowed`), then pins the TCP connection to the validated IP with `node:http(s).request`                                                                                                           | `apps/worker/src/connector-outbound-worker.ts`                                             |
| One row per attempt in `connector_delivery_attempts` (pending, success, failed, exhausted); an exhausted delivery also writes `dead_letter_events` with the redacted payload                                                                                                                                                                           | same, and migration `0057_connector_delivery_attempts.sql`                                 |
| The connector job carries the payload in its BullMQ job data                                                                                                                                                                                                                                                                                           | `ConnectorOutboundJobData.payload`                                                         |
| Two SSRF guards: `assertEgressAllowed` (connector-sdk; ports 80, 443, 8080, 8443; no operator CIDRs) and `validateWebhookUrl` (automation-engine; operator `SSRF_BLOCK_CIDRS`). Both fail closed and return the IP to pin                                                                                                                              | `packages/connector-sdk/src/ssrf-guard.ts`, `packages/automation-engine/src/ssrf-guard.ts` |
| The automation `webhook` action is one request per rule firing: SSRF-checked and pinned, 10 s default timeout (30 s max), no signature, no retry, no attempt record                                                                                                                                                                                    | `packages/automation-engine/src/actions/webhook.ts`                                        |
| The outbox has two consumers today, each with its own marker: the outbox poller claims an allowlist of event types and sets `delivered_at` once the row's job is queued; the notification poller claims its own list and sets `notified_delivered_at`. The retention sweep deletes a row once every poller that claims its type has set its marker     | `apps/worker/src/outbox-poller.ts`, `notification-poller.ts`, `retention-sweep.ts`         |
| `registered_services` has `source_slug` and `status` (`active`, `disabled`)                                                                                                                                                                                                                                                                            | `packages/db/src/schema/platform.ts`                                                       |
| Every tenant table must be in `PURGED_TENANT_TABLES` or `ERASURE_EXEMPT_TABLES`, checked by the purge and erasure coverage tests                                                                                                                                                                                                                       | `apps/worker/src/tenant-purge.ts`                                                          |

## §C Constraints

| constraint    | value                                                                                                                                                                                                                                                                                                                              |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| tenancy       | every row tenant-scoped: RLS policy on `app.tenant_id`, `app_user` grants, an explicit `tenant_id` filter in every query (ADR-001, `.claude/rules/security.md`). Cross-tenant event visibility is out of scope (ADR-010 Deferred Decisions)                                                                                        |
| who registers | a tenant admin (internal API, `admin` role), or a service key for its own service (third-party API `/api/v1`, ADR-012 Amendment 1). A partner key acting with a person does not register in v1 (Q-5)                                                                                                                               |
| filter        | event types (ADR-010 OQ-3, resolved 2026-08-05), and on an admin subscription an optional list of workflows as a scope, which the owner reads as consistent with OQ-3 (Q-2)                                                                                                                                                        |
| delivery      | its own BullMQ queue, not `outbox_events` and not `connector-outbound` (ADR-010 Decision 3); the ADR-009 Decision 9 retry tail, signing, delivery id, versioned envelope, per-attempt SSRF check and attempt record; the ADR-009 Decision 11 non-destructive kill switch                                                           |
| payload       | an explicit field allowlist (ADR-009 Decision 10). The only personal data is the assignee's email in assignment events (Amendment 2 C5), which needs the tenant's outbound personal-data register (contract T21) to exist                                                                                                          |
| secrets       | the signing secret is generated by the platform, shown once, stored as OpenBao Transit ciphertext through `@platform/secrets` (ADR-023)                                                                                                                                                                                            |
| retention     | ADR-015: a tenant purge deletes every row; a user erasure scrubs the person from every undelivered payload. Held events live at most 7 days (contract R14). Delivery metadata and attempts are kept 30 days (ADR-009 Decision 9's 30-day delivery log)                                                                             |
| write cost    | a sequence is assigned to every published event in every tenant, subscribed or not (R5): one more row write per create, assign and transition, inside the producer's transaction. A bulk state change on 1,000 items is 1,000 more writes. Accepted so a later subscription continues an item's numbering; ES4 measures it         |
| module layer  | none: platform feature, no `modules/` change (ADR-004)                                                                                                                                                                                                                                                                             |
| out of scope  | cross-tenant or platform-level subscribers (ADR-010 Tier 2); field- or entity-type-level filtering (OQ-3); a redrive UI; partner self-registration (Q-5); custom request headers; a combined cap across the three outbound paths (Q-1); which fields each `work_item.*` event carries (the contract's §I); parallel approval (#65) |

## §I Interfaces

### Tables

All four carry `-- analytics: excluded (...)` in their migration and get no `analytics_user` grant.

**`event_subscriptions`**, `-- analytics: excluded (integration config: endpoint URL and signing-secret ciphertext; not reporting data)`

| column                                                    | notes                                                                                                                                    |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `id`, `tenant_id`                                         | uuid; `tenant_id` FK `tenants` on delete cascade                                                                                         |
| `registered_service_id`                                   | nullable FK `registered_services` (same tenant, composite FK on `(tenant_id, id)`). Unique per tenant when set: one per service          |
| `url`                                                     | https URL, ≤ 2048 chars, no user-info part                                                                                               |
| `event_types`                                             | text[], non-empty, each from the public catalogue below                                                                                  |
| `workflow_ids`                                            | uuid[], nullable, admin subscriptions only: when set, only those workflows' work items (Q-2); each must be a workflow of the same tenant |
| `contract_version`                                        | integer, the envelope's `contractVersion` this subscriber reads                                                                          |
| `secret_ciphertext`                                       | current signing secret                                                                                                                   |
| `previous_secret_ciphertext`                              | nullable; still signed with until `previous_secret_expires_at` (24 h after a rotation)                                                   |
| `status`                                                  | `pending_approval`, `active`, `paused` (automatic, R8), `disabled` (kill switch). CHECK constraint                                       |
| `status_reason`, `status_changed_at`, `status_changed_by` | who or what last changed the status                                                                                                      |
| `approved_by`, `approved_at`                              | the tenant admin who approved the current URL                                                                                            |
| `created_by`, `created_at`, `updated_at`                  | a user id or `service:<id>`                                                                                                              |

**`event_subscription_deliveries`** (the delivery store; held events are rows here), `-- analytics: excluded (outbound payloads hold personal data: assignee email)`

| column                                                  | notes                                                                                                                                                                                                                     |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`, `tenant_id`, `subscription_id`                    | FK to the subscription, on delete cascade                                                                                                                                                                                 |
| `delivery_id`                                           | uuid, unique; the `webhook-id`, stable across retries                                                                                                                                                                     |
| `event_type`, `work_item_id`, `sequence`, `occurred_at` | as sent                                                                                                                                                                                                                   |
| `data`                                                  | jsonb, the envelope's `data`; set to null once delivered, or 7 days after `occurred_at`                                                                                                                                   |
| `subject_user_ids`                                      | text[] (user ids are text, as `entity_instances.assigned_to`), users whose personal data is in `data` (the assignee; evidence authors once evidence-on-close lands). Never sent. Lets erasure find the row (contract R14) |
| `status`                                                | `held`, `queued`, `delivered`, `exhausted`, `dropped`                                                                                                                                                                     |
| `delivered_at`, `created_at`                            |                                                                                                                                                                                                                           |

**`event_subscription_attempts`**, `-- analytics: excluded (delivery log: endpoint errors and latency)`: `id`, `tenant_id`,
`delivery_row_id` (FK, cascade), `attempt_number`, `status` (`pending`, `success`, `failed`,
`exhausted`), `http_status`, `latency_ms`, `error_category` (`timeout`, `http_status`, `network`,
`egress_blocked`, `tls`), `error` (≤ 500 chars, log detail only, never the response body),
`next_retry_at`, `created_at`. The shape of `connector_delivery_attempts`, kept apart because that
table's `connector_id` points at the connector catalogue.

**Change to `outbox_events`** (existing table): a nullable `subscriptions_fanned_out_at` timestamp, a third
marker beside `delivered_at` (automations) and `notified_delivered_at` (notifications), which stay as they are. Fan-out sets it in the same transaction
that writes the event's delivery rows; a row with it empty is picked up again. A partial index on rows where
it is empty keeps the scan cheap. Outbox retention keeps its existing condition (every poller that claims the row's type has set its marker) and also requires this marker.
Fan-out sets the marker on **every** row it handles, whether or not any subscription matched (a tenant
with no subscriptions has its rows marked as soon as fan-out sees them), and the migration that adds the
column sets it on every existing row, so the index starts empty and history is never fanned out.

A second nullable column, `work_item_sequence` bigint (migration 0203), holds the event's number (R5). The
`outbox_events_assign_sequence` trigger sets it on insert, for the five outbox types in the catalogue below, whether or
not the entity has a workflow (a number on an unpublished event is only a gap). Fan-out copies it to the delivery rows
and never assigns one itself. It is empty on rows written before that migration, which are not published.

**`work_item_event_sequences`**, `-- analytics: excluded (delivery bookkeeping)`: `tenant_id`, `work_item_id` (PK together),
`last_sequence` bigint.

### Public event catalogue (v1)

Internal outbox names are not part of the contract; subscribers see only these.

| public `eventType`       | from outbox event                             | notes                                                     |
| ------------------------ | --------------------------------------------- | --------------------------------------------------------- |
| `work_item.created`      | `entity.created` on an entity with a workflow |                                                           |
| `work_item.assigned`     | `entity.assigned`, `entity.unassigned`        | unassigned is `assignee: null`                            |
| `work_item.transitioned` | `workflow.transitioned`                       |                                                           |
| `work_item.sla_breached` | `workflow.sla_breached`                       |                                                           |
| `subscription.test`      | none; sent by the test route                  | `sequence` 0, `workItem` null; never stored past delivery |

`entity.updated` and `entity.due_date_overdue` are not published in v1. New types are additive
(contract D6); the contract's `work_item.source_changed_after_decision` joins with its T8.

### Envelope

The ADR-009 envelope with `subscriptionId` where the connector envelope has `connectorId`:

```json
{
  "version": 1,
  "deliveryId": "uuid",
  "eventType": "work_item.transitioned",
  "tenantId": "uuid",
  "subscriptionId": "uuid",
  "timestamp": "2026-12-25T10:15:03Z",
  "data": {
    "contractVersion": 1,
    "sequence": 7,
    "occurredAt": "2026-12-25T10:15:00Z",
    "workItem": {
      "id": "uuid",
      "workflowId": "uuid",
      "state": "string",
      "dueDate": "ISO 8601"
    },
    "source": null,
    "event": {}
  }
}
```

`source` is the contract's source block when the work item has one, else null. `event` is defined
per type by the contract's §I. Envelope ≤ 64 KB serialised.

Headers: `Content-Type: application/json`, `User-Agent: OpenWind-Webhooks/1`,
and the three [Standard Webhooks](https://www.standardwebhooks.com/) headers (#1740): `webhook-id` (the
delivery id), `webhook-timestamp` (unix seconds) and `webhook-signature: v1,<base64>`, with a second
` v1,<base64>` during the 24 h after a secret rotation, signed with the previous secret. The signed text is
`` `${webhook-id}.${webhook-timestamp}.${rawBody}` ``, as `signWebhookRequest` computes it. Secrets are
`whsec_` plus base64 of 32 random bytes.

### Routes

Internal (session auth, `requireRole("admin")`, tenant from the session):

| route                                       | does                                                                               |
| ------------------------------------------- | ---------------------------------------------------------------------------------- |
| `POST /api/event-subscriptions`             | create; optional `registeredServiceId`; returns the secret once; 201               |
| `GET /api/event-subscriptions`, `GET …/:id` | list, read (never the secret)                                                      |
| `PATCH …/:id`                               | URL, event types, contract version                                                 |
| `DELETE …/:id`                              | delete with its deliveries; 204                                                    |
| `POST …/:id/approve`                        | approve a service-registered URL (R3); needs the `expectedUpdatedAt` the admin saw |
| `POST …/:id/disable`, `POST …/:id/enable`   | kill switch (R7); enable also resumes a paused one                                 |
| `POST …/:id/rotate-secret`                  | new secret, shown once; previous one signs for 24 h                                |
| `POST …/:id/test`                           | queue one `subscription.test` delivery                                             |
| `GET …/:id/deliveries`                      | deliveries with their attempts, newest first; `data` is never returned             |

Third-party (service key only, `entity:ticket:read` scope; one subscription, so no id in the path):

| route                                           | does                                                                            |
| ----------------------------------------------- | ------------------------------------------------------------------------------- |
| `PUT /api/v1/event-subscription`                | create or replace the service's subscription; 201 or 200; secret once on create |
| `GET /api/v1/event-subscription`                | read it, with status                                                            |
| `DELETE /api/v1/event-subscription`             | delete it; 204                                                                  |
| `POST /api/v1/event-subscription/rotate-secret` | as the admin route                                                              |

Errors (added to `apps/api/src/middleware/error-handler.ts`): 422 `SUBSCRIPTION_URL_BLOCKED`, 422
`EVENT_TYPE_UNKNOWN`, 422 `CONTRACT_VERSION_UNSUPPORTED` (contract D6), 409
`SUBSCRIPTION_LIMIT_REACHED`, 403 `SUBSCRIPTION_DISABLED_BY_ADMIN`. A subscription of another tenant
is 404.

## §R Requirements

R1: Subscriptions are tenant-scoped rows that only their own tenant can see.
✓ Each of the four tables has RLS enabled and a tenant policy; with tenant A's context set, a select,
update or delete of tenant B's rows affects nothing (isolation suite).
✓ Every engine query on them filters `tenant_id` explicitly as well.
✓ Each migration carries its `-- analytics: excluded (…)` line, and `analytics_user` has no grant on them.
✓ All four tables are in `PURGED_TENANT_TABLES`; the purge coverage test passes, and a purge leaves
no row of the purged tenant in them.

R2: A tenant admin registers a subscription.
✓ An admin's create with an https URL that passes the egress check (R10) and known event types
returns 201 with the secret; a later read never contains it. Status is `active`.
✓ A non-admin gets 403; an unknown event type gets 422 `EVENT_TYPE_UNKNOWN`; an unsupported
contract version gets 422 `CONTRACT_VERSION_UNSUPPORTED`.
✓ An admin subscription with no `registeredServiceId` receives matching events for every work item
in the tenant; one with a workflow list receives only those workflows' items (Q-2). A workflow id of
another tenant, or one that does not exist, returns 422 and stores nothing, on create and on every update
(`PATCH`) that sets the list. A workflow deleted later stays in the list and matches nothing; the
subscription's read shows it as a deleted workflow so an admin can remove it.
✓ An admin may create the one subscription of a registered service by naming it; it is then scoped as
in R3. A second one for the same service returns 409 `SUBSCRIPTION_LIMIT_REACHED`.
✓ A tenant has at most 10 subscriptions without a registered service (a fixed limit in code); the 11th
returns 409 `SUBSCRIPTION_LIMIT_REACHED` (see Q-1).
✓ An admin's create or update that includes `work_item.assigned`, or an admin's approval of a service's
subscription that includes it (R3), adds an entry to the tenant's outbound personal-data register (contract R12) atomically with the
change; if the entry cannot be written, nothing is stored.
✓ Create, update, approve, disable, enable, rotate and delete each write an `admin_audit_log` entry
naming the actor (user or `service:<id>`) and the subscription id, never the secret or the URL's
query string.

R3: A service key registers one subscription, for what its service reaches, and an admin approves its URL.
✓ `PUT /api/v1/event-subscription` with a service key holding `entity:ticket:read` creates the
service's subscription in status `pending_approval`; a partner key acting with a person gets 403.
✓ A second `PUT` replaces the same row (never a second row). A `PUT` that changes the URL puts it
back into `pending_approval`. So does a `PUT` that adds an event type carrying personal data (today
`work_item.assigned`, Amendment 2 C5): the register entry (R2) is written only when an admin approves it,
so the register records only flows an admin chose. A `PUT` that adds or removes only other event types,
or removes `work_item.assigned`, keeps its status.
✓ A `PUT` that needs a new approval clears `approved_by` and `approved_at`, so disable then enable cannot
send to what no admin approved (#1817).
✓ Approve requires the `updatedAt` the admin saw as `expectedUpdatedAt`; if the subscription has changed
since, it returns 409 `SUBSCRIPTION_APPROVAL_STALE`. Approve, enable and update lock the row, so a change
made at the same moment is neither approved nor overwritten (#1817).
✓ While `pending_approval`, matching events are stored as held (R7) and nothing is sent. A tenant
admin's approve sends them, in order; tenant admins are notified once when a URL awaits approval.
✓ The subscription receives an event only for a work item its service reaches by the Amendment 2 C1
rule (the slug when the item has a `source_system`, `created_by = service:<id>` when it has none),
evaluated when the event is stored **and again before each attempt**. A held or queued event for an
item the service no longer reaches (after a slug transfer) is marked `dropped`, never sent.
✓ A service key of tenant A cannot read, change or delete any subscription but its own service's;
it never sees an admin subscription.
✓ A service cannot enable a subscription an admin disabled: its `PUT` returns 403
`SUBSCRIPTION_DISABLED_BY_ADMIN`. It may delete its own only while no admin has disabled it: a `DELETE`
on an admin-disabled subscription returns the same 403, so the disable and its held events cannot be
undone by deleting and re-creating. Only a tenant admin deletes a disabled subscription.
✓ Any delete of a subscription that still has `held` or `queued` events records their count in the
delete's audit entry and on the connection's health, so they are never lost silently (V7).
✓ A disabled registered service's subscription sends nothing and holds events (R7).

R4: Every matching event is stored once per subscription and delivered at least once.
✓ Each outbox event of a published type (§I) produces exactly one delivery row per matching
subscription, even if the fan-out step runs twice for it (same outbox id → same rows).
✓ The same event to two subscriptions has two different `deliveryId`s and the same `sequence`.
✓ A retry of a delivery reuses its `deliveryId` and its `data` unchanged.
✓ Automations and notifications still receive every outbox event exactly as before (the existing automation
and notification tests pass unchanged), and retention still waits for both of their markers.
✓ An event for an entity with no workflow is not published.
✓ Handing an outbox event to subscriptions is durable: if that step fails or the worker stops, it is
retried, and an outbox event is never marked done for subscriptions until its delivery rows exist. The
automations' and the subscriptions' progress are recorded separately: when automations succeed and the
fan-out fails, the outbox row is still not done for subscriptions, and automations are not delayed by a
slow fan-out.
✓ An outbox row with no matching subscription is still marked done for subscriptions, and rows that
existed before the column was added are marked done by its migration: a tenant with no subscriptions
still has its outbox rows deleted by retention (test), and no event raised before the migration is ever
delivered. A
fan-out that still fails after its retries is recorded where an admin sees it (R12) and logged with
`tenantId` and the outbox id; it is never silently skipped (V7).

R5: Events carry a per-work-item sequence in commit order.
✓ For one work item, successive events have strictly increasing `sequence`, in the order their
changes were committed, including under two concurrent writers (contract R9, V5).
✓ Different work items have independent sequences; gaps are allowed (a subscription filtered by type
sees gaps), repeats and decreases never are.
✓ A change that rolls back produces no event, and no subscriber ever sees a sequence number for it.
✓ A sequence is assigned to every published event, whether or not the tenant has a subscription, so
a subscription registered later continues an item's numbering and never restarts it.

R6: Deliveries are signed and verifiable.
✓ A receiver holding the secret verifies each delivery with a published Standard Webhooks library; a body,
delivery id or timestamp changed by one byte fails verification (#1740).
✓ `webhook-timestamp` is the send time of each attempt, so a retry carries a fresh timestamp and signature.
✓ For 24 h after a rotation, each delivery carries two signatures, one per secret; after that, only
the new one. The rotate response is the only place the new secret appears.
✓ The secret is stored only as Transit ciphertext; no log line, audit entry, error or delivery row
contains it.

R7: A subscription that is not active holds its events for 7 days and loses none silently.
✓ An admin's disable (kill switch) sets `disabled` without deleting the row, the secret or held
events; no attempt is made while disabled, re-checked before each attempt (fail closed on a missing row).
✓ Events raised while a subscription is `pending_approval`, `paused` or `disabled`, or while its
tenant is suspended, are stored as `held`.
✓ On enable or approve, held events are queued in `sequence` order per work item.
✓ A held event older than 7 days (from `occurred_at`) is marked `dropped`, its `data` set to null, and
counted on the connection's health (contract R14); the receiver can re-read the work item.
✓ The platform-wide switch (an env flag read through `@platform/config`, off by default until launch)
holds every subscription's events the same way.

R8: Failed deliveries retry on the ADR-009 tail, and a dead endpoint pauses.
✓ A non-2xx response, a timeout (15 s), a network error or a blocked egress check fails the attempt; a
redirect is not followed and counts as a failure.
✓ A delivery is attempted at most 12 times, on an exponential schedule from 45 s: 11 waits, ≈ 25.6 h from
the first attempt to the last, the Stripe/Svix-class tail ADR-009 Decision 9 asks for. This is the
connector queue's schedule since #1635 (#1626). Each attempt writes one `event_subscription_attempts` row with its status, HTTP status,
latency and error; the last failure marks the delivery `exhausted`.
✓ An exhausted delivery is not copied to `dead_letter_events`: the delivery row is its one terminal
record, so erasure has one place to look.
✓ A subscription with an exhausted delivery and no successful delivery in the last 24 h goes to
`paused`; new events are held (R7), tenant admins are notified once, and `enable` resumes it.
✓ No copy of `data` exists outside the delivery store (not in queue job data, not in a dead-letter
row): an erasure between two attempts is reflected in the next attempt's body.

R9: Erasure and retention reach every stored payload.
✓ Every value in `data` that is personal data about a user is listed by its event type, in the one
category catalog the [outbound personal-data register](outbound-personal-data-register.md) keeps (#1628, its RG3), not in a second list here: today the
assignee's email; when evidence-on-close (#1616) lands, the evidence link's URL and a reference's string
on `work_item.transitioned`, attributed to the user who supplied them. An event type that adds such a
field lists it in the same change, and the delivery row records that user in `subject_user_ids`.
✓ A user erasure removes **every** listed personal-data value attributable to the person from `data` of
every undelivered (`held`, `queued`) or `exhausted` row whose `subject_user_ids` contains them, before
any later attempt, and removes their id from `subject_user_ids`. The event is still delivered, with
each removed value null (an erasure test covers the assignee email and, once #1616 lands, an evidence
link and reference).
✓ A user erasure pseudonymises `created_by`, `approved_by` and `status_changed_by` when they equal the
user's id; a `service:` id is never touched (ADR-012 S10).
✓ The new tables appear in the erasure coverage guard (scrubbed or exempt with a reason).
✓ `data` is null on every delivered row, and on every row 7 days after `occurred_at`.
✓ Delivery and attempt rows older than 30 days are deleted by the retention sweep.
✓ The erasure runbook states that what was delivered cannot be recalled and the receiver holds a copy
(Amendment 2 C5).

R10: Egress is checked at registration and before every attempt.
✓ A URL that is not https, has a user-info part, or exceeds 2048 characters is refused with 422
`SUBSCRIPTION_URL_BLOCKED` at create and update.
✓ A URL whose host resolves to a blocked range, or uses a port the guard refuses, is refused the same
way at create and update, and fails the attempt (R8) at send time, re-resolved on every attempt.
✓ The connection is pinned to the validated IP, with SNI and certificate checked against the original
host name.
✓ The 422 does not say which range or address was blocked; the log does, with `tenantId` and the
subscription id.

R11: Rate limits bound registration and sending.
✓ The admin routes are under the tenant tier (600/min); the third-party routes under the per-key tier
(ADR-012 S8, ADR-013).
✓ `test` is limited to 5 per subscription per hour; the 6th returns 429.
✓ Sending is limited per subscription (default 600 deliveries a minute, set through `@platform/config`).
An attempt over the limit is postponed, never counted as a failed attempt.

R12: Delivery state is visible to an admin.
✓ `GET …/:id/deliveries` lists each delivery's event type, work item, sequence, status and attempts,
and never `data`. An attempt shows its HTTP status and error category, never the raw error text or a
resolved address.
✓ A fan-out failure (R4) is listed for the tenant's admins.
✓ The connection-health inputs the contract's R14 reads (last successful delivery, failed and
exhausted in 24 h, held and dropped counts, status) are queryable per subscription.

R13: Isolation holds on every route.
✓ Tenant A's admin, using tenant B's subscription id on each internal route, gets 404 and changes
nothing.
✓ Tenant A's service key on each third-party route sees and changes only its own service's
subscription.
✓ An event in tenant A is never stored for, or sent to, a subscription of tenant B (fan-out test with
subscriptions in both tenants).
✓ The isolation suite covers the four tables (R1) and these routes in `tests/isolation/`.

## §V Invariants

- V1: A subscription receives events of its own tenant only.
- V2: A service's subscription never receives an event for a work item its service does not reach at
  send time.
- V3: Per work item, `sequence` never repeats for a new event and never decreases (contract V5).
- V4: Every stored payload is reachable by user erasure until it is sent or expires, and by tenant purge always.
- V5: No delivery attempt skips the egress check, and no connection uses an address the check did not return.
- V6: A service-registered URL receives nothing until a tenant admin approved that URL, and no personal-data
  event type until an admin approved that too.
- V7: An event that is not delivered is always visible as held, exhausted or dropped; none disappears.
- V8: The signing secret leaves the platform only in the create and rotate responses.

## §STRIDE Abuse cases

| threat                 | case                                                                                                             | blocked by                                                                                                       |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| spoofing               | an attacker posts fake events to a receiver                                                                      | HMAC with a per-subscription secret, delivery id inside the signed text (R6)                                     |
| spoofing               | a captured delivery is replayed with a new delivery id                                                           | the id is signed; receivers dedupe on it within the `t` window (R6)                                              |
| tampering              | a leaked service key points its subscription at an attacker's URL                                                | a URL change returns to `pending_approval`; admin approval required (R3, V6)                                     |
| information disclosure | a leaked or misbehaving service key widens an approved stream to `work_item.assigned` to receive assignee emails | adding a personal-data event type returns to `pending_approval`; the register entry waits for the admin (R3, V6) |
| tampering              | a URL re-pointed to an internal host after registration (DNS rebinding)                                          | egress check on every attempt, pinned IP (R10, V5)                                                               |
| repudiation            | who registered, approved or disabled a subscription                                                              | audit entries for every change (R2)                                                                              |
| information disclosure | tenant A's events reach tenant B                                                                                 | RLS + explicit filter, fan-out isolation test (R1, R13)                                                          |
| information disclosure | a service gets events for items it did not create, or after a slug transfer                                      | C1 check at store and at send (R3, V2)                                                                           |
| information disclosure | an erased person's email is sent after erasure                                                                   | payload read from the row at each attempt; erasure scrubs rows (R8, R9)                                          |
| information disclosure | the secret leaks through logs or the read API                                                                    | ciphertext only, shown once (R6, V8)                                                                             |
| denial of service      | a dead endpoint fills the queue with retries                                                                     | auto-pause after 24 h, events held not retried (R8); per-subscription send rate (R11)                            |
| denial of service      | an admin creates many subscriptions to amplify every event                                                       | 10 per tenant plus one per service (R2); see Q-1                                                                 |
| elevation of privilege | a partner key registers a tenant-wide subscription                                                               | only admins and service keys register (R3, Q-5)                                                                  |

## Questions

The owner (PrabhuVijit) answered Q-1 to Q-7 on 2026-12-25, choosing the recommended option each time. Q-8
was raised by the PR #1618 review after those answers; the owner answered it on 2026-12-26, again taking
the recommendation. ADR-010 changes are written by
a human.

| id  | question                                                                                                            | recommendation                                                                                                                                                                                                                                                                                                                                                                                           |
| --- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q-1 | ADR-010 OQ-5: is there a combined cap across the automation `webhook` action, connector outbound and subscriptions? | **Decided (owner, 2026-12-25):** no. The 2026-12-23 decision stands, monitoring and react, no combined cap for v1, and OQ-5 is closed. This spec relies on monitoring plus its own per-subscription limits (R2, R8, R11). ADR-010 records OQ-5 as closed (placed 2026-12-26)                                                                                                                             |
| Q-2 | May an admin subscription name a list of workflows, or is that beyond OQ-3's "type-level filtering only"?           | **Answered by the owner (PrabhuVijit), 2026-12-25.** Allow an optional workflow list on an admin subscription; without one it covers every work item in the tenant. A scope, consistent with ADR-010 OQ-3 (§C, §I, R2).                                                                                                                                                                                  |
| Q-3 | Does a service-registered URL need a tenant admin's approval before it receives anything?                           | **Answered by the owner (PrabhuVijit), 2026-12-25.** Yes. A service-registered URL needs a tenant admin's approval before it receives anything (R3).                                                                                                                                                                                                                                                     |
| Q-4 | Which egress guard, and do operators' `SSRF_BLOCK_CIDRS` apply?                                                     | **Answered by the owner (PrabhuVijit), 2026-12-25.** `assertEgressAllowed`, extended with an optional extra-CIDR list fed from `SSRF_BLOCK_CIDRS`. An additive `connector-sdk` change that needs `/security-review` at build; the existing connector-outbound path picks up the operator CIDRs too, a behaviour change for connectors that gets a changelog line.                                        |
| Q-5 | May a partner key (acting with a person) register its own subscription?                                             | **Answered by the owner (PrabhuVijit), 2026-12-25.** Not in v1. An admin can register a subscription on a partner's behalf. Reopen when a partner asks.                                                                                                                                                                                                                                                  |
| Q-6 | Should a failing subscription pause automatically?                                                                  | **Answered by the owner (PrabhuVijit), 2026-12-25.** Yes. Pause after an exhausted delivery and 24 h with no success (R8).                                                                                                                                                                                                                                                                               |
| Q-7 | Is this spec a sign-off to build #1237?                                                                             | **Answered by the owner (PrabhuVijit), 2026-12-25.** No. Signing off this spec is not a sign-off to build #1237. Building waits for the human 3A scope call and the contract's Phase 2 decision (stated at the top).                                                                                                                                                                                     |
| Q-8 | Is `entity:ticket:read` the right scope for a service to register its subscription, or does it need its own verb?   | **Answered by the owner (PrabhuVijit), 2026-12-26.** Keep `read` for v1: the subscription carries only what the service could already read by polling the work items it reaches, and admin approval of the URL and of personal-data types (R3) gates the standing push. A dedicated verb would change ADR-012 Amendment 1 S5's six verbs, so it would be an ADR amendment a human writes; none is needed |

### Q-1 in full: ADR-010 OQ-5

**Where it stands.** ADR-010 Decision 6 flags that one tenant event can fan out through three
independent outbound paths with no combined limit. OQ-5 records an owner decision on 2026-12-23
accepting "monitoring-and-react, no proactive cap for v1", but its status line still reads "Open
(accepted default)" with the trigger "ADR-013 tier assignment is wired and real per-tenant traffic is
observable". #1484's Q-10 asks that OQ-5 be answered before the contract's Phase 2, and #1598 asks a
human to record the answer in the ADR.

**What changes with this spec.** Subscriptions make the third path real. The three paths differ:

| path                       | retries                           | attempt record                | per-path bound today                         |
| -------------------------- | --------------------------------- | ----------------------------- | -------------------------------------------- |
| automation `webhook`       | none                              | none (logs only)              | automation circuit breaker and recursion cap |
| connector outbound         | 12 attempts, ≈ 25.6 h (#1635)     | `connector_delivery_attempts` | one installation per (tenant, connector)     |
| event subscriptions (here) | 12 attempts, ≈ 25.6 h, then pause | `event_subscription_attempts` | R2's counts, R8's pause, R11's send rate     |

**Options.**

- **A. No combined cap; bound each path and measure all three (recommended).** Keep the 2026-12-23
  decision. This spec bounds its own path (one subscription per service, 10 admin subscriptions per
  tenant, a per-subscription send rate, auto-pause). Add one counter per path for attempts and
  outcomes, so "monitoring" has something to watch (a per-path metric without a tenant label, and
  per-tenant counts queryable from the two attempt tables; the automation `webhook` path has only
  logs, which is the gap to accept or close). Reopen when a tenant's outbound attempts across the
  paths, or the outbound queues' lag, pass a threshold the owner sets once traffic exists.
  _For:_ nothing is sized without traffic (ADR-009's precedent), no change to `automation-engine`,
  each path fails on its own. _Against:_ a tenant with many rules, connectors and subscriptions has no
  single ceiling; the bound is the sum of three.
- **B. A combined per-tenant send budget.** One Redis rate key per tenant, checked by all three paths
  before each attempt. _For:_ one ceiling per tenant. _Against:_ the automation `webhook` action cannot
  defer (no retry), so over budget it drops; it couples three packages and changes `automation-engine`
  (mandatory `/security-review`); the number is a guess with no traffic.
- **C. A combined count cap** on webhook rules + connector installations + subscriptions per tenant.
  _For:_ simple and visible at configuration time. _Against:_ a count does not measure load (one busy
  rule outweighs ten idle subscriptions), and it refuses legitimate configurations.

**Owner decision (2026-12-25).** Option A: keep the 2026-12-23 decision (monitoring and react, no combined
cap for v1) and close OQ-5. This spec relies on monitoring plus its per-subscription limits. The owner placed
the status change in ADR-010 on 2026-12-26; the decision is also recorded on #1598.

## §T Tasks

| id   | task                                                                                                                                                                                                                                                                                                                           | phase | status                                                                     | depends                 |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----- | -------------------------------------------------------------------------- | ----------------------- |
| ES1  | `/spec-review`; the owner answers Q-1 to Q-7 and signs the spec off as a spec only (2026-12-25), and Q-8 (2026-12-26)                                                                                                                                                                                                          | 0     | done                                                                       | —                       |
| ES2  | A human signs off the #1237 build (3A scope call). The ADR-010 edits (OQ-5 closed, signing note) were placed on 2026-12-26                                                                                                                                                                                                     | 0     | done                                                                       | ES1                     |
| ES3  | Migration: the four tables, the `outbox_events.subscriptions_fanned_out_at` column, its index and the backfill of existing rows, the retention sweep's third condition, RLS, grants, analytics lines, purge and erasure coverage entries; isolation tests for the tables (R1, R13)                                             | 1     | done                                                                       | ES2                     |
| ES4  | Sequence assigned in the producer transaction for published outbox events, by a trigger on `outbox_events` that covers every writer (R5). Timed on a 1,000-item bulk state change, 2027-01-02, local Postgres 16: median 497 ms without it, 511 ms with it                                                                     | 1     | done                                                                       | ES3                     |
| ES5  | Admin routes, error codes, audit, limits, register entry; route isolation tests (R2, R6, R10, R11, R13)                                                                                                                                                                                                                        | 1     | done                                                                       | ES3, contract T21       |
| ES6  | Service routes, approval, the C1 scope check at store and send; service-route isolation tests (R3, R13)                                                                                                                                                                                                                        | 2     | done                                                                       | ES5, contract T3, #1473 |
| ES7  | Fan-out from the outbox poller on its own marker (automations and notifications unchanged; test: automations succeed, fan-out fails, the row stays not done for subscriptions), its own queue and worker: signing with rotation, pinned delivery, retries, attempts, held events, pause, platform switch (R4, R6–R8, R10, R11) | 2     | in progress (queue/worker/marker done; `work_item.*` emission in T7 #1604) | ES4, ES5                |
| ES8  | Erasure, purge and retention sweep for the new rows; runbook line (R9)                                                                                                                                                                                                                                                         | 2     | done                                                                       | ES7                     |
| ES9  | Delivery list and the health inputs contract R14 reads (R12); the per-path attempt and outcome counter from Q-1's decision, live before the first subscriber                                                                                                                                                                   | 2     | done                                                                       | ES7                     |
| ES10 | `docs/third-party-api-design.md`: subscriptions, the envelope, signature verification, receiver rules (dedupe on delivery id, ±5 min on `t`, order by `sequence`), the catalogue (contract T17)                                                                                                                                | 2     | done                                                                       | ES6                     |

phase gate: all unit, integration and isolation tests pass before the next phase. Every phase touches
tables, routes, auth or outbound egress, so every phase gets `/security-review`.

## §B Bugs / Backprop Log

| id  | what failed | root cause | promoted to §V? |
| --- | ----------- | ---------- | --------------- |

---

_spec is source of truth — update as decisions are made_
