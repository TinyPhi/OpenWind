# ADR-025: WhatsApp Ticket Alerts — A Notification Channel Through an External Messaging Provider

**Status:** Accepted.
**Date:** 2026-12-04
**Deciders:** Abhinav Mishra. Tushar Sharma (Engineering Lead). Author: Bikash (@bikash-barnwal). Review requested:
@PrabhuVijit
**Tracking issue:** #1228
**Related to:** ADR-009 (connector runtime — WhatsApp Business as a v1 _connector_; Transit-encrypted
`connector_credentials`), ADR-023 (OpenBao, Accepted 2026-12-09 — **this ADR depends on it**, see Decision 6),
ADR-014 (notification retry and escalation), ADR-016 (on-call routing — SMS/WhatsApp delivery gap,
#570 T29), ADR-015 (observability and GDPR erasure), ADR-001 (tenant isolation, RLS). Issues:
#368, #570, #6, #639, #641, #1229. Implementation PR: #1220 (draft until this ADR is accepted).
**Supersedes:** —
**Superseded by:** —
**Amended by:** Amendment 1 (2026-12-23, Accepted), at the end of this document

> **Update (2026-12-23).** #1220 is merged (`fa1688fc`), so the table "Gaps verified in #1220" and the "Implementation plan" were a to-do list that is now history. The plan is removed; the gap table stays as the record of what the review found. Worker fixes since: #1443 and #1444.

---

## Context

### Problem — ticket alerts only reach people who are at a screen

Today a ticket alert (assigned, reopened, SLA due or breached, mentioned) reaches a user in the
app (bell, inbox) and by email through the outbound delivery service. A user away from a screen
misses it until they next sign in or read email. WhatsApp reaches them on their phone.

Sending WhatsApp messages as a business needs a WhatsApp Business Account (WABA) with Meta, an
approved sender number, message templates approved by Meta for that WABA, recipient opt-in, and
handling of Meta's rate and quality limits. Organisations using OpenWind should not have to run
any of that themselves.

### What exists on `main` (verified)

- **`NotificationChannel`** (`packages/notifications/src/types.ts`) already lists `"whatsapp"`;
  nothing sends on it.
- **Outbound delivery contract** (`docs/notification-outbound-contract.md`, status draft):
  OpenWind POSTs every notification to `NOTIFICATION_SERVICE_URL`
  (`packages/notifications/src/outbound-dispatch.ts`) with
  `channels: { email: true, sms: false, whatsapp: false }`. WhatsApp is "reserved". The payload
  carries `title`, `body`, `link` and recipients' `userId` and `email`; no phone number, no
  template, no opt-in. Its body "never contains raw free-text".
- **Per-user channel preferences** (`packages/notifications/src/preferences.ts`) are stored in
  `tenants.config` under `notif_prefs.{userId}`, with `email`, `inApp`, `sms` only.
- **ADR-009** (Accepted) makes WhatsApp Business a v1 **connector**: each tenant installs it with
  its own Meta credentials (`connector_credentials`, Transit-encrypted), for integration use. Not
  started (#368).
- **`@platform/secrets`** has Transit encrypt and decrypt with the tenant as derived context.
  `encryptCredential` has no caller yet (ADR-023, "Gaps verified in code").
- **#570 T29** (open) plans "Novu channel wiring: SMS + WhatsApp + call channel configurations +
  Twilio Voice credentials" for on-call delivery.
- **User erasure** (`apps/api/src/services/user-erasure.ts`) does not touch `tenants.config` today (Decision 5 fixes this).
  **Audit scrubbing** (`packages/audit/src/person-identifiers.ts`) matches user ids and emails only.

### What's already decided (not re-litigated here)

- In-app notifications are the system of record; outbound channels are best effort on top
  (outbound contract, ADR-014).
- WhatsApp Business as a tenant-installed connector stays as ADR-009 decides it.
- Tenant credentials are encrypted with OpenBao Transit, the tenant as context (ADR-009).

### What THIS ADR must decide

1. Whether WhatsApp alerts to OpenWind users are a notification channel or an ADR-009 connector.
2. How OpenWind sends them, and who runs WhatsApp.
3. Who turns them on and off: server, organisation, user.
4. How consent is recorded, withdrawn, and erased.
5. Where each organisation's provider key and templates live, and how they are protected.
6. What leaves OpenWind in each message.
7. Sending rules: templates, retry, bundling, delivery status.
8. Which sender number an organisation uses.

---

## Decision

### Decision 1 — A notification channel for OpenWind's own users, not an ADR-009 connector

WhatsApp ticket alerts are a **platform notification channel**: OpenWind tells its own users about
their tickets. They are not a connector. A connector (ADR-009) is something a tenant installs with
its own account to integrate with outside parties, for example messaging its customers from a
workflow. The two can coexist: this ADR does not start, change or replace the #368 connector work.

**Why:** the sender, the recipients, the credentials and the data all differ. A connector talks to
Meta with the tenant's own Meta credentials; alerts go through the organisation's NMS project, and
NMS runs the Meta side. Building alerts on the connector runtime would make every organisation set
up Meta before any user gets an alert, which is the problem we are solving.

### Decision 2 — Send through an external messaging provider with a dedicated client; the first provider is NMS

- OpenWind calls a messaging provider's WhatsApp API. The provider holds the Meta account (WABA),
  the sender number and the approved templates, and handles Meta's delivery, retries and limits.
  OpenWind never talks to Meta and never holds a Meta token.
- The first provider is NMS, an enterprise-grade notification service (like Novu or Twilio) that
  delivers SMS, email and WhatsApp on OpenWind's behalf. OpenWind treats it as a third-party
  provider: OpenWind hands over the request, NMS delivers the actual message.
- OpenWind uses it through `NmsWhatsAppClient` (`packages/notifications/src/whatsapp-nms.ts`):
  `https` only, `redirect: "error"`, a 10-second timeout, a deterministic hashed idempotency key,
  and errors that never carry the number or the provider's `details`.
- The client sits behind a small interface (`send`, `optIn`, `optOut`, `getStatus`), so another
  provider (for example Twilio) is a new client, not a change to the alert code (OQ-3).
- The outbound delivery contract (`NOTIFICATION_SERVICE_URL`) is **not** used for WhatsApp: its
  payload has no phone number, no template id or variables, and no opt-in call, and WhatsApp
  business-initiated messages must use an approved template. It stays as it is for email.

**Why:** WhatsApp is the one channel where the provider needs a number, a pre-approved template and
a recorded opt-in before it may send. A dedicated client states those needs in code and tests.

### Decision 3 — Off by default, at three levels; WhatsApp is extra, never a replacement

1. **Server:** `NOTIFY_WHATSAPP_ENABLED` (default `false`). Off: no queue, no UI, no calls.
2. **Organisation:** available only once the organisation's NMS credentials are saved
   (Decision 6), then an admin switch (`/admin/whatsapp-settings`), audited. Off: nothing is sent
   for that organisation, and nothing queued is sent later.
3. **User:** the user's own consent (Decision 4). No consent: nothing is sent to them.

In-app and email delivery are unchanged and never depend on WhatsApp. An alert that cannot go out
on WhatsApp is still in the inbox.

### Decision 4 — Consent is recorded per user, as an audited event, with the policy version

- Stored in `tenants.config` under `whatsapp_consent.{userId}` (the same pattern as
  `notif_prefs`): `enabled`, the number agreed to, the time, and the communication-policy version.
- Every change writes an `admin_audit_log` entry (resource `whatsapp_consent`), which is the
  consent proof the user sees under Activity. **The entry stores the masked number
  (`maskPhone`), never the full number.**
- The number is the one on the user's Zitadel profile, set by their admin. Turning alerts on opts
  that number in at the organisation's NMS project first and saves only if NMS accepts it. A
  number change opts the old number out.
- A new policy version asks the user again.
- **Withdrawal (decided, OQ-1 (a)).** Each user can withdraw at any time in Settings, and so can
  the organisation. A user's withdrawal calls `optOut` at the organisation's NMS project, is audited
  with the masked number, and leaves their alerts in the app and by email. The organisation's admin
  switch can turn the channel off for everyone, but can never turn it on for a user who has not
  agreed. The sign-in pop-up has a "No thanks". The lawful basis is consent (OQ-2).
- **Writes.** A consent change writes its own key with `jsonb_set`, never a read-modify-write of the
  whole `tenants.config`, so two writes to different keys cannot lose each other.
- **Queued copies.** The queue holds only the `userId`, never the number. The flush job re-reads the
  user's consent and number at send time, so a user who withdraws is not messaged from the current
  collect window. The alert queues set `removeOnComplete` and `removeOnFail` limits, so the number
  does not linger in finished jobs.

### Decision 5 — Erasure removes the number and the consent

- User erasure removes the user's `whatsapp_consent` entry and summary schedule from
  `tenants.config`, and opts the number out at the organisation's NMS project (best effort, logged
  by masked number).
- Tenant purge deletes the organisation's `tenant_messaging_credentials` row (Decision 6). It keeps
  the `tenants` row as a tombstone (`status = 'purged'`, `logo` cleared) and does not clear `config`
  today, so purge must also **strip the `whatsapp_consent` and `whatsapp_summary` keys from
  `tenants.config`**, as it already clears `logo`. `tenant_lifecycle_role` therefore needs
  column-level UPDATE on `config` (migrations 0143 and 0155 grant it only `status`,
  `suspended_at`, `deletion_scheduled_at`, `updated_at` and `logo`). An isolation test asserts the
  keys are gone from the purged tombstone.
- Erasure and withdrawal also reach copies already queued: the flush job re-reads consent and the
  number at send time and queued items carry only the `userId` (Decision 4), so an erased user is
  not messaged and the number is not kept in Redis or in finished jobs.
- The audit entries hold only masked numbers (Decision 4), so nothing else needs scrubbing.
- Each path gets tests: user erasure, tenant purge (the tombstone), and withdrawal reaching the queue.

### Decision 6 — Each organisation's NMS credentials live in a dedicated, encrypted tenant table

**Storage.** A new table, `tenant_messaging_credentials`, one row per organisation and provider:

| Column                                   | Content                                                                    |
| ---------------------------------------- | -------------------------------------------------------------------------- |
| `tenant_id`                              | The organisation (FK to `tenants`); primary key together with `provider`   |
| `provider`                               | `nms` (the only value for now; OQ-3)                                       |
| `api_key_ciphertext`                     | The NMS project key, Transit-encrypted with `tenant_id` as derived context |
| `sender_number`                          | The sender the organisation chose (Decision 9), E.164; shown in the UI     |
| `templates`                              | The organisation's template mapping (Decision 7), schema-validated JSON    |
| `created_at`, `updated_at`, `updated_by` | Bookkeeping                                                                |

- **Not `tenants.config`:** that JSON is read on many request paths and holds settings, not
  secrets. **Not `connector_credentials`:** that table belongs to the ADR-009 connector runtime
  (install/uninstall lifecycle), which alerts do not use (Decision 1).
- **Isolation:** RLS enabled and forced, tenant-scoped like every tenant table (ADR-001), with a
  cross-tenant isolation test.
- **Encryption:** the key is encrypted with OpenBao Transit before it is written, with
  `tenant_id` as derived context, so a ciphertext copied to another tenant's row does not decrypt
  (ADR-009, ADR-023 Decision 8). The plaintext exists only in memory while a request or job uses it: in the worker when it sends, and in the API process when it opts a number in or out at NMS for the signed-in user (agree, number change, withdrawal). Both decrypt with the same Transit derived context. The key is never returned, logged or written to disk.
- **Access:** only an admin of that organisation can save, replace or remove the key. The API never
  returns it, not even masked; the UI shows only "key saved" and when. It is never logged. Saving,
  replacing and removing are audited without the value.
- **Migration conventions** (`.claude/prompts/new-migration.md`): forced RLS, an
  `-- analytics: excluded (secret)` annotation, an isolation test, an entry in the tenant purge list
  with a fixture row in the purge and erasure coverage tests, and column-level grants so that only
  the code paths that decrypt can read `api_key_ciphertext`.
- **No credentials row means WhatsApp is unavailable for that organisation.**
- The server-wide `NOTIFY_WABA_ACCESS_TOKEN`, `NOTIFY_WHATSAPP_SENDER_NUMBER` and
  `NOTIFY_WHATSAPP_TEMPLATES` in #1220 are removed.

**Dependency on ADR-023.** Transit in production needs the persistent OpenBao that ADR-023
proposes. The dev OpenBao is in memory, so its keys, and every ciphertext made with them, are lost
on restart. Therefore:

- In local development, credentials use the existing dev OpenBao or `SECRETS_PROVIDER=local`, as
  connector credentials do; re-entering a key after a dev restart is expected.
- **In production, WhatsApp stays off (`NOTIFY_WHATSAPP_ENABLED=false`) until the persistent
  OpenBao from ADR-023 is in place.** `env.ts` already refuses `SECRETS_PROVIDER=local` in
  production; keeping the dev OpenBao out of production is ADR-023 Decision 1.
- If ADR-023 is rejected or changed, this decision is revisited before WhatsApp is enabled in
  production.

**Server config** (all validated at startup, safe defaults):

| Key                                     | Default      | Purpose                                                                                      |
| --------------------------------------- | ------------ | -------------------------------------------------------------------------------------------- |
| `NOTIFY_WHATSAPP_ENABLED`               | `false`      | Server-level switch                                                                          |
| `NOTIFY_BASE_URL`                       | —            | NMS base URL, `https` only; required when enabled                                            |
| `NOTIFY_WHATSAPP_COOLDOWN_MINUTES`      | `15`         | Minimum gap between repeats of the same alert                                                |
| `NOTIFY_WHATSAPP_BUNDLE_WINDOW_SECONDS` | `120`        | Collect window before sending                                                                |
| `NOTIFY_WHATSAPP_BUNDLE_THRESHOLD`      | `5`          | From this many alerts in a window, send one bundled message                                  |
| `NOTIFY_WHATSAPP_SEND_GAP_SECONDS`      | `6`          | Gap between single messages to one person                                                    |
| `NOTIFY_WHATSAPP_SUMMARY_CRON`          | `0 10 * * 1` | Default ticket-summary schedule                                                              |
| `NOTIFY_WHATSAPP_SUMMARY_TIMEZONE`      | `UTC`        | Default summary time zone; one value for every schedule in v1, a per-user zone is later work |

### Decision 7 — Templates are per organisation, scoped to its WABA

- Meta approves templates per WABA, so template ids and languages differ between a common number
  and an organisation's own number. Each organisation's mapping (alert key → template id, language,
  ordered variables) is stored in its `tenant_messaging_credentials.templates` (Decision 6) and set
  by its admin.
- The mapping is validated on save: known alert keys only, at most 10 variables, variable names
  from the allowed list for that alert key (Decision 8).
- An alert with no template in the organisation's mapping is skipped and logged (alert key and
  tenant only), not retried.

