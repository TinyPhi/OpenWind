## 2026-12-24 — per-tenant capability settings, line-items first (#1477)

**Session type:** Feature
**PR:** the one that carries this file
**Branch:** `feat/PLAT-1477-tenant-capability-settings`

ADR-030 Decision 7: a new tenant-wide capability setting is a typed column on `tenant_settings`. This
moves the line-items field type from two compile-time flags to that column and fixes who may change it.

### Decided

- **Who toggles it: platform staff only** (owner, 2026-12-24, on the issue). A tenant admin can read the
  value but not write it, because turning the type on exposes it to a tenant's data model before every
  consumer is ready. The toggle is a platform-operator route like retention and rate limit.
- `/security-review` ran anyway, because the PR adds a route and touches the settings table: no finding.
  It checked the route's fence order, that a tenant admin cannot mass-assign the column, the tenant filters
  and RLS on every query, and that `addEntityField` is the only place a field is inserted.

### Done

- Migration `0185`: `tenant_settings.line_items_enabled boolean NOT NULL DEFAULT false`. The table's
  existing RLS policies and grants cover it.
- `PATCH /admin/tenants/:id/capabilities`: `requireRole("superadmin")`, live introspection, and the
  platform-operator fence (404 for anyone else), with an audit entry for the target tenant when the value
  changes. It upserts the settings row, so a tenant with none can be given the capability.
- `GET /admin/tenant-settings` returns `capabilities.lineItems`. `PATCH /admin/tenant-settings` is unchanged
  and ignores anything but `defaultTimezone`.
- The engine reads the setting in `addEntityField` only when the new field is `line_items`
  (`isLineItemsEnabledForTenant`). **How the value reaches the engine:** one primary-key lookup on a rare admin
  write; no create, update, get or list path of a record reads it, because those only run for a type that
  has a line-items field already.
- Admin UI: `useLineItemsCapability` reads the setting; off while loading and on a failed read.
- Removed `LINE_ITEMS_FIELD_ENABLED`, `LINE_ITEMS_BUILDER_ENABLED` and the test that made them agree. The
  read-site architecture test now fails whenever a site is unreviewed (all 42 are audited today).

### Good to know

- Turning the capability off does not hide or break tables that already exist; it stops new fields.
- No settings screen for platform staff. The route is the interface until someone needs one.
- The read-site audit is now a standing gate: a new unreviewed site fails CI, and platform staff must not
  switch the capability on for a tenant before #1259's record forms and phone audit are done.

### Review

- `/review medium`: fixed two. An existing line-items field can still be edited when the capability reads
  as off (while the settings load, after a failed read, or after staff switch it off): the capability
  gates creating a field only. A toggle request that changes nothing now writes nothing, so no settings
  row appears without an audit entry.
- Declined: other paths creating a line-items field (the security review checked that `addEntityField` is
  the only insert and that a field update cannot change its type), the tenant lookup under the target's
  row-level security (the isolation test patches another tenant and gets 200), and the settings read being
  admin-gated (it needs only a signed-in user).

### Verification

- Engine, API unit and admin-ui tests pass.
- Isolation: `tenant-capabilities.isolation.test.ts` passes against a disposable Postgres (default off,
  per-tenant, row-level security, superadmin and tenant-admin paths).
