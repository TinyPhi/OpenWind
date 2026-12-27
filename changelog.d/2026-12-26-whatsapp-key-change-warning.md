## [Unreleased — a warning when a new WhatsApp key may stop alerts (#1407)]

### Added

- **Saving a new NMS project key now warns the admin if people have WhatsApp alerts on.** Their numbers are opted in at the NMS project of the earlier key only. If the new key belongs to a different project, NMS can refuse their alerts while Settings still shows "On". The form now says how many people that may affect, and that each of them has to turn WhatsApp alerts off and on again once WhatsApp is on for the organisation. The warning also shows when the credentials were removed and are added again. Nobody's consent is changed.
- `PUT /admin/whatsapp-settings/credentials` also returns `consentsBeforeKey`: how many users had WhatsApp on before the key was saved, and 0 when no key was sent.