### Decision 8 — Sending rules and what leaves OpenWind

- **Retries:** BullMQ retries only errors NMS marks retryable; the idempotency key stops a retry
  from sending twice. Refused requests (not opted in, invalid number, channel off) are not retried.
- **Bundling:** alerts for one person inside the collect window go out one by one, a few seconds
  apart; at the threshold or above they go as one message with counts.
- **Delivery:** OpenWind records that NMS **accepted** the message. Delivery to the phone is NMS's
  job. OpenWind does not poll delivery status in v1 (`getStatus` exists but has no caller; OQ-7).
- **Data sent per alert:** the recipient's phone number, the alert type, the ticket's short id,
  link and severity, the SLA due text, and the ticket name (OQ-5). **Per summary:** counts and
  dates only. Logs carry masked numbers only.

### Decision 9 — Each organisation chooses a common number or its own number

Each organisation creates its own project on NMS and gets a unique key for it (Decision 6). When
the project is created, NMS asks which sender to use, and the organisation picks one:

- **Common number:** alerts come from one shared number that NMS runs for many organisations.
- **Own number:** alerts come from the organisation's own WhatsApp Business number, registered
  with NMS.

NMS holds the sender and the Meta account either way; OpenWind only sends the request with that
organisation's key. Both options are supported; the organisation decides. Message cost is billed
to the organisation's NMS project.

