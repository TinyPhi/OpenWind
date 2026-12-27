# Security Review — Integration Contract T15: Inbound Email & Signed Confirm Links (#1611)

**Date:** 2026-12-26
**Issue:** #1611 (part of #1505, D12; depends on T14 #1609)
**Reviewer role:** Pre-spec `/security-review` (design gate required before any spec text is accepted or any code is built)
**Status:** Design security review complete — **implementation hard-blocked on T14 (#1609) and its upstream chain (T3–T6, T21, T7/#1237, T10, T13)**
**Governing ADRs & specs:** ADR-001 (Amendment 1), ADR-007, ADR-009 (Decisions 3, 4, 5, 9, 10, 11), ADR-012 (Amendments 1 & 2), ADR-013, ADR-015, ADR-023, ADR-031, `docs/specs/integration-contract.md` (R1–R6, R12–R15, R17, D3, D5, D7, D9), `docs/specs/stale-work-check-in.md`

---

## 1. Scope & Non-Negotiable Security Rule

This review covers two trust-boundary flows for T15:

1. **Inbound email ingestion** — feeding work items and source updates into OpenWind through the same registered-service contract as T14 (`#1609`).
2. **Signed confirm links for email-triggered approvals** — executing a single deciding transition (`approved` / `rejected` or terminal state) from a notification email.

> **Hard rule:** A free-text email reply **never** counts as an approval, rejection, or any deciding transition. Free-text replies may only be ignored or recorded as non-authoritative comment text (if enabled). Approvals happen **only** through a signed, single-use, expiring confirm link that requires a **signed-in Zitadel session matching the intended `recipient_user_id`**.

**Out of scope:**

- Parallel approval (`#65` — off-limits).
- OAuth-based IMAP (Gmail/Office 365 — deferred under ADR-009 Decision 4; basic auth or provider webhook only in v1).
- Domain record storage or calculations (ADR-031 Decision 1).
- Answering stale-work check-ins from email links (`docs/specs/stale-work-check-in.md` §C explicitly keeps those in-app only).

---

## 2. Trust Boundaries & Data Flow

```mermaid
flowchart LR
    subgraph Untrusted["Untrusted external boundary"]
        Sender["External email sender / relay"]
        Scanner["Corporate mail scanner / SafeLinks prefetcher"]
    end

    subgraph Edge["API Edge (apps/api)"]
        Webhook["POST /webhooks/:connectorId/:tenantId (ADR-009 HMAC, +-5 min, fail-closed replay dedupe, DKIM/SPF/DMARC required + optional sender allow-list)"]
        ConfirmGet["GET /confirm/:token (Zitadel JWT + recipient match, read-only preview, no mutation)"]
        ConfirmPost["POST /api/v1/confirm/:token (Zitadel JWT + recipient match + CSRF + double-click)"]
    end

    subgraph Core["Tenant-scoped Core (withTenantContext + SET LOCAL ROLE app_user)"]
        Queue["BullMQ connector-inbound queue"]
        Worker["Inbound email processor (acts as service:<id>)"]
        Engine["Entity & Workflow Engines (R1-R6, R12, D3, D9)"]
        DB["Postgres RLS tables (entity_instances, approval_confirm_tokens, admin_audit_log)"]
    end

    Sender --> Webhook
    Webhook --> Queue
    Queue --> Worker
    Worker --> Engine
    Engine --> DB

    Scanner --> ConfirmGet
    ConfirmGet --> DB
    ConfirmPost --> Engine
```

---

## 3. Assets & Data Classification

| Asset                                | Classification                  | Where Stored / Handled                                                                          | Protection Requirement                                                                                             |
| ------------------------------------ | ------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Confirm-link bearer token            | High-sensitivity secret         | Mailed once; **only SHA-256 hash** stored in `approval_confirm_tokens.token_hash`               | 256-bit CSPRNG, constant-time compare, single-use, short TTL (`@platform/config`), never logged                    |
| Inbound provider / IMAP credentials  | High-sensitivity secret         | `connector_credentials.secrets` (OpenBao Transit ciphertext, tenant-derived context)            | Decrypted only via `@platform/secrets` inside runtime (ADR-009 Decision 5); never in code, env defaults, or logs   |
| Email sender & recipient addresses   | `pii`                           | Transient inbound parse; org-directory match (R12); `approval_confirm_tokens.recipient_user_id` | Never logged in plaintext; unmatched emails go to admin-only unmatched-people table; scrubbed by `user-erasure.ts` |
| Email body & copied `summary` fields | Potentially `pii` / `financial` | `entity_instances.fields` (declared list only, R3)                                              | Sensitivity redaction on third-party reads and outbound events (ADR-009 Decision 10); size caps 4000 chars / 16 KB |
| Email attachments                    | Untrusted binary                | `@platform/files` tenant-scoped disk storage + ClamAV scan                                      | Never served raw; quarantined on scan failure; `Content-Security-Policy: sandbox` on download                      |
| Decision audit trail                 | Integrity-critical              | `admin_audit_log` (append-only) + decision snapshot row (R6)                                    | Records actor (`user` for confirm, `service:<id>` for ingest), `source_version`, and timestamp                     |

---

## 4. STRIDE Threat Analysis & Abuse Cases

| Threat                     | Abuse Case                                                                                                              | Required Control                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Verification                                                                                             |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| **Spoofing**               | Attacker sends a forged `From: ceo@company.com` email saying "Approved"                                                 | Free-text replies never approve. Inbound webhook path requires ADR-009 HMAC over `timestamp.rawBody`, `+-5 min` window, constant-time verify, fail-closed Redis replay dedupe, and uniform `401` on every failure. **Both** the webhook path and direct SMTP/IMAP (when `#368` lands) **always require verified DKIM + SPF + DMARC alignment**; an admin-configured per-installation sender allow-list is strictly an extra restriction on top (never a substitute, since `From` is forgeable). Unauthenticated mail is rejected/quarantined and counted on R14 health. | Unit + integration tests for forged `From:`, bad signature, expired timestamp, replay, and uniform `401` |
| **Spoofing**               | Attacker emails the provider's inbound address with a forged sender so the provider sends a validly HMAC-signed webhook | HMAC only authenticates the provider, not the email author. The webhook handler must **always** verify the provider's DKIM + SPF + DMARC alignment fields before enqueueing or ingesting, and then apply any installation sender allow-list as an extra restriction; missing/failing checks (even if the sender is on the allow-list) are rejected/quarantined and counted on R14 health.                                                                                                                                                                               | Integration test with valid provider HMAC + allow-listed `From:` but failing DKIM/SPF/DMARC              |
| **Spoofing**               | Attacker spoofs `sourceSystem` or tenant via email headers (`X-Tenant-Id`, `X-Source-System`)                           | `tenantId` comes only from the verified connector installation / webhook route binding; `sourceSystem` comes only from `registered_services.source_slug` (ADR-012 Amendment 2, D3). All mail headers are untrusted input.                                                                                                                                                                                                                                                                                                                                               | Integration test verifying spoofed headers are ignored                                                   |
| **Spoofing**               | Forwarded or intercepted email link is clicked or previewed by someone other than the approver                          | **Both** `GET /confirm/:token` and `POST /api/v1/confirm/:token` require a valid **Zitadel JWT session** whose `sub` equals `approval_confirm_tokens.recipient_user_id` AND belongs to `token.tenant_id`, queried inside `withTenantContext(auth.tenantId, ...)`. Mismatched user or tenant gets `404` (same as missing token, no existence oracle, no `pii`/`financial` preview leak).                                                                                                                                                                                 | Route + real-Postgres RLS isolation tests on both `GET` and `POST`                                       |
| **Tampering**              | Corporate email scanner / SafeLinks prefetches the confirm link and accidentally approves                               | `GET /confirm/:token` is strictly **read-only** (never calls `executeTransition`, never marks `used_at`). State change happens only on explicit `POST /api/v1/confirm/:token` with CSRF check and user confirmation.                                                                                                                                                                                                                                                                                                                                                    | Test asserting `GET` leaves `used_at IS NULL` and `current_state` unchanged                              |
| **Tampering**              | Source record changes between email send and approver clicking Confirm                                                  | Token stores `source_version` at mint time (R6/C2). `POST` checks `token.source_version === instance.source_version` (and passes it to `executeTransition`); mismatch returns `409 SOURCE_CHANGED`, revokes the token, and records nothing.                                                                                                                                                                                                                                                                                                                             | Unit + integration test for stale `source_version`                                                       |
| **Tampering**              | Replayed or concurrent double-click executes a transition twice                                                         | Atomic conditional consume inside `withTenantContext`: `UPDATE approval_confirm_tokens SET used_at = now() WHERE token_hash = $1 AND tenant_id = $2 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now() RETURNING *`. Only the winner executes `executeTransition`.                                                                                                                                                                                                                                                                                       | Concurrency / replay test                                                                                |
| **Tampering**              | Inbound email reply tries to alter copied fields or push an older revision                                              | Runs through T14's exact R3/R5 validation: only declared `summary` keys accepted, 4000-char / 16 KB cap, monotonic `sourceRevision` (timestamp-derived values > 5 min ahead of server time refused, fixed in code), ignored updates counted on R14 health.                                                                                                                                                                                                                                                                                                              | Unit + integration tests matching T14                                                                    |
| **Tampering**              | HTML / script injection in email body or `sourceUrl` phishing link                                                      | Strip all HTML/scripts/tracking pixels before storing text; render body as plain text/escaped only. Display host beside `sourceUrl` (https only, <= 2048 chars, never fetched by OpenWind).                                                                                                                                                                                                                                                                                                                                                                             | Unit tests for XSS payloads and non-https `sourceUrl`                                                    |
| **Repudiation**            | Approver denies clicking the confirm link; service denies sending mail                                                  | `executeTransition` logs the authenticated Zitadel `userId`, `instanceId`, `transitionId`, `source_version`, and decision snapshot in `admin_audit_log`. Inbound ingestion logs `actor_type = 'service'`, `actor_id = 'service:<id>'`, and `metadata.deliveryId`.                                                                                                                                                                                                                                                                                                       | Audit-log assertions in integration tests                                                                |
| **Information disclosure** | Raw confirm token leaks via logs, Referer header, browser history, or error payloads                                    | Hash tokens with SHA-256 before DB storage; emit `Referrer-Policy: no-referrer` and `Cache-Control: no-store` on `/confirm/*`; redact tokens in `@platform/logger` and Sentry `beforeSend`; never echo token in API errors or responses.                                                                                                                                                                                                                                                                                                                                | Logger-redaction + HTTP header tests                                                                     |
| **Information disclosure** | Cross-tenant token or inbound email probing leaks existence (`403` vs `404`)                                            | Every cross-tenant lookup returns **404** (identical to nonexistent resource) for confirm routes, and uniform **401** for webhook auth failures.                                                                                                                                                                                                                                                                                                                                                                                                                        | Real-Postgres RLS isolation tests (`tests/isolation/`)                                                   |
| **Information disclosure** | Unmatched sender email lookup acts as an enumeration oracle                                                             | Reuse R12: never return a synchronous error distinguishing "user exists" from "unmatched". Record misses in the admin-only unmatched-people table.                                                                                                                                                                                                                                                                                                                                                                                                                      | Integration test verifying identical response shape                                                      |
| **Information disclosure** | Sensitive `pii`/`financial` copied fields leak in email body or third-party read                                        | Enforce ADR-009 Decision 10 sensitivity redaction on outbound events, email notifications (title opt-out respected per workflow), and third-party reads. Decision snapshots preserve sensitivity tags.                                                                                                                                                                                                                                                                                                                                                                  | Redaction test across roles & partner keys                                                               |
| **Denial of service**      | Email bomb / huge attachments / mail loop floods API or worker                                                          | Enforce pre-auth IP flood guard + `10 req/min` rate limit (ADR-013) on webhook and confirm endpoints; cap raw email body bytes, header count, attachment count/size via `@platform/config`; detect and drop auto-responder loops (`Auto-Submitted`, `Precedence: bulk`); queue processing on dedicated `connector-inbound` BullMQ queue.                                                                                                                                                                                                                                | Rate-limit, size-cap, and loop-header tests                                                              |
| **Elevation of privilege** | Confirm token used to invoke a different transition or record                                                           | Token is pinned to exactly one `(tenant_id, instance_id, transition_id, recipient_user_id, source_version)`. Changing assignee, transitioning the item, or running user erasure immediately revokes pending tokens for that scope.                                                                                                                                                                                                                                                                                                                                      | Unit + integration tests for mismatched transition/instance/user                                         |
| **Elevation of privilege** | Inbound email service bypasses D9 to approve its own work item                                                          | Inbound email runs strictly as `service:<id>`. Workflow engine enforces `servicePermitted` (false by default; never terminal or deciding transitions, ADR-012 Amendment 2 D9 / R17).                                                                                                                                                                                                                                                                                                                                                                                    | Engine guard + route test verifying `403 TRANSITION_FORBIDDEN`                                           |

---

## 5. Tenant Isolation, RLS & Third-Party App Treatment

1. **Two-layer tenant isolation (mandatory, ADR-001 Amendment 1):**
   - Every query touching `approval_confirm_tokens`, `connector_credentials`, or `entity_instances` includes explicit `WHERE tenant_id = ?`.
   - Every query runs inside `withTenantContext(tenantId, tx => ...)`, which issues `SET LOCAL ROLE app_user` before `set_config('app.tenant_id', ...)`.
   - `approval_confirm_tokens` must have `tenant_id UUID NOT NULL REFERENCES tenants(id)`, `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, tenant read/write policies using `NULLIF(current_setting('app.tenant_id', true), '')::uuid`, and minimal `app_user` grants (`SELECT`, `INSERT`, `UPDATE`, `DELETE` for purge).
2. **Third-party app treatment (ADR-012 Amendments 1 & 2):**
   - Inbound email acts as a **registered service** (`key_kind = 'service'`, actor `service:<id>`), never as a partner key impersonating a person, and never grants access (`S5`/`S6`, mentions resolve to nothing).
   - Access follows the **D3 precedence rule**: `source_system` (the service's `source_slug`) governs access when present; `created_by` is never rewritten on slug transfer.
   - Closed items from before a slug transfer remain read-only (`403 SOURCE_TRANSFERRED_READ_ONLY`).
   - Confirm-link approvals are **human actions** (`actor_type = 'user'`), never service actions — preserving segregation of duties (D9/R17).

---

## 6. Data Security, Privacy & GDPR Compliance (ADR-015)

- **No plaintext secrets or tokens:** Confirm tokens are SHA-256 hashed at rest; inbound credentials live in OpenBao Transit (`@platform/secrets`).
- **Tenant purge (`apps/worker/src/tenant-purge.ts`):** `approval_confirm_tokens` must be deleted in FK-safe order (before `entity_instances` and `workflow_transitions`) and registered in `PURGED_TENANT_TABLES`.
- **User erasure (`apps/api/src/services/user-erasure.ts`):** `recipient_user_id` must be scrubbed/revoked (and pending tokens invalidated) and registered in `USER_REFERENCE_COLUMNS_HANDLED`.
- **Isolation fixture (`apps/worker/tests/isolation/fixtures/seed-every-tenant-table.sql`):** Must include a row for `approval_confirm_tokens`.
- **Analytics exclusion:** Migration must carry `-- analytics: excluded (short-lived hashed approval confirm tokens)` — `analytics_user` receives zero grants.
- **Retention:** Expired / consumed tokens purged on a scheduled worker sweep (retention window from `@platform/config`, default e.g. 7 days after expiry for audit correlation, with no raw token or PII beyond `recipient_user_id`).

---

## 7. Performance & Code Optimization Requirements

- **Unique lookup index:** `UNIQUE (token_hash)` for O(log n) confirm lookup.
- **Tenant + scope revocation index:** Partial index on `(tenant_id, instance_id) WHERE used_at IS NULL AND revoked_at IS NULL` so revoking pending tokens on reassign/transition/source-update touches only live rows.
- **Expiry & retention sweep index:** B-tree index on `(expires_at)` (not a partial index excluding consumed/revoked rows) so the scheduled retention sweep can delete expired, consumed, and revoked rows cleanly without a full table scan.
- **Lock safety (`packages/db/src/migration-lock-safety.ts`):** Because `approval_confirm_tokens` references `entity_instances` (in `LARGE_TABLES`), the migration must include `SET LOCAL lock_timeout = '5s';`, restore `SET LOCAL lock_timeout = DEFAULT;`, and carry a `-- Locking:` comment.
- **Async ingestion:** Inbound email payloads enqueue onto the dedicated `connector-inbound` BullMQ queue — HTTP handlers never parse attachments or run workflow transitions inline.
- **No `redis.keys()`:** Replay dedupe and rate limiting use exact key lookups (`SET key 1 EX ttl NX`), respecting `#4`.

---

## 8. Findings & Conditions Before Spec Approval / Build

| ID   | Severity             | Finding / Requirement                                                                                                                                                                                                                                                                                       | Status                                                                    |
| ---- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| SR-1 | Blocker (sequencing) | T15 depends on T14 (`#1609`), which depends on T3–T6, T21, T7/`#1237`, T10, and T13. No application code may start before T14 merges.                                                                                                                                                                       | Open (tracked on `#1611`)                                                 |
| SR-2 | High                 | **Both** `GET /confirm/:token` and `POST /api/v1/confirm/:token` must require a signed-in Zitadel session matching `recipient_user_id` and `tenant_id` (inside `withTenantContext`), preventing forwarded-link preview disclosure (`pii`/`financial`) and approvals.                                        | Decided by owner (2026-12-26); tightened per PR #1691 review (2026-12-27) |
| SR-3 | High                 | `GET /confirm/:token` must never mutate state or consume the token (SafeLinks / email-scanner safety), even after sign-in.                                                                                                                                                                                  | Mandatory design invariant                                                |
| SR-4 | High                 | Confirm tokens must bind `source_version`, store only SHA-256 hash, use atomic single-use `UPDATE ... RETURNING`, and set `Referrer-Policy: no-referrer` + `Cache-Control: no-store`.                                                                                                                       | Mandatory design invariant                                                |
| SR-5 | High                 | Inbound mail headers (`From`, `Reply-To`, `X-*`) are untrusted; tenant & `source_slug` derive strictly from authenticated installation binding. Both webhook and IMAP paths must **always** verify DKIM + SPF + DMARC alignment (a per-installation sender allow-list is only an extra restriction on top). | Mandatory design invariant                                                |
| SR-6 | Medium               | Auto-responder / mail-loop headers (`Auto-Submitted`, `Precedence: bulk`) must be dropped before ingestion to prevent loops/DoS.                                                                                                                                                                            | Mandatory design invariant                                                |
| SR-7 | Medium               | Re-run `/security-review` on the actual code diff when Phase 5B implementation opens its PR.                                                                                                                                                                                                                | Required gate                                                             |
| SR-8 | Medium               | `approval_confirm_tokens.transition_id` uses `ON DELETE SET NULL` (nullable) so workflow canvas saves that hard-delete transitions are never blocked; a nulled `transition_id` is treated as invalid (`404`) on `GET`/`POST`.                                                                               | Mandatory design invariant (PR #1691 review)                              |

## 9. Residual Risks (Accepted with Trigger)

- **Mailbox compromise of the recipient:** If an attacker controls _both_ the recipient's email inbox and their Zitadel session/SSO, they can approve. Mitigated by Zitadel MFA, short token TTL, `source_version` binding, and audit logging.
- **Free-text reply confusion:** Users may reply "Approved" by email expecting it to work. Mitigated by explicit UX copy in the notification email ("Replies are not processed as approvals — use the confirmation button.") and never executing transitions from replies.
