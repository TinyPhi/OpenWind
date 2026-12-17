# 2026-12-09 — WhatsApp ticket alerts brought in line with ADR-025 (#1220)

#1220 was written before ADR-025 was accepted (#1230, 2026-12-08). It now follows the ADR's plan:

- **Per-organisation credentials (Decisions 6, 7).** Each organisation's admin saves its own NMS project key, sender number and template mapping. The key is encrypted with OpenBao Transit (tenant id as context) into `tenant_messaging_credentials` (migration 0181: forced RLS, column grants, `-- analytics: excluded (secret)`), never returned or logged, and audited without its value. `NOTIFY_WABA_ACCESS_TOKEN`, `NOTIFY_WHATSAPP_SENDER_NUMBER` and `NOTIFY_WHATSAPP_TEMPLATES` are gone. Production refuses `NOTIFY_WHATSAPP_ENABLED=true` unless `SECRETS_PROVIDER=openbao`.
- **Off by default (Decision 3).** WhatsApp is off for an organisation until its admin turns it on, and can be turned on only once credentials are saved.
- **Consent and withdrawal (Decision 4, OQ-1 (a)).** "No thanks" on the pop-up, turn off in Settings, and a new policy version stops messages until the user agrees again. NMS is asked to opt the number out on withdrawal, a number change and erasure (best effort). Audit entries carry masked numbers.
- **Send-time checks (Decisions 4, 5).** Queues hold user ids only, with removal limits; the flush job re-reads consent, the organisation switch and the tenant's status before it sends.
- **Removed from the organisation (owner decision 2026-12-10).** Alerts and summaries go only to active users of the tenant's Zitadel org who still hold a role. Someone deleted, deactivated, locked or stripped of all roles gets nothing; their stored consent stays, so alerts start again once they are added back. Zitadel's lists are cached for five minutes, so a removal takes effect within that time. If Zitadel cannot be read, nothing is sent and the job is retried.
- **Erasure and purge (Decision 5).** Erasing a user removes their consent and summary entries; the tenant purge strips them from the tombstone (migration 0182 lets `tenant_lifecycle_role` update `tenants.config`).
- **Ticket name (OQ-5 (c)).** A per-organisation option, off by default; a template that needs it is skipped while it is off.
- **Summary.** The sweep uses `listSweepTenants()` / `forEachTenant()`; the default time zone is UTC.
- **Privacy guard (#1269).** A source guard and an isolation test fail if an API response carries `whatsapp_consent`, `whatsapp_summary` or a consent number. `GET /preferences/whatsapp` shows the caller their own number in full, so they can check which number gets the alerts; it never shows anyone else's.
- **Docs.** NMS and Meta added to the sub-processor list in `docs/client-onboarding.md` (OQ-4); a note in `docs/notification-outbound-contract.md` that WhatsApp does not use that contract; ADR-016 points WhatsApp delivery at ADR-025; the 3E rows in `CLAUDE.md` and the roadmap tracker no longer list WhatsApp as a gap (#570 is SMS and voice now).

Migration numbers: written as 0174 and 0175, renumbered to 0181 and 0182 after #1286, #1289, #1295, #1320 and #1353 merged first. Neither takes a strong lock on a table in `LARGE_TABLES`, so the #1317 `lock_timeout` rule does not apply.