> **Owner decision (2026-12-23, in conversation; linked from the index):** SMS is added to this channel, using the same NMS project and `tenant_messaging_credentials`, instead of the Novu path in ADR-016 Decision 6. The amendment is drafted as Amendment 1 (Accepted, at the end of this document). Voice is not covered by anything in this ADR and stays open.

---

## Security

| Threat                 | Example                                                                                   | Control                                                                                                                                                          | Residual                                                    |
| ---------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Spoofing               | Fake provider endpoint receives numbers or keys                                           | `https` only, `redirect: "error"`, base URL from server config only (an admin cannot set it)                                                                     | Provider certificate not pinned                             |
| Tampering              | User changes another user's consent or number                                             | Routes act on the caller's own `userId`; number comes from the Zitadel profile, never from the request body                                                      | Admin who edits the profile number decides where it goes    |
| Tampering              | Non-admin changes the organisation's key or templates                                     | Admin role required; changes audited                                                                                                                             | —                                                           |
| Repudiation            | "I never agreed"                                                                          | Audited consent with policy version and time                                                                                                                     | —                                                           |
| Information disclosure | Phone numbers in logs, audit, errors; ticket text to Meta                                 | Masked numbers in logs and audit; errors without number or provider details; OQ-5 on ticket text                                                                 | NMS and Meta are processors (OQ-4)                          |
| Information disclosure | An organisation's NMS key read or used by another tenant                                  | Dedicated table with forced RLS; Transit with tenant context, decrypted only in the worker (send) and the API (opt-in and opt-out); never returned, never logged | Anyone holding a decrypt-capable token (ADR-023 Decision 8) |
| Information disclosure | A phone number outlives its purpose (purged tenant, withdrawn or erased user, queued job) | Purge strips the consent keys from the tombstone; the flush job re-reads consent at send time; queues hold only the `userId` and set removal limits              | Provider-side retention (OQ-4)                              |
| Denial of service      | Burst of alerts to one phone; NMS down                                                    | Bundling, send gap, cooldown, 10 s timeout, bounded retry; in-app unaffected                                                                                     | NMS outage delays WhatsApp only                             |
| Elevation of privilege | Cross-tenant read of consent, schedule or credentials                                     | `withTenantContext` (RLS) on every route and table; isolation tests                                                                                              | —                                                           |

