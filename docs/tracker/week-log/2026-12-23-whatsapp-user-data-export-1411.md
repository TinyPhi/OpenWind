## 2026-12-23 — WhatsApp entries in the user data export (#1411)

**Session type:** Bug fix
**PR:** the one that closes #1411
**Branch:** `fix/PLAT-1411-whatsapp-export`

Follow-up G-6 of the #1220 review. Part of #1228 (ADR-025). GDPR right of access.

### Done

- The per-user export (#642) now has `whatsappConsent` (with the number the user agreed to) and
  `whatsappSummary`. They live in `tenants.config`, not in a table row, so the export missed them.
- The query picks out the user's own two entries, so nobody else's number is loaded.
- Entries are exported as stored. An entry of an older or unexpected shape is therefore not dropped.

### Good to know

- The coverage guard compares table columns. It cannot see personal data kept inside `tenants.config`,
  which is why it did not catch this. The spec now says so.
- `notif_prefs` (a user's notification choices) is also kept per user in `tenants.config` and is not in
  the export. It is outside #1411 and was left alone.
