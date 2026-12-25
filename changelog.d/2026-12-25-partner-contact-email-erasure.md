## [Unreleased — erasing a person also removes their address from a partner key's contact (#1561)]

### Fixed

- **A partner key's contact email no longer survives a user erasure.** An admin can enter a person's own address as the contact on a partner key, and erasure never reached it, so the address stayed on the key and was copied onto every rotated replacement. Erasing that person now replaces a matching contact (case and surrounding spaces ignored) with `[REDACTED]` on every key of the organisation, revoked and expired ones included, and the audit log gets one entry per key with `reason: "contact_email_erased"`, so an admin can set a role mailbox. This matches what #1554 did for a registered service's contact.