### Gaps verified in #1220 (fixed in #1220 before it leaves draft)

> Historical (2026-12-23): #1220 is merged. The rows are not re-verified here.

| Gap                                                                                                         | Where                                                                               | Fixed by                       |
| ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------ |
| Full phone number in audit `beforeSnapshot` / `afterSnapshot`                                               | `saveConsent` in `routes/preferences/whatsapp.ts`                                   | Decision 4                     |
| Erasure leaves `whatsapp_consent` and the schedule in `tenants.config`                                      | `user-erasure.ts`                                                                   | Decision 5                     |
| A user cannot withdraw (`PUT` with `enabled=false` returns 403)                                             | `routes/preferences/whatsapp.ts`                                                    | OQ-1                           |
| One server-wide NMS key, named like a Meta token                                                            | `env.ts` `NOTIFY_WABA_ACCESS_TOKEN`, `getNmsWhatsAppClient`                         | Decision 6                     |
| Sender number and templates are server config, not per organisation                                         | `env.ts` `NOTIFY_WHATSAPP_SENDER_NUMBER`, `NOTIFY_WHATSAPP_TEMPLATES`               | Decisions 6, 7                 |
| Zitadel read on every `GET /preferences/whatsapp` (`fresh: true`)                                           | `readProfilePhone`                                                                  | Short cache                    |
| Default summary time zone is `Asia/Kolkata`                                                                 | `env.ts` `NOTIFY_WHATSAPP_SUMMARY_TIMEZONE`                                         | Decision 6                     |
| Storage docstring says consent "starts off" and is set in Settings; route says sign-in                      | `whatsapp-tenant.ts` vs `routes/preferences/whatsapp.ts`                            | OQ-1                           |
| Tenant purge keeps the `tenants` row as a tombstone and does not clear `config`, so consent numbers survive | `apps/worker/src/tenant-purge.ts` (`UPDATE tenants SET status='purged', logo=NULL`) | Decision 5                     |
| Phone number in queued job data and pending lists; the flush job re-checks only the organisation switch     | `whatsapp-alert-flush.ts`                                                           | Decisions 4, 5                 |
| Opt-in and opt-out run in the API process, which then also needs the decrypted key                          | `routes/preferences/whatsapp.ts`                                                    | Decision 6                     |
| Summary time zone is one server value, not per user                                                         | `env.ts`, summary sweep                                                             | Decision 6 (reworded)          |
| The summary sweep reads `tenants` directly instead of through `listSweepTenants()` / `forEachTenant()`      | #1220                                                                               | Implementation plan            |
| `Tests` and `Tenant isolation` skipped in CI on the fork PR                                                 | CI                                                                                  | Local run or maintainer re-run |

