# Third-Party API — Canonical Design

> Behavioral detail for OpenWind's public/partner-facing ticket API. ADR-012 records the
> accepted decision (dual-identity auth, action-scopes, presigned attachment uploads); this
> file is the living reference for what's actually shipped, endpoint by endpoint. Each
> endpoint links to the spec that governs it — read the spec for full §R/§V detail, this file
> is the index + cross-cutting rules that apply to all of them.

status: living
created: 2026-08-30
updated: 2026-08-31

---

## Cross-cutting rules (apply to every route below)

- **Dual-identity auth**: an API key (`Authorization: Bearer sk_live_...`) identifies the
  tenant + grants scopes; `X-Acting-Person-Token` (a short-lived Zitadel/OIDC token) identifies
  the human the key is acting on behalf of. Both are required on every route unless noted.
  See ADR-012 and `packages/auth`.
- **Partner contact**: a partner key's `applicationContactEmail` should be a role or group
  mailbox. It is not in user data exports, and user erasure redacts one equal to the erased
  member's address on every key of the tenant, revoked ones included (#1561; runbook
  `docs/runbooks/service-api-keys.md`).
- **Service keys (`key_kind = 'service'`, #1473)**: machine/service callers linked to a
  tenant-scoped `registered_services` row authenticate with their API key _without_
  `X-Acting-Person-Token` (sending one is rejected with `401`). Service keys allow only the
  ticket action verbs (no delete), carry no `oidcClientId` / `externalIssuer` / `externalOrgId`,
  use a 365-day lifetime (`API_KEY_SERVICE_TTL_DAYS` in `@platform/auth`; partner keys use
  `API_KEY_PARTNER_TTL_DAYS = 90`), resolve caller identity `service:<id>`, skip the
  per-`(key, person)` rate-limit tier while keeping per-tenant and per-key limits, and never
  receive notifications (`notification-recipients.ts` excludes `service:*`).
  - **Minting (PR 2, #1508)**: `POST /api-keys` mints service keys for an
    existing active `serviceId` or inline registration (`serviceName`, `serviceContactEmail`,
    optional `sourceSlug`, writing a `registered_service` `created` audit entry).
  - **Transitions by a service (`servicePermitted`, integration contract T20 / D9)**: each workflow
    transition has a `servicePermitted` flag, off by default. A service key may hold
    `entity:ticket:transition` (mint, rotate and emergency rotate accept it), but
    `POST /api/v1/tickets/:id/transitions` lets a `service:<id>` caller make only a flagged
    transition; any other returns `403 TRANSITION_FORBIDDEN`. A person, including one acting through
    a partner key, is unaffected. A transition into a final (terminal) state can never be flagged:
    transition create and update, adding or marking a state terminal, and the canvas save all return
    `422 SERVICE_PERMITTED_TERMINAL` naming each offending transition, and the engine also refuses a
    service at run time (`403 TRANSITION_FORBIDDEN`) on any transition whose target is a final step. A workflow admin sets the flag
    through the API or the switch in the workflow editor; changes are audited as
    `workflow.transition_service_permitted_updated`, and module packs cannot set it (the pack lint
    refuses any pack SQL that names `service_permitted`).
  - **Source block (integration contract T3, #1600; Slices A–C)**: every work item has the columns
    `source_system`, `external_ref`, `source_url`, `source_version`, `source_revision` and
    `source_updated_at` (migration `0192`), all empty on a work item with no source.
    `POST /api/v1/tickets` supports `contractVersion: 1` (12-month acceptance window after a future
    version ships; unsupported versions return `422 CONTRACT_VERSION_UNSUPPORTED`). Service keys must
    have a `source_slug` and send a `source` block (`422 SOURCE_NOT_REGISTERED` if no slug or if sent
    by a partner key; `422` naming `sourceSystem` on mismatch). Duplicate open references return
    `409 SOURCE_REF_OPEN` with `existingId` scoped strictly to the caller's own `(tenant, workflow,
source_system, external_ref)`.
    **Visibility (Option C):** `externalRef` and `sourceUrl` are returned only to tenant `admin`
    and the owning `service:<id>` caller; they are omitted for internal `agent` and `customer`
    roles and non-owning partner keys.
    **Slug lifecycle & D3 access precedence:** `PATCH /api-keys/services/:id` can set `sourceSlug`
    when currently empty (`409 SOURCE_SLUG_TAKEN` on collision). `POST /api-keys/services/:id/release-slug`
    releases a slug only when zero open, non-deleted work items exist. Transfers stamp
    `source_slug_transferred_at` (migration `0197`); items with `closed_at <= source_slug_transferred_at`
    are read-only to the successor (`403 SOURCE_TRANSFERRED_READ_ONLY` on transitions and by-id source
    updates, skipped on by-key updates). All third-party routes, `hasEntityAccess`,
    `hasTransitionAccess`, and service actor guards (`actor_is_creator` / `actor_not_creator`) use
    one D3 check: slug equality when `source_system` is set, `created_by` otherwise.
    The database holds at most one open, not deleted, work item per (tenant, workflow, `source_system`,
    `external_ref`). "Open" is the work item's own `closed_at`, which a trigger keeps on every state
    write and when a step's final flag changes. A transition, step edit or state write that would reopen
    a second open item for a pair returns `409 SOURCE_REF_OPEN` and changes nothing. The bulk state route
    moves its items in one write, so one colliding item refuses the whole batch with that 409, which does
    not name the item; restoring an archived item whose pair has another open item is refused the same
    way. Items already closed when `0192` ran have `closed_at` set to their last `updated_at`: an
    approximate close time, not an exact one, for anything closed before 2026-12-26.
  - **Copied fields (integration contract T4, #1601)**: workflows declare `copied_fields` (migration
    `0198`, editable by human tenant admins via `PATCH /workflows/:id`, validated against
    `entity_fields`, audited). `summary` on create and source update accepts only declared keys,
    capped at 4000 serialized characters per value and 16 KB total UTF-8 bytes. Copied fields are
    read-only in OpenWind: internal API/UI writes and `set_field` automation actions are rejected
    with `VALIDATION_ERROR` (`COPIED_FIELD_READ_ONLY`). `pii`/`financial` copied fields are redacted
    on every third-party response.
  - **Source updates (integration contract T5, #1602)**: `PUT /api/v1/tickets/:id/source` and
    `POST /api/v1/workflows/:workflowId/source-updates` (`externalRef` in body, never path;
    requires `entity:ticket:transition`). Higher `sourceRevision` applies and writes a timeline
    entry attributed to `service:<id>`. Lower or equal-with-same-version returns
    `{ applied: false, reason: "older_revision" | "same_revision" }` and increments
    `ignored_source_updates_count` (migration `0199`). Same revision with different `sourceVersion`
    returns `409 SOURCE_REVISION_CONFLICT` and increments `revision_conflict_count`. Human tenant
    admins can reset a runaway revision to `1` via `POST /entities/:id/reset-source-revision` (audited).
  - **Third-party caller behavior**: `POST /api/v1/tickets` requires `Idempotency-Key` for
    service callers (`400 IDEMPOTENCY_KEY_REQUIRED`, ADR-012 S8); `POST /api/v1/tickets/:id/comments`
    skips mention resolution/auto-grant for service callers (S6).
  - **Registered services admin routes (disable-only, #1508 / D3)**: `GET /api-keys/services`
    (capped at 200 rows), `PATCH /api-keys/services/:id` (rename, contact email, disable; no
    `DELETE` route so slugs stay reserved), and `POST /api-keys/services/:id/transfer-slug`
    (atomic row-locked transfer disabling the source, clearing its `source_slug`, and assigning
    it to the active successor). All mutations refuse `apikey:` callers with `403 FORBIDDEN`.
  - **PR 3 remaining**: audit `actor_type = 'service'`, expiry notice, and runbook documenting
    `contactEmail` as a role or group mailbox (ADR-012 Amendment 1 S7).
- **Scopes**: each route requires one `entity:ticket:<verb>` scope, enforced by
  `requireTicketScope(verb)` (`apps/api/src/routes/third-party/require-ticket-scope.ts`), which
  also does rate-limit checks and misuse-alert recording (ADR-013).
- **Existence-oracle convention**: a resource that doesn't exist and one the acting person has
  no access to return the _identical_ 404 body — never a distinguishable 403. This applies to
  cross-tenant IDs, soft-deleted rows, and access-denied rows alike (security.md).
- **PII/financial redaction**: any field tagged `sensitivity: pii` or `sensitivity: financial`
  on `entity_fields` is replaced with `"[REDACTED]"` in every third-party entity instance response (GET /tickets/:id, GET /tickets once shipped).
  (`apps/api/src/lib/redact-entity-fields.ts`, `packages/workflow-engine/src/redact.ts`).
- **Internal-field stripping**: the `__accessUsers` ACL bookkeeping object (written by
  `@mention`-grant resolution) is never included in any third-party response, regardless of
  redaction rules — it's not a `sensitivity`-tagged field, so it needs its own strip step
  (`apps/api/src/lib/strip-internal-fields.ts`).
- **Rate limiting**: 3-tier (per-tenant / per-key / per-key-and-person), see ADR-013.
- **Response envelope**: `{ data: T }` on success, `{ error, message, fields? }` on error —
  same convention as the internal API (code-style.md).

---

## Endpoints

| Method & path                                | Spec                                                                                                                                                       | Notes                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /workflows`                             | [phase-b-core-ticket-api](specs/third-party-api-phase-b-core-ticket-api.md)                                                                                | Lists workflows visible to the tenant. Limit/offset pagination.                                                                                                                                                                                                                                                                                        |
| `GET /workflows/:workflowId/fields`          | [workflow-fields-schema](specs/third-party-api-workflow-fields-schema.md)                                                                                  | Schema-discovery endpoint — field name/type/required/config, so partners can render a create-ticket form without 422 trial-and-error. Tenant-wide visibility, no per-ticket access check. `workflowId` must be a UUID; a non-UUID segment 404s (existence-oracle), same as a genuinely unknown workflow.                                               |
| `GET /workflows/:workflowId/tickets`         | [list-my-tickets](specs/third-party-api-list-my-tickets.md)                                                                                                | Mirrors the internal records-page access model: creator OR assignee OR recognized `__accessUsers` grant, unless the acting person is the workflow's admin (full visibility). Cursor pagination (`MAX_PAGE_SIZE`/`DEFAULT_PAGE_SIZE`, `packages/entity-engine`). List/get parity: a ticket only appears here if `GET /tickets/:id` would also allow it. |
| `POST /tickets`                              | [phase-b-core-ticket-api](specs/third-party-api-phase-b-core-ticket-api.md)                                                                                | Create a ticket. Idempotency-key support (TOCTOU-safe).                                                                                                                                                                                                                                                                                                |
| `GET /tickets/:id`                           | [phase-b-core-ticket-api](specs/third-party-api-phase-b-core-ticket-api.md)                                                                                | Access-list gated via `hasEntityAccess` (stricter than list's key-existence check — validates the `__accessUsers` grant's `level`).                                                                                                                                                                                                                    |
| `POST /tickets/:id/children`                 | [phase-b-core-ticket-api](specs/third-party-api-phase-b-core-ticket-api.md)                                                                                | Sub-ticket creation, 1-level nesting cap. Child inherits parent's `__accessUsers` grants.                                                                                                                                                                                                                                                              |
| `POST /tickets/:id/comments`                 | [phase-b-core-ticket-api](specs/third-party-api-phase-b-core-ticket-api.md)                                                                                |                                                                                                                                                                                                                                                                                                                                                        |
| `POST /tickets/:id/transitions`              | [phase-e-status-transitions](specs/third-party-api-phase-e-status-transitions.md), [transition-role-mapping](specs/third-party-transition-role-mapping.md) | Acting-person role mapping for transition guards.                                                                                                                                                                                                                                                                                                      |
| `PUT /tickets/:id/source`                    | [integration-contract](specs/integration-contract.md)                                                                                                      | Update a source-linked work item's `sourceVersion`, `sourceRevision`, and declared copied `summary` fields. Requires `entity:ticket:transition`.                                                                                                                                                                                                       |
| `POST /workflows/:workflowId/source-updates` | [integration-contract](specs/integration-contract.md)                                                                                                      | Same as above, addressed by (`workflowId`, caller's `sourceSlug`, `externalRef` in body). Open item first, else most recently closed non-transferred item, else 404.                                                                                                                                                                                   |
| `POST /attachments/presign`                  | [phase-d-attachments](specs/third-party-api-phase-d-attachments.md)                                                                                        | Presigned upload URL — see `packages/files`.                                                                                                                                                                                                                                                                                                           |
| `PUT /attachments/:id/upload`                | [phase-d-attachments](specs/third-party-api-phase-d-attachments.md)                                                                                        | Upload the file bytes to the presigned URL from `POST /attachments/presign`.                                                                                                                                                                                                                                                                           |
| `GET /attachments/:id/download`              | [phase-d-attachments](specs/third-party-api-phase-d-attachments.md)                                                                                        | Presigned download URL, tenant-ownership validated before signing.                                                                                                                                                                                                                                                                                     |
| `PUT /event-subscription`                    | [event-subscriptions](specs/event-subscriptions.md)                                                                                                        | Service-key only (`entity:ticket:read`). Create or replace the service's single subscription; URL or personal-data event changes enter `pending_approval` until a tenant admin approves.                                                                                                                                                               |
| `GET /event-subscription`                    | [event-subscriptions](specs/event-subscriptions.md)                                                                                                        | Service-key only (`entity:ticket:read`). Read the service's subscription and status (never the signing secret).                                                                                                                                                                                                                                        |
| `DELETE /event-subscription`                 | [event-subscriptions](specs/event-subscriptions.md)                                                                                                        | Service-key only (`entity:ticket:read`). Delete the service's subscription; returns `403 SUBSCRIPTION_DISABLED_BY_ADMIN` if disabled by an admin.                                                                                                                                                                                                      |
| `POST /event-subscription/rotate-secret`     | [event-subscriptions](specs/event-subscriptions.md)                                                                                                        | Service-key only (`entity:ticket:read`). Rotate signing secret; returns the new secret once and keeps the previous secret valid for 24 h (`t=<unix>,v1=<new>,v1=<old>`).                                                                                                                                                                               |

### Event subscriptions (webhooks, #1237)

- **Catalogue (v1)**: `work_item.created`, `work_item.assigned`, `work_item.transitioned`,
  `work_item.sla_breached` (`subscription.test` for admin `/test` only).
- **Envelope & headers**: `X-OpenWind-Delivery-Id: <uuid>`, `X-OpenWind-Signature: t=<unix>,v1=<hex>[,v1=<hex>]`
  (HMAC-SHA256 over `` `${deliveryId}.${t}.${rawBody}` ``; second `v1` during 24 h rotation),
  `User-Agent: OpenWind-Webhooks/1`. Envelope `<= 64 KB` with `version: 1`, `deliveryId`,
  `eventType`, `tenantId`, `subscriptionId`, `timestamp`, and `data` (`contractVersion: 1`,
  `sequence`, `occurredAt`, `workItem`, `source`, `event`).
- **Receiver rules**: verify `t` within `+-5 min`, verify `v1` with `verifyOutboundSignature`,
  deduplicate on `X-OpenWind-Delivery-Id`, and apply events per work item only when
  `sequence > lastApplied`.
- **Note on partner reference**: `work docs/OW/API exposur/third-party-api-reference.md` lives
  outside this repository; update it with the `/event-subscription` endpoints and envelope/signature
  rules above in sync with this file.

Key management (`api_keys` lifecycle — creation, rotation, soft-revoke, scopes) is covered by
[phase-a-key-management](specs/third-party-api-phase-a-key-management.md) and ADR-008; access
logging by [phase-f-access-logs](specs/third-party-api-phase-f-access-logs.md); general
hardening (misuse alerts, idempotency, rate-limit tuning) by
[phase-g-hardening](specs/third-party-api-phase-g-hardening.md).

The partner-facing reference doc (payload/response examples, golden-path walkthrough) lives
outside this repo at `work docs/OW/API exposur/third-party-api-reference.md` and is kept in
sync with this file whenever an endpoint is added or changed.

## Non-API alternative: hosted ticket-create handoff

Not every integration is an API integration. [hosted-ticket-create-handoff](specs/hosted-ticket-create-handoff.md)
covers a separate, non-API path: a partner sends their end user (who has a real OpenWind login —
NOT the acting-person/dual-identity model above) to `apps/admin-ui`'s own login/create page with
`workflowId`/`entityTypeId`/prefill data as query params, and OpenWind handles auth, form
rendering, and attachment upload UX itself. No new API route, no redirect back to the partner —
see the spec's §V invariants for why. Partner-facing walkthrough: reference doc §6.1a.

**As of 2026-09-02, this entry URL requires one more param: `appClientId`** — the partner's own
registered `oidcClientId` (the same value from their `api_keys` registration, same identifier
used to authenticate the direct-API path above). Without a valid, active, non-revoked one, ticket
creation through this flow is rejected outright — see
[third-party-api-origin-tagging](specs/third-party-api-origin-tagging.md) for why: every ticket
created through either path now carries a visible tag naming the application and performing
person, and this is the piece of data the handoff flow was missing to support that.

---

_This file is the canonical behavioral index referenced by CLAUDE.md and ADR-012 — update it
in the same PR as any third-party route change._
