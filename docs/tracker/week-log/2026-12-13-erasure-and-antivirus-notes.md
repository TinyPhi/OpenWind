# 2026-12-13 — two notes the owner wrote: what Zitadel keeps after erasure, and antivirus in the production env example

Both are the owner's own edits, put on a clean branch; nothing here was written by the agent.

- **ADR-015, Decision 4 (GDPR per-user erasure):** one sentence says erasure covers OpenWind's own data and that Zitadel keeps a deleted user's name, e-mail and phone in its event history (confirmed on v4.20.6, #1339), so the certificate of deletion, the privacy notice and the data processing agreement must say so. This is the sentence approved on #1339 on 2026-12-10; the certificate, notice and DPA go through counsel, not through this PR.
- **`.env.production.example`:** an "Antivirus" block says uploads are scanned by ClamAV, that `SKIP_AV_SCAN` must stay unset (the API refuses to start in production with it true), that the production compose file starts ClamAV, and that a failed scan is refused and must be uploaded again, with the `AvScanFailing` alert (#1360) firing on failures.
- **Why a separate branch:** both edits were uncommitted in the checkout carrying the demo-packs work, and the editor had also renumbered ADR-015's "6. Suggested staged sequence" to "1."; that line was restored before this branch was made, so the ADR diff is the one sentence only.
- **Not done:** the certificate of deletion, privacy notice and DPA wording (counsel); the ADR-026 per-column personal flag (waiting on the owner).