---

## Consequences

**Positive**

- Users get ticket alerts on WhatsApp without their organisation setting up Meta.
- Off by default; an organisation or a user can stay out entirely.
- Each organisation keeps its own key, sender and templates; one organisation's setup never
  affects another's.
- In-app and email are unaffected.

**Negative / costs**

- A new external processor holds users' phone numbers (OQ-4).
- A new table and migration, with RLS, Transit and isolation tests, and the conventions listed under Decision 6.
- A consent number lives in `tenants.config` (the `notif_prefs` pattern), so tenant purge, user erasure and the queue must each clear it (Decision 5).
- WhatsApp cannot be enabled in production until ADR-023's persistent OpenBao is in place.
- Each organisation's admin must enter its NMS key and template mapping, and keep the mapping in
  line with what Meta approved for its WABA; a mismatch skips that alert (logged).
- 8 server config keys.
- WhatsApp has two designs in the repo: this channel, and the ADR-009 connector. Docs must say
  which is which.

---

## Alternatives considered

| Alternative                                                  | Trade-off                                    | Why not chosen                                                                                                                   |
| ------------------------------------------------------------ | -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| ADR-009 connector per organisation                           | Each tenant uses its own Meta account        | Every organisation must set up Meta before any alert                                                                             |
| Call Meta's Cloud API directly                               | No middle provider                           | OpenWind would own the Meta account, templates, quality rating and webhooks for every deployment                                 |
| Turn on `channels.whatsapp` in the outbound contract         | No new client                                | The payload has no number, template or opt-in; free-text `title`/`body` can't be sent as a template                              |
| Novu WhatsApp channel (#570 T29 direction)                   | One notification stack for all channels      | Still needs a WhatsApp provider behind it; revisit if #570 T29 lands                                                             |
| One server-wide NMS key, sender and templates                | Simpler config                               | Each organisation has its own NMS project, key, sender and WABA templates (Decisions 6, 7, 9)                                    |
| Store the key in `tenants.config` or `connector_credentials` | No new table                                 | See Decision 6                                                                                                                   |
| Consent in a dedicated table instead of `tenants.config`     | Clean purge and erasure, no shared JSON blob | Not chosen: the owner accepted the `notif_prefs` pattern. Revisit if per-key writes or purge coverage prove hard to keep correct |

---

## Decided questions

The owner decided these on 2026-12-07 (pull request #1230). The decisions above already reflect them.

| ID   | Question                                | Decision                                                                                                                                                           |
| ---- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| OQ-1 | Who can withdraw consent                | (a) Each user and the organisation. The admin switch can never turn it on for a user who has not agreed. The sign-in pop-up gets "No thanks".                      |
| OQ-2 | Lawful basis                            | Consent, with OQ-1 (a). EDPB guidance that employee consent is rarely freely given is why withdrawal is always available and never affects in-app or email alerts. |
| OQ-3 | Deployments without an NMS account      | (a) NMS only for v1. The client interface (Decision 2) and the `provider` column (Decision 6) leave room for a second provider.                                    |
| OQ-4 | Processor record                        | Add NMS and Meta to the processor table in `docs/client-onboarding.md`. Each organisation's NMS project agreement covers its own data.                             |
| OQ-5 | May the ticket name (free text) be sent | (c) Short id, type and severity by default; the ticket name as a per-organisation option.                                                                          |
| OQ-6 | Which track                             | 3E (notification delivery, #570), not 3A (connectors, #368).                                                                                                       |
| OQ-7 | Show delivery failures                  | Stays deferred (#1229).                                                                                                                                            |
| OQ-8 | Common number or the organisation's own | Both, as written in Decision 9.                                                                                                                                    |

---

## Implementation plan

Removed 2026-12-23. This plan was written when the ADR was accepted and was never re-verified. Delivery state is in [roadmap-tracker.md](../tracker/roadmap-tracker.md) and `docs/tracker/week-log/`. The removed text is in the git history of this file.

---

## Amendment 1 (2026-12-23): SMS through the same NMS project

**Status:** Accepted (owner, 2026-12-23: approval is acceptance; [decision comment](https://github.com/TinyPhi/OpenWind/pull/1462#issuecomment-8003440556)), with [owner's answers](https://github.com/TinyPhi/OpenWind/pull/1462#issuecomment-7998065159). Drafted at the owner's instruction on 2026-12-23. The owner decided the direction the same day: SMS goes through NMS, as an extension of this channel and of `tenant_messaging_credentials`, instead of through Novu with Twilio (ADR-016 Decision 6, #570 T29). Everything below is the design that follows from it. It rests on one fact about the provider that is still open (Q-A1), so nothing is built until that is answered.

**Amends:** Decision 2 (the provider client), Decision 3 (the three levels), Decision 4 (consent), Decision 5 (erasure), Decision 6 (the credentials row), Decision 7 (templates) and Decision 8 (what leaves OpenWind), for a second channel. Decision 1 (a channel for OpenWind's own users, not a connector) and Decision 9 (the organisation chooses its sender and bears the cost) apply unchanged.

### Context

Today `sms` is a channel flag that is `false` everywhere and nothing sends it. ADR-016 asked for SMS and voice on severity-routed alerts through Novu and Twilio. Since then this ADR put WhatsApp on each organisation's own NMS project, with the organisation's key, its own sender and its own bill, and the owner chose to put SMS on the same footing rather than build a second provider path with platform-held credentials.

This amendment assumes NMS sends SMS on the same project key. That is a fact about the provider that this repository cannot show (Q-A1). The ADR text says NMS delivers SMS, email and WhatsApp for OpenWind, and the existing client calls only its WhatsApp endpoints.

### Decision A1 — SMS is a second channel on the same project, switched and consented separately

The three levels of Decision 3 repeat for SMS, independently of WhatsApp:

1. **Server:** `NOTIFY_SMS_ENABLED`, default `false`. Off: no queue, no UI, no calls.
2. **Organisation:** available only once the organisation's credentials include an SMS sender (A2), then an admin switch, audited. The switch is a typed column on `tenant_settings`, as ADR-030 Decision 7 sets for a new capability setting, not a key in `tenants.config` where `whatsapp_enabled` lives today. Off: nothing is sent for that organisation and nothing queued is sent later.
3. **User:** the user's own consent for SMS (A4). No consent: nothing is sent to them.

SMS is extra, never a replacement, as WhatsApp is: in-app and email delivery never depend on it. It is **not** an automatic fallback when WhatsApp cannot reach a person. Each channel is chosen by the user's own consent, and ADR-014 deferred cross-channel failover, which this amendment does not revisit. As for WhatsApp, in production the channel stays off until the persistent OpenBao of ADR-023 is in place, because the same Transit-encrypted key is used.

### Decision A2 — the credentials row gains SMS columns, and nothing else about it changes

`tenant_messaging_credentials` has one row per organisation and provider, and the project key in it is the same for both channels. SMS adds two nullable columns to that row:

| Column          | Content                                                                                                 |
| --------------- | ------------------------------------------------------------------------------------------------------- |
| `sms_sender_id` | The SMS sender the organisation chose with NMS (an alphanumeric sender id or a number); shown in the UI |
| `sms_templates` | The SMS template mapping, validated JSON, in the same shape as `templates` and built the same way (A5)  |

A second row per channel, or wrapping `templates` as `{whatsapp, sms}`, would change the shape every WhatsApp read and write relies on. New nullable columns leave it as it is. Encryption (Transit with `tenant_id` as derived context), forced RLS, admin-only access, the key never returned or logged, the purge-list entry and the column-level grants of Decision 6 are unchanged; the two new columns hold no secret. SMS is unavailable for an organisation until both are set. An organisation without a WhatsApp sender cannot use SMS either, because `sender_number` is required today (Q-A2).

### Decision A3 — a client for the SMS endpoints, sharing the transport

SMS gets its own small client beside the WhatsApp one, behind the same interface idea (`send`, `optIn`, `optOut`, `getStatus`), so that a channel, like a provider, is a new client and not a change to the alert code. It reuses the WhatsApp client's transport rules: `https` only, `redirect: "error"`, a 10-second timeout, a deterministic hashed idempotency key, and errors that never carry the number or the provider's `details`. Those rules are lifted into one shared helper so the two clients cannot drift. The SMS endpoints and whether SMS has an opt-in call at all are Q-A1.

### Decision A4 — consent is separate for SMS

SMS consent is its own audited event, not a reuse of WhatsApp consent: in law and in the audit trail they are two purposes. It is stored under its own key in `tenants.config` (`sms_consent.{userId}`) with `enabled`, the number agreed to, the time and the communication-policy version; every change writes an `admin_audit_log` entry that stores only the masked number; a new policy version asks again; the user withdraws at any time in Settings; and a write sets its own key with `jsonb_set`. The number is the same one on the user's profile that WhatsApp uses, so a number change opts the old number out of both channels (A8). The queue holds only the `userId`, and the flush job re-reads consent and number at send time, as Decision 4 requires.

Whether a recipient of urgent on-call paging by SMS needs this per-user consent, or whether it is covered by the person's duty to be on call, is a legal question for counsel (Q-A4). Until it is answered, the same consent applies to everyone.

### Decision A5 — templates, and what leaves OpenWind

SMS templates use the shape of Decision 7 (alert key, template id, language, ordered variables), validated on save: known alert keys only, at most 10 variables, names from an allowed list. The allowed list for SMS is shorter than for WhatsApp, because SMS crosses the carrier network in the clear and carries no rich content. **An SMS carries the alert type, the ticket's short id, the severity and the link; it never carries the ticket name or the SLA text, and there is no SMS summary.** The link is the ticket path only, with no token and no query string, because the message can be read along the carrier path. Logs carry masked numbers only. Where a destination country requires a registered sender or registered templates, the organisation completes that registration through NMS and enters the resulting ids; OpenWind stores what it is given and does not check the registration (Q-A1).

### Decision A6 — which alerts go by SMS

SMS is for urgent alerts only: the severity-routed alerts of ADR-016, so that "page the on-call over SMS" is the first use. It does not carry routine alerts or summaries. Which alert keys an organisation sends by SMS is part of its template mapping, as an alert with no template is skipped and logged, not retried.

### Decision A7 — cost and caps

The cost of a message is billed to the organisation's own NMS project, as Decision 9 says. OpenWind adds two caps through the ADR-013 limiter so that a loop cannot run up an organisation's bill: a per-user cap per hour and a per-organisation cap per day. The numbers start at 5 messages per user per hour and 200 per organisation per day (owner, Q-A3); they are guesses and are raised on evidence. The highest severity of ADR-016's routing is exempt from the per-user cap, so that cap can never drop the page an on-call person is waiting for during an incident; the per-organisation cap still applies to it. Any other message refused by a cap is skipped and logged with the tenant and the user, and the alert is still in the inbox.

### Decision A8 — erasure, number change and the number

A number change opts the old number out of SMS at the organisation's NMS project, as withdrawal does. The opt-out helper in `apps/api/src/lib/whatsapp-opt-out.ts` is WhatsApp-only today, so SMS gets its own opt-out call and the helper is not assumed to cover it. User erasure removes the user's `sms_consent` entry and opts the number out of SMS at the organisation's NMS project (best effort, logged by masked number). Tenant purge deletes the credentials row as it already does, and also strips the `sms_consent` key from the tombstone's `tenants.config` together with the WhatsApp keys. The audit entries hold only masked numbers. The user data export includes the subject's `sms_consent` entry. It sits inside `tenants.config`, where the export's column-coverage guard cannot see it, so the entry is named explicitly, as #1449 did for `whatsapp_consent`. Each path gets a test: user erasure, tenant purge, a number change, withdrawal reaching the queue, and the export.

### Decision A9 — voice stays open

Nothing in this amendment or in what this ADR says about NMS covers voice. Voice is deferred, with the trigger that an organisation asks for it and NMS is confirmed to offer it on the same project. #570 T29 is changed from "Novu with Twilio" to this path for SMS and keeps voice as its own open item.

### Consequences

- **Build work, none of it started:** a migration for the two columns and the organisation's switch column on `tenant_settings`; the shared transport helper and the SMS client; the SMS alert worker and queue, copied in shape from the WhatsApp ones; the admin settings route and screen; the user's consent route and Settings control; the erasure and purge entries; the caps. The code WhatsApp uses and SMS would share or copy is `apps/worker/src/whatsapp-alert-worker.ts`, `apps/api/src/routes/admin/whatsapp-settings.ts`, `apps/api/src/routes/preferences/whatsapp.ts` and `apps/api/src/lib/whatsapp-opt-out.ts`.
- **Related edits once this is accepted:** ADR-016 Decision 6 gets a banner that SMS now goes through NMS; the row for email, SMS, WhatsApp and voice delivery in `docs/client-onboarding.md` is corrected; #570 T29 is updated.
- **Tests:** SMS off at each of the three levels sends nothing; consent withdrawal reaches a queued message; a cap refuses a message and the alert still reaches the inbox; the highest severity passes the per-user cap and not the per-organisation one; the credentials isolation test covers the new columns; erasure and purge remove the SMS consent.
- **Risks:** SMS has no delivery guarantee OpenWind can see, as for WhatsApp (OpenWind records that NMS accepted the message). A message in the clear can be read on the carrier path, which is why A5 limits its content. An organisation can be billed for messages it did not intend if a rule loops, which is what A7's caps are for.

### Open questions

**Q-A1: does NMS send SMS on the same project key, and on what terms?** Status: open. Owner: the project owner, with the provider. Trigger: before the build starts. To confirm: that the same project key sends SMS; the endpoints and whether there is an opt-in call; the price; whether there are delivery reports; how a recipient's STOP reply reaches OpenWind, so that its consent record does not drift from the carrier's; and, for each destination country the first organisations serve, the sender and template registration rules (India has a registry regime). Everything above assumes the answer is yes.

**Q-A2: should an organisation be able to use SMS without a WhatsApp sender?** Status: answered (owner, 2026-12-23). Not in this amendment, as A2 says. Allowing it means making `sender_number` nullable, which changes the contract of an accepted decision, so it waits for the first organisation that wants SMS only.

**Q-A3: what are the caps?** Status: answered (owner, 2026-12-23). 5 messages per user per hour and 200 per organisation per day to start, as A7 says. These are guesses with no measurement behind them, so they are raised on evidence.

**Q-A4: does on-call paging by SMS need per-user consent?** Status: answered for now (owner, 2026-12-23). One consent for everyone, as A4 says. Whether a duty to be on call is a sufficient legal basis stays with counsel and is asked before SMS is enabled for on-call paging.
