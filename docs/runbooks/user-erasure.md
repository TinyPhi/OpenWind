# User Erasure Runbook (GDPR Art. 17 / DPDP)

This runbook records operational facts for per-user erasure (`eraseUserFromTenant`,
`apps/api/src/services/user-erasure.ts`).

## What OpenWind scrubs

- Deletes rows wholly owned by the erased user (`saved_views`, `notification_recipients`,
  `team_members`, `tenant_users`, etc.).
- Redacts or nulls user-reference columns in tenant-scoped tables listed in
  `USER_REFERENCE_COLUMNS_HANDLED`, including `outbound_data_register_entries.created_by` and
  `outbound_data_register_entries.retired_by` (only when `*_by_kind = 'user'`; `service:` actors are
  never touched per ADR-012 S10).

## Outbound recipients cannot be recalled (ADR-012 Amendment 2 C5, T21)

Data already delivered to an external system (an event subscription or a write-back connector
installation) **cannot be recalled by OpenWind's erasure sweep**. The receiving system keeps its own
copy.

When handling an erasure request, export the tenant's outbound personal-data register
(`GET /outbound-data-register/export?format=csv&status=all`, or JSON) to list every recipient the
controller must contact separately.
