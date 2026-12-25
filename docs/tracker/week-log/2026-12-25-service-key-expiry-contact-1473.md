# Week Log — Service key expiry notice to the service contact (#1473 follow-up 2, Q-A2)

Date: 2026-12-25
Branch: `claude/plat-1473-expiry-notice-contact-32fc91`

## Summary

- `apps/worker/src/api-key-expiry-worker.ts`: the sweep reads `api_keys.service_id` and, for a service key, puts
  `serviceId` in the outbound e-mail job (`outboundJobData`). The in-app notice and its recipients (the creator, or the
  current admins) are unchanged. A person key's job stays `{ notificationId, tenantId }`.
- `apps/worker/src/notification-outbound-worker.ts`: when a job carries `serviceId`, the worker reads the service's
  `contact_email` and `status` from `registered_services` (explicit `tenant_id` filter inside `withTenantContext`) at
  send time and e-mails it as recipient `service:<id>` (`addServiceContact`) in its own dispatch, after the people's
  e-mail has gone and been marked sent. That send is best-effort (logged, not retried), so a rejection of the non-user
  recipient never costs the creator or admins their copy.
- Decisions: the contact is skipped when its address (trimmed, case-insensitive) is already a resolved recipient's,
  and while the service is `disabled` or not found; the creator or admins are still told, because re-enabling a
  service revives its keys (G-3). The job carries the id, not the address, so no contact address sits in Redis and an
  edited contact is honoured. With outbound e-mail off the contact gets nothing.
- A stored contact that is not an e-mail address (same `z.string().trim().email()` rule as at mint) is skipped. User
  erasure (G-1, a sibling PR) overwrites a personal contact with `[REDACTED]`, and that must never reach the e-mail
  service.
- Tests: unit tests in both workers' test files (creator and contact both sent, deduplicated, disabled, missing
  service, non-address contact, person key unchanged) and three cases in `api-key-expiry-worker.isolation.test.ts`,
  one of which checks that `readServiceContact` finds nothing for another tenant's service.
- `/security-review`: no findings.
- `docs/runbooks/service-api-keys.md` now describes the contact notice instead of listing it as a follow-up.

## Review follow-up (abmish on #1557: S-1 to S-3)

- S-1: the contact's e-mail has its own title and body (`contactNotice`): it names the service and the expiry date,
  asks for an OpenWind administrator to rotate the key, and has no link. The job now also carries the key's
  `expiresAt` (service keys only), and `readServiceContact` also returns the service name.
- S-2: the runbook says the contact send is best-effort and not retried, with the 3-day notice as the second chance.
- S-3: the contact failure log records only the error message, with the contact's address masked.

## Open

- The outbound service's payload contract is still unsettled. The contact uses the existing recipient shape with a
  non-user id `service:<id>` and the same `notificationId` as the people's dispatch. If the service drops a second call
  with the same `notificationId` as a duplicate, the contact gets nothing (logged).
