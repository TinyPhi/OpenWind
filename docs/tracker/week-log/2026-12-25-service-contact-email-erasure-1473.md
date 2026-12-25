## 2026-12-25 — erasure of a personal service contact email (#1473 G-1)

**Session type:** Fix
**PR:** the one that carries this file
**Branch:** `claude/plat-1473-contact-email-erasure-ea2ac5`

Follow-up G-1 from abmish's approval of #1525. The runbook says `registered_services.contact_email` must be a
role or group mailbox, but nothing enforced it, so a person's own address entered there survived their erasure.

### Decided

- **Redact and flag, no schema change** (owner, 2026-12-25). Recording the gap as an accepted risk was the
  alternative. The column stays `NOT NULL`; a matching contact becomes `[REDACTED]`, the value erasure already
  uses for references it cannot null. A tenant admin mailbox was not an option (tenants have no such column).

### Done

- `eraseUserFromTenant` redacts `contact_email` where it equals the erased member's `tenant_users.email`
  (trimmed, case ignored, tenant filtered) and returns the services as `redactedServiceContacts`.
- The erase route writes one `registered_service` `updated` audit entry per service, with
  `reason: "contact_email_erased"`, so an admin can find each one and set a role mailbox.
- Tests: route test for the audit entries; the service-keys erasure isolation test now covers a matching
  contact (other case, spaces), a role mailbox left alone, and another tenant's service with the same address.
- Runbook `service-api-keys.md` describes the behaviour.

### Good to know

- Only a member's current address is known to erasure. Erasing someone with no `tenant_users` row in the
  tenant matches nothing, and an older address or alias is not caught; the runbook says to check contacts by
  hand when a request names other addresses (review of #1554). A member with no email is logged at debug.
- Older audit snapshots of the service (from `PATCH /api-keys/services/:id`) still hold the old contact;
  `admin_audit_log` is append-only and exempt (Art. 17(3)(b)), as for every other audit row.
- Any sender to `contact_email` (the expiry notice, Q-A2) must skip a value that is not an address, such as
  `[REDACTED]`.
- Not covered: `api_keys.application_contact_email` (partner keys, ADR-012) has the same gap.
