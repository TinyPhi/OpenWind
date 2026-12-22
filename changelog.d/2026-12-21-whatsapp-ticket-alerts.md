## [Unreleased — WhatsApp ticket alerts (#1228)]

### Added

- WhatsApp ticket alerts sent through NMS: a ticket assigned to you, reopened, its due date approaching, or a mention of you. Off unless `NOTIFY_WHATSAPP_ENABLED=true`; `NOTIFY_BASE_URL` (https) is then required at startup, and production also requires `SECRETS_PROVIDER=openbao`.
- Each organisation's admin saves its own NMS project key, sender number and template mapping in Settings → Notifications (`/admin/whatsapp-settings/credentials`, ADR-025). The key is encrypted with OpenBao Transit (tenant as context), stored in the new `tenant_messaging_credentials` table (forced RLS), never returned or logged, and audited without its value. Without saved credentials WhatsApp is unavailable for that organisation; an alert with no template in its mapping is not sent.
- Flood control: at most one alert per ticket per cooldown, alerts to one person collected for a short window and sent as one bundled message above a threshold, and a gap between two messages to the same phone (all configurable, safe defaults).
- A scheduled WhatsApp ticket summary (`NOTIFY_WHATSAPP_SUMMARY_CRON` in `NOTIFY_WHATSAPP_SUMMARY_TIMEZONE`, default Monday 10:00 UTC).
- Settings: every user now sees the Notifications tab, where they give consent, choose which alerts they get and see recent WhatsApp activity; WhatsApp is off for an organisation until its admin turns it on (`/admin/whatsapp-settings`), and can only be turned on once credentials are saved. A consent pop-up asks once per policy version, only when the user has a phone number; "No thanks" is recorded and not asked again until the policy changes.
- Consent can be withdrawn at any time (Settings → Notifications → Turn off), also while WhatsApp is off for the organisation or its credentials are removed, and after the policy changed, with or without a number on the profile. Withdrawing, saying "No thanks" to a new policy version, moving to a new number or being erased opts the number out at NMS while the organisation's key is saved (best effort, logged when skipped); a new policy version stops messages until the user agrees again. Audit entries carry the masked number only.
- The ticket name in alerts is a per-organisation option, off by default (`/admin/whatsapp-settings/ticket-name`); a template that needs it is skipped while it is off.
- Queues hold user ids only; the send job re-reads consent, the organisation switch and the tenant's status when it sends. If the outbound kill switch cannot be read at that moment, the alert and summary jobs are retried and nothing collected is lost.
- Alerts and summaries go only to people still in the organisation (active in its Zitadel org, with a role). Someone removed gets nothing until they are added back; their consent is kept for then. If Zitadel cannot be read, nothing is sent and the job is retried.
- Erasing a user removes their WhatsApp consent and summary entries; the tenant purge strips them from the tombstone's `tenants.config`. Migration 0183 adds `tenant_messaging_credentials`; migration 0184 lets `tenant_lifecycle_role` update `tenants.config` for that.
- A ticket link from a WhatsApp alert now opens that ticket after login, not the dashboard (same-origin paths only).

### Fixed

- Installing or removing a module, and the sandbox's core-module install, now change only `installed_modules` in the tenant config. Before, they wrote back the whole config read earlier, which could undo a WhatsApp withdrawal or erasure made meanwhile.
