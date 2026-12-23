## [Unreleased — WhatsApp consent in the user data export (#1411)]

### Fixed

- **A user's data export now includes their WhatsApp entries.** The export left out the number the user agreed to, their consent and their summary schedule, and did not say so. It now has them as `whatsappConsent` and `whatsappSummary`. Only the user's own entries are read.
