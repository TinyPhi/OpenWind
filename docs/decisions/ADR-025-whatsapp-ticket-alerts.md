# ADR-025: WhatsApp Ticket Alerts — A Notification Channel Through an External Messaging Provider

**Status:** Proposed
**Date:** 2026-12-04
**Deciders:** Tushar Sharma (Engineering Lead). Author: Bikash (@bikash-barnwal). Review requested:
@PrabhuVijit, @abmish.
**Tracking issue:** #1228
**Related to:** ADR-009 (connector runtime — WhatsApp Business as a v1 _connector_; Transit-encrypted
`connector_credentials`), ADR-023 (OpenBao, Proposed — **this ADR depends on it**, see Decision 6),
ADR-014 (notification retry and escalation), ADR-016 (on-call routing — SMS/WhatsApp delivery gap,
#570 T29), ADR-015 (observability and GDPR erasure), ADR-001 (tenant isolation, RLS). Issues:
#368, #570, #6, #639, #641, #1229. Implementation PR: #1220 (draft until this ADR is accepted).
**Supersedes:** —
**Superseded by:** —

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
- **User erasure** (`apps/api/src/services/user-erasure.ts`) does not touch `tenants.config`.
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
- **Withdrawal follows OQ-1, which must be decided before this ADR is accepted.** The accepted
  version of this ADR states the chosen option here as a decision, and #1220 is changed to match
  it before it leaves draft.

### Decision 5 — Erasure removes the number and the consent

- User erasure removes the user's `whatsapp_consent` entry and summary schedule from
  `tenants.config`, and opts the number out at the organisation's NMS project (best effort, logged
  by masked number).
- Tenant purge deletes the organisation's `tenant_messaging_credentials` row (Decision 6) and the
  consent and schedules with the tenant row.
- The audit entries hold only masked numbers (Decision 4), so nothing else needs scrubbing.
- Both paths get tests.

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
  (ADR-009, ADR-023 Decision 8). The plaintext exists only in the worker's memory while sending.
- **Access:** only an admin of that organisation can save, replace or remove the key. The API never
  returns it, not even masked; the UI shows only "key saved" and when. It is never logged. Saving,
  replacing and removing are audited without the value.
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

| Key                                     | Default      | Purpose                                                     |
| --------------------------------------- | ------------ | ----------------------------------------------------------- |
| `NOTIFY_WHATSAPP_ENABLED`               | `false`      | Server-level switch                                         |
| `NOTIFY_BASE_URL`                       | —            | NMS base URL, `https` only; required when enabled           |
| `NOTIFY_WHATSAPP_COOLDOWN_MINUTES`      | `15`         | Minimum gap between repeats of the same alert               |
| `NOTIFY_WHATSAPP_BUNDLE_WINDOW_SECONDS` | `120`        | Collect window before sending                               |
| `NOTIFY_WHATSAPP_BUNDLE_THRESHOLD`      | `5`          | From this many alerts in a window, send one bundled message |
| `NOTIFY_WHATSAPP_SEND_GAP_SECONDS`      | `6`          | Gap between single messages to one person                   |
| `NOTIFY_WHATSAPP_SUMMARY_CRON`          | `0 10 * * 1` | Default ticket-summary schedule                             |
| `NOTIFY_WHATSAPP_SUMMARY_TIMEZONE`      | `UTC`        | Default summary time zone; users can pick their own         |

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

---

## Security

