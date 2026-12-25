## [Unreleased — erasing a user redacts their address as a service contact (#1473)]

### Fixed

- **A person's own address as a service contact is erased with them.** When a user is erased, any registered
  service in the organisation whose contact email is that user's address now has it replaced by `[REDACTED]`,
  and the audit log gets an entry per service (`contact_email_erased`) so an admin can set a role or group
  mailbox instead.
