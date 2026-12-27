# Inbound email and signed confirm links (Integration Contract T15)

> An email-only tool can feed work items through the integration contract without weakening approval
> security: free-text replies never approve; approvals use a signed, single-use confirm link behind
> a normal sign-in.

status: draft
created: 2026-12-26
updated: 2026-12-26
issue: #1611 (part of #1505, D12; depends on T14 #1609)
security-review: [inbound-email-security-review-1611.md](../reviews/inbound-email-security-review-1611.md) (completed before this spec text, 2026-12-26)

> **Hard blocker:** Do not start code implementation until **T14 (#1609)** and its upstream chain
> (T3–T6, T21, T7/#1237, T10, T13) are merged, and a human signs off on this spec and its security
> review. Re-run `/security-review` on the implementation PR diff before merge.

---

## §G Goal

Let tenants whose external systems only send email (no API client, no webhook sender) create and
update work items under the same integration contract rules as T14, and let approvers act on an
email notification **only** through a signed, single-use confirm link bound to their signed-in
session and the exact `source_version` they were shown.

## §C Constraints

| constraint         | value                                                                                                                                                                                                                                                                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| prerequisite       | T14 (`#1609`, generic inbound webhook connection), ADR-009 email connector (`#368`) for IMAP polling                                                                                                                                                                                                                                        |
| identity (inbound) | acts as a registered service (`actor_type = 'service'`, `service:<id>`) using that service's `source_slug` (ADR-012 Amendments 1 & 2). Untrusted mail headers never set tenant or `sourceSystem`                                                                                                                                            |
| identity (confirm) | **both** `GET /confirm/:token` and `POST /api/v1/confirm/:token` require a signed-in Zitadel JWT session whose `sub` matches `approval_confirm_tokens.recipient_user_id` and tenant matches `token.tenant_id`, queried inside `withTenantContext(auth.tenantId, ...)` (owner decision 2026-12-26; tightened per PR #1691 review 2026-12-27) |
| approval rule      | **a free-text email reply never counts as an approval or deciding transition**                                                                                                                                                                                                                                                              |
| config & secrets   | credentials in OpenBao Transit (`connector_credentials.secrets`, `@platform/secrets`). Token TTL, byte caps, attachment caps and rate limits read exclusively from `@platform/config` (no `process.env`, no hardcoded secrets)                                                                                                              |
| tenant isolation   | two-layer mandatory: explicit `WHERE tenant_id = ?` + `withTenantContext` (`SET LOCAL ROLE app_user`). Cross-tenant lookups return `404` (confirm) or uniform `401` (webhook)                                                                                                                                                               |
| data protection    | tokens stored as SHA-256 hash only; `pii`/`financial` redaction (ADR-009 Decision 10); attachments routed through `@platform/files` + ClamAV scan; `Referrer-Policy: no-referrer` and `Cache-Control: no-store` on confirm routes                                                                                                           |
| out of scope       | parallel approval (`#65`), Gmail/O365 OAuth IMAP (ADR-009 Decision 4), domain record capture (ADR-031), stale-work check-in email answers (`stale-work-check-in.md` §C)                                                                                                                                                                     |

## §I Interfaces

### Inbound email ingestion

Reuses the ADR-009 webhook gateway (`POST /webhooks/:connectorId/:tenantId`) for signed email-provider
webhooks, or the `#368` IMAP polling worker for basic-auth mailboxes. Both publish to the
dedicated `connector-inbound` BullMQ queue and run through T14's declarative field mapping:

- Sender authentication: **both** the webhook path and IMAP polling **always require verified DKIM +
  SPF + DMARC alignment** (provider-supplied verification results on webhooks, not HMAC alone). An
  admin-configured per-installation sender allow-list is strictly an optional extra restriction on
  top — never a substitute, because the `From` header can be forged. Unauthenticated mail is
  rejected/quarantined and counted on connection health (R14).
- `externalRef`: sanitized `Message-ID` / thread key (≤ 256 chars, body only, never in URL path).
- `sourceRevision`: strictly monotonic integer or validated `Date` header epoch ms (clamped against
  the fixed 5-minute future-clock limit in code, D5/R13).
- `sourceVersion`: opaque hash/etag of normalized message content (≤ 128 chars).
- `summary`: only keys on the workflow's declared copied-field list (R3; ≤ 4000 chars/value, ≤ 16 KB total).
- Sender email: resolved only via R12 (verified org-directory email); misses go to the admin
  unmatched-people list with no synchronous existence oracle.
- Loop protection: messages with `Auto-Submitted` (other than `no`) or `Precedence: bulk` are
  dropped and counted on connection health (R14).

### Minting and sending confirm links

- **Eligible transitions:** opt-in per-transition workflow setting (off by default, e.g.
  `emailConfirmLinkEnabled`). Only human-executable transitions qualify — never `servicePermitted`
  transitions.
- **Eligible recipients:** active member of the work item's tenant with a verified email who is
  authorized to perform that transition (assignee or eligible approver). Never derived from
  untrusted inbound email headers or body text.
- **Delivery:** sent through the existing outbound notification pipeline (`packages/notifications` /
  Novu worker), respecting the outbound notifications kill switch and the workflow's title opt-out
  (`stale-work-check-in.md` Q-9). The email states explicitly that free-text replies are not
  processed as approvals.

### Confirm link table (`approval_confirm_tokens`, new migration)

- `id` UUID PK
- `tenant_id` UUID NOT NULL REFERENCES `tenants(id)`
- `instance_id` UUID NOT NULL REFERENCES `entity_instances(id)` (with `SET LOCAL lock_timeout = '5s'` + `-- Locking:` comment per `migration-lock-safety.ts`)
- `transition_id` UUID REFERENCES `workflow_transitions(id) ON DELETE SET NULL` (nullable so workflow canvas saves that hard-delete transitions are never blocked; historical consumed/revoked rows stay intact, and `GET`/`POST` treat `transition_id IS NULL` as invalid `404`)
- `recipient_user_id` TEXT NOT NULL
- `token_hash` TEXT NOT NULL UNIQUE (SHA-256 hex of 256-bit CSPRNG token)
- `source_version` TEXT (nullable only for non-source-linked items; required when source-linked)
- `expires_at` TIMESTAMPTZ NOT NULL (`APPROVAL_CONFIRM_TOKEN_TTL_MINUTES` from `@platform/config`)
- `used_at` TIMESTAMPTZ
- `revoked_at` TIMESTAMPTZ
- `created_at` TIMESTAMPTZ NOT NULL DEFAULT `now()`

At token-mint time, `instance_id` and `transition_id` must be validated in the application layer
against `tenant_id` (via `@platform/teams`'s `validateCrossTenantRefs` / `lookupValidIdsInTable`,
returning `422` on mismatch — Postgres FK checks bypass RLS).

Indexes: `UNIQUE (token_hash)`, partial `(tenant_id, instance_id) WHERE used_at IS NULL AND revoked_at IS NULL`,
B-tree `(expires_at)` covering expired, consumed, and revoked rows for the scheduled retention sweep.
Migration annotations: down-migration comment block, `-- analytics: excluded (short-lived hashed approval confirm tokens)`,
`ENABLE` + `FORCE ROW LEVEL SECURITY`, `app_user` grants (`SELECT`, `INSERT`, `UPDATE`, `DELETE`).
GDPR: wired into `apps/worker/src/tenant-purge.ts` (`PURGED_TENANT_TABLES`),
`apps/api/src/services/user-erasure.ts` (`USER_REFERENCE_COLUMNS_HANDLED`), and
`apps/worker/tests/isolation/fixtures/seed-every-tenant-table.sql`.

### Confirm link HTTP endpoints

1. `GET /confirm/:token` — **authenticated, read-only preview** (never mutates DB or consumes
   token; email-scanner safe). Requires valid Zitadel JWT matching `recipient_user_id` and
   `tenant_id` inside `withTenantContext(auth.tenantId, ...)` (`404` on mismatch or if
   `transition_id IS NULL`), `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, rate limit
   `10 req/min`. Renders work item summary, copied fields, host beside `sourceUrl`, and confirmation
   button.
2. `POST /api/v1/confirm/:token` — requires valid Zitadel JWT matching `recipient_user_id` and
   `tenant_id` (`404` otherwise or if `transition_id IS NULL`), CSRF protection, and rate limit
   `10 req/min`. Inside a single `withTenantContext` transaction, validates the token (`used_at IS
NULL AND revoked_at IS NULL AND expires_at > now() AND transition_id IS NOT NULL`) and checks
   `source_version` equality: on mismatch, sets `revoked_at = now()` (not `used_at`), commits only
   the revocation, and returns `409 SOURCE_CHANGED`. On match, atomically sets `used_at = now()`
   with `WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > now() AND transition_id IS
NOT NULL RETURNING *`, executes the single pinned `transition_id` via `executeTransition`
   (rolling back `used_at` if the engine throws), and logs to `admin_audit_log`.

## §R Requirements

- **R1 (No free-text approvals):** An inbound email reply containing "approved", "rejected", or any
  transition keyword never invokes `executeTransition` or changes `current_state`.
- **R2 (Authenticated ingest):** Provider webhooks pass ADR-009 HMAC + `±5 min` + fail-closed Redis
  replay dedupe (uniform `401`). **Both** provider webhooks and IMAP polling **always** require
  verified DKIM + SPF + DMARC alignment; any admin-configured per-installation sender allow-list is
  an extra restriction on top (never a substitute). Failures are quarantined and counted on R14
  health.
- **R3 (Single source of truth for identity):** `tenantId` and `sourceSystem` derive only from the
  authenticated connector installation and `registered_services.source_slug`; spoofed headers are
  ignored.
- **R4 (Authenticated, scanner-safe preview):** `GET /confirm/:token` requires a signed-in Zitadel
  session matching `recipient_user_id` and `tenant_id` (`404` otherwise), runs inside
  `withTenantContext(auth.tenantId, ...)`, never sets `used_at`, and never mutates state.
- **R5 (Session-bound single-use confirm):** `POST /api/v1/confirm/:token` succeeds only once, only
  before `expires_at`, only for the matching signed-in `recipient_user_id` in the same tenant, and
  only for the pinned `(instance_id, transition_id)` (treating `transition_id IS NULL` as invalid
  `404`).
- **R6 (Version binding):** On a source-linked item, a stale `source_version` refuses with `409
SOURCE_CHANGED`, revokes the token, and records nothing.
- **R7 (Revocation, deletion & erasure):** Reassignment, any transition, user erasure, or tenant
  purge revokes or deletes pending tokens. Hard-deleting a transition via the workflow canvas save
  succeeds even when pending or consumed token rows exist (`ON DELETE SET NULL`).
- **R8 (Tenant isolation):** Cross-tenant `GET` or `POST` on a confirm token returns `404` (never
  `403`). `approval_confirm_tokens` passes real-Postgres RLS isolation tests and both erasure
  coverage guards.
- **R9 (Attachment & XSS hygiene):** HTML scripts/tracking pixels are stripped; attachments go
  through `@platform/files` + ClamAV and are never served raw.
- **R10 (No token leakage):** Raw tokens are never stored, logged, placed in error messages, or
  leaked via `Referer`/`Cache-Control`.
- **R11 (Retention sweep):** A scheduled worker deletes expired, consumed, and revoked rows older
  than `APPROVAL_CONFIRM_TOKEN_RETENTION_DAYS` (from `@platform/config`), using the `(expires_at)`
  index.

## §V Invariants

- V1: A free-text email reply never triggers a transition or decision.
- V2: `GET /confirm/:token` is authenticated, tenant-scoped, and side-effect free.
- V3: Only SHA-256 token hashes exist at rest.
- V4: Confirm execution is strictly atomic, single-use, session-bound, tenant-scoped, and
  `source_version`-checked.
- V5: Inbound email always acts as `service:<id>` and never bypasses D9 (`servicePermitted`).
- V6: Deleting a transition never fails due to surviving `approval_confirm_tokens` rows.

## §STRIDE Abuse cases

Full threat model, abuse cases, findings (`SR-1`–`SR-8`), and residual risks live in
[inbound-email-security-review-1611.md](../reviews/inbound-email-security-review-1611.md).

## §T Tasks (gated on T14 `#1609`)

| id    | task                                                                                                                                                                    | status | depends     |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ----------- |
| T15.0 | Pre-spec `/security-review` ([review doc](../reviews/inbound-email-security-review-1611.md))                                                                            | done   | —           |
| T15.1 | Spec review & human sign-off on `docs/specs/inbound-email.md`                                                                                                           | todo   | T15.0       |
| T15.2 | Migration + Drizzle schema + `tenant-purge.ts` + `user-erasure.ts` + seed fixture + lock-safety tests                                                                   | todo   | T14, T15.1  |
| T15.3 | `@platform/config` vars (`APPROVAL_CONFIRM_TOKEN_TTL_MINUTES`, `APPROVAL_CONFIRM_TOKEN_RETENTION_DAYS`) + token mint/hash/revoke service + unit tests                   | todo   | T15.2       |
| T15.4 | Authenticated `GET /confirm/:token` & `POST /api/v1/confirm/:token` routes + error handler mappings + rate limits + canvas transition-delete handling                   | todo   | T15.3       |
| T15.5 | Confirm-link email dispatch (`packages/notifications`, opt-in flag, title opt-out) + retention sweep worker for expired/consumed/revoked tokens                         | todo   | T15.3       |
| T15.6 | Inbound email webhook/polling processor reusing T14 mapping, **mandatory** DKIM/SPF/DMARC alignment (+ optional sender allow-list) on **both** paths, loop drop, ClamAV | todo   | T14, T15.3  |
| T15.7 | Admin-UI confirm page + transition opt-in toggle + 11 locale files + host next to `sourceUrl`                                                                           | todo   | T15.4       |
| T15.8 | Integration + real-Postgres RLS isolation tests (`tests/isolation/`, incl. canvas delete with pending/consumed tokens & retention sweep) + `/security-review`           | todo   | T15.4–T15.7 |

## §B Bugs / Backprop Log

| id  | what failed | root cause | promoted to §V? |
| --- | ----------- | ---------- | --------------- |