| Threat                 | Example                                                   | Control                                                                                                     | Residual                                                    |
| ---------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Spoofing               | Fake provider endpoint receives numbers or keys           | `https` only, `redirect: "error"`, base URL from server config only (an admin cannot set it)                | Provider certificate not pinned                             |
| Tampering              | User changes another user's consent or number             | Routes act on the caller's own `userId`; number comes from the Zitadel profile, never from the request body | Admin who edits the profile number decides where it goes    |
| Tampering              | Non-admin changes the organisation's key or templates     | Admin role required; changes audited                                                                        | —                                                           |
| Repudiation            | "I never agreed"                                          | Audited consent with policy version and time                                                                | —                                                           |
| Information disclosure | Phone numbers in logs, audit, errors; ticket text to Meta | Masked numbers in logs and audit; errors without number or provider details; OQ-5 on ticket text            | NMS and Meta are processors (OQ-4)                          |
| Information disclosure | An organisation's NMS key read or used by another tenant  | Dedicated table with forced RLS; Transit with tenant context; never returned by the API, never logged       | Anyone holding a decrypt-capable token (ADR-023 Decision 8) |
| Denial of service      | Burst of alerts to one phone; NMS down                    | Bundling, send gap, cooldown, 10 s timeout, bounded retry; in-app unaffected                                | NMS outage delays WhatsApp only                             |
| Elevation of privilege | Cross-tenant read of consent, schedule or credentials     | `withTenantContext` (RLS) on every route and table; isolation tests                                         | —                                                           |

### Gaps verified in #1220 (fixed in #1220 before it leaves draft)

| Gap                                                                                    | Where                                                                 | Fixed by                       |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------ |
| Full phone number in audit `beforeSnapshot` / `afterSnapshot`                          | `saveConsent` in `routes/preferences/whatsapp.ts`                     | Decision 4                     |
| Erasure leaves `whatsapp_consent` and the schedule in `tenants.config`                 | `user-erasure.ts`                                                     | Decision 5                     |
| A user cannot withdraw (`PUT` with `enabled=false` returns 403)                        | `routes/preferences/whatsapp.ts`                                      | OQ-1                           |
| One server-wide NMS key, named like a Meta token                                       | `env.ts` `NOTIFY_WABA_ACCESS_TOKEN`, `getNmsWhatsAppClient`           | Decision 6                     |
| Sender number and templates are server config, not per organisation                    | `env.ts` `NOTIFY_WHATSAPP_SENDER_NUMBER`, `NOTIFY_WHATSAPP_TEMPLATES` | Decisions 6, 7                 |
| Zitadel read on every `GET /preferences/whatsapp` (`fresh: true`)                      | `readProfilePhone`                                                    | Short cache                    |
| Default summary time zone is `Asia/Kolkata`                                            | `env.ts` `NOTIFY_WHATSAPP_SUMMARY_TIMEZONE`                           | Decision 6                     |
| Storage docstring says consent "starts off" and is set in Settings; route says sign-in | `whatsapp-tenant.ts` vs `routes/preferences/whatsapp.ts`              | OQ-1                           |
| `Tests` and `Tenant isolation` skipped in CI on the fork PR                            | CI                                                                    | Local run or maintainer re-run |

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
- A new table and migration, with RLS, Transit and isolation tests.
- WhatsApp cannot be enabled in production until ADR-023's persistent OpenBao is in place.
- Each organisation's admin must enter its NMS key and template mapping, and keep the mapping in
  line with what Meta approved for its WABA; a mismatch skips that alert (logged).
- 8 server config keys.
- WhatsApp has two designs in the repo: this channel, and the ADR-009 connector. Docs must say
  which is which.

---

## Alternatives considered

