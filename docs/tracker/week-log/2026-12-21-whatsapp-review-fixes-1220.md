# 2026-12-21 — WhatsApp alerts: fixes from the 2026-12-21 review (#1220)

Fixes from @PrabhuVijit's re-review of #1220 at `ac690051`:

- **M-2. Withdraw while WhatsApp is unavailable.** `GET /preferences/whatsapp` now returns `consentStored`, separate from `available`. Settings keeps "Turn off" while a consent is stored, also when an admin turned WhatsApp off or removed the credentials, so a user can always withdraw (ADR-025 Decision 4). UI tests cover both cases.
- **G-1. A skipped opt-out is logged.** When no NMS sender can be loaded (server switch off, no credentials), the opt-out now logs a warning with the reason and the masked number (ADR-025 Decision 5: "best effort, logged").
- **G-7. The opt-in result is checked.** A reply with `opted_in: false` is treated as a refusal (`NOT_OPTED_IN`), so "on" is never saved for a number NMS did not accept.
- **G-8. Kill switch at send time.** The flush job checks `isOutboundNotificationsEnabled()` and drops collected alerts once outbound notifications are off.

- **G-1 (admin side).** The confirm step for removing the organisation's NMS key says that numbers stay opted in at NMS afterwards.
- **S-1.** `docs/local-setup.md` says how an operator sets an organisation's own communication policy (SQL; no screen or API yet).
- **S-3.** When the organisation's WhatsApp switch fails to save, the API's message shows under it.
- **S-4.** Each consent change is built from the row it locks, and the NMS opt-out uses that locked state.

- **Text matches the code.** `GET /preferences/whatsapp` returns `optOutAvailable` (server on, organisation key saved). The Turn off dialog promises an NMS opt-out only then, and "turn on again" only while WhatsApp is available. The changelog fragment and `docs/local-setup.md` say the same.

G-2 to G-6 are follow-up issues #1407 to #1411; S-2 (translations) is #1412.
