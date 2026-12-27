# User erasure runbook

**Owner:** Tenant administrator (controller) / OpenWind operations (processor support).
**When to use it:** When fulfilling a GDPR Article 17 per-user erasure request for a member of a
tenant. See [ADR-015](../decisions/ADR-015-observability-compliance.md) and
[outbound-personal-data-register.md](../specs/outbound-personal-data-register.md).

## What OpenWind erases automatically

Running `DELETE /users/:userId` (tenant admin) invokes `eraseUserFromTenant`:

- Deletes wholly user-owned rows (`saved_views`, `notification_recipients`, pending
  `access_requests`, `team_members`, `on_call_schedule_notices`, `org_employees`, `tenant_users`).
- Redacts or nulls user-reference columns across tenant tables, including `created_by` and
  `retired_by` on `outbound_data_register_entries` where the actor kind is `user` (service actors
  such as `service:<id>` are preserved per ADR-012 S10).
- Does **not** remove `outbound_data_register_entries` rows themselves: the register holds only
  category codes and purposes, never data-subject values.
- If Superset Stage 2 is enabled, follows up via the
  [Superset erasure runbook](superset-erasure.md).

## Outbound recipients cannot be recalled

Personal data that was **already sent** to an external recipient listed in the tenant's outbound
personal-data register **cannot be recalled by OpenWind**. Each recipient keeps its own copy
under the controller's relationship with that system.

To complete the erasure request:

1. As a tenant admin, open **Settings → Data Register** and export the register (CSV or JSON,
   status filter `all` to include retired flows that previously received personal data).
2. Use the exported recipient list (recipient name, host, categories, dates) to contact each
   external recipient and request deletion on the controller's side.
3. Record the erasure audit reference and any recipient follow-ups in the controller's DSR log
   ([client-onboarding.md §6.6](../client-onboarding.md#66-data-subject-request-and-erasure-log)).