| Alternative                                                  | Trade-off                               | Why not chosen                                                                                      |
| ------------------------------------------------------------ | --------------------------------------- | --------------------------------------------------------------------------------------------------- |
| ADR-009 connector per organisation                           | Each tenant uses its own Meta account   | Every organisation must set up Meta before any alert                                                |
| Call Meta's Cloud API directly                               | No middle provider                      | OpenWind would own the Meta account, templates, quality rating and webhooks for every deployment    |
| Turn on `channels.whatsapp` in the outbound contract         | No new client                           | The payload has no number, template or opt-in; free-text `title`/`body` can't be sent as a template |
| Novu WhatsApp channel (#570 T29 direction)                   | One notification stack for all channels | Still needs a WhatsApp provider behind it; revisit if #570 T29 lands                                |
| One server-wide NMS key, sender and templates                | Simpler config                          | Each organisation has its own NMS project, key, sender and WABA templates (Decisions 6, 7, 9)       |
| Store the key in `tenants.config` or `connector_credentials` | No new table                            | See Decision 6                                                                                      |

---

## Open questions

| ID   | Question                                                                                                               | Options                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Owner                                      | Status                                                 |
| ---- | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------ |
| OQ-1 | **Who can withdraw consent: each user, or only the organisation?**                                                     | **(a) Each user and the organisation.** The user can turn WhatsApp off in Settings at any time; that opts their number out at NMS, is audited, and their alerts still arrive in-app and by email. The admin switch still turns it off for everyone, but can never turn it on for a user who hasn't agreed. The sign-in pop-up gets a "No thanks" option. This follows GDPR Art. 7(3) (withdrawing must be as easy as giving consent), WhatsApp's opt-out rules, and how Slack, Jira and PagerDuty handle channels. **(b) Only the organisation.** The user cannot turn it off (what #1220 does today); only an admin can, for everyone. Needs a lawful basis other than consent (OQ-2). Recommended: (a). | Engineering Lead                           | **Open — must be decided before this ADR is accepted** |
| OQ-2 | **Lawful basis for sending: consent, or the organisation's legitimate interest?**                                      | Consent fits a personal WhatsApp number, but EDPB guidance says employee consent is rarely freely given. Legitimate interest needs a balancing test and still gives a right to object (Art. 21), so a user opt-out is needed either way. Recommended: consent, with OQ-1 (a).                                                                                                                                                                                                                                                                                                                                                                                                                             | Engineering Lead / GDPR owner (#639, #641) | **Open — decided together with OQ-1**                  |
| OQ-3 | **What do deployments without an NMS account use?**                                                                    | (a) NMS only for v1; the client interface (Decision 2) and the `provider` column (Decision 6) let a second provider (for example Twilio) be added later, documented as such. (b) Ship a second provider now. Recommended: (a).                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Engineering Lead                           | Open                                                   |
| OQ-4 | **Processor record:** NMS and Meta receive phone numbers and ticket data. Who signs the DPA, and where is it listed?   | Add both to the processor table in `docs/client-onboarding.md`; each organisation's NMS project agreement covers its own data.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Engineering Lead                           | Open — issue to file                                   |
| OQ-5 | **May the ticket name (free text) be sent?**                                                                           | (a) Send it (more useful message). (b) Send only the short id, type and severity, like the outbound contract's "never raw free-text" rule. (c) (b) by default, (a) as a per-organisation option. Recommended: (c).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Engineering Lead                           | Open                                                   |
| OQ-6 | **Which track is this?** 3A (#368) lists connectors as not started; 3E (#570 T29) holds the SMS/WhatsApp delivery gap. | Record it under 3E (notification delivery), not 3A (connectors), per Decision 1.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Engineering Lead                           | Open — sign-off needed                                 |
| OQ-7 | **Show delivery failures to users or admins?**                                                                         | Poll `getStatus` or take NMS callbacks, and show failed sends.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | —                                          | Deferred — #1229                                       |
| OQ-8 | **Common number or the organisation's own number?**                                                                    | Both supported; the organisation chooses when its NMS project is created (Decision 9).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Each organisation                          | Closed — Decision 9                                    |

---

## Implementation plan

After this ADR is accepted (with OQ-1 and OQ-2 decided), #1220 is brought in line with it, then
leaves draft:

1. Consent withdrawal per OQ-1; "No thanks" on the pop-up if (a); masked numbers in audit entries.
2. `tenant_messaging_credentials` migration with forced RLS and isolation test; admin routes and UI
   to save, replace and remove the key, sender number and template mapping (Transit-encrypted,
   audited, never returned); the worker reads the organisation's row to send.
3. Remove `NOTIFY_WABA_ACCESS_TOKEN`, `NOTIFY_WHATSAPP_SENDER_NUMBER`, `NOTIFY_WHATSAPP_TEMPLATES`;
   summary time zone default `UTC`.
4. Erasure step and tests (user erasure and tenant purge).
5. Short cache for the profile number read.
6. Ticket name per OQ-5.
7. Docs: `docs/client-onboarding.md` processor row (OQ-4); `docs/notification-outbound-contract.md`
   note that WhatsApp does not go through it; `.env.example`, `docs/local-setup.md`; `CLAUDE.md`
   table row; roadmap tracker.
8. Local test output attached to the PR, or a maintainer re-run.
