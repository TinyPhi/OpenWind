## [Unreleased — the line-items field type is switched on per tenant, and only by platform staff (#1477, ADR-030 Decision 7)]

### Added

- **A per-tenant capability setting, off by default.** `tenant_settings` has a new typed column `line_items_enabled` (migration `0185`). A tenant that has no settings row reads as off. Nothing changes for any tenant until platform staff turn it on.
- **Platform staff switch it on or off for a tenant.** `PATCH /admin/tenants/:id/capabilities` with `{"lineItems": true}` is for the platform operator's superadmins only: a caller from any other tenant gets `404`, a caller without the role gets `403`, an unknown tenant gets `404`, and a change writes an audit entry for the target tenant. A tenant admin can read the capability on `GET /admin/tenant-settings` (`capabilities.lineItems`) but cannot change it, and `PATCH /admin/tenant-settings` still takes only the default timezone.
- **Adding a line-items field checks the tenant's capability.** The engine refuses the type with `NOT_AVAILABLE` for a tenant that has not been given it. Only creating the field reads the setting, so no read path of a record gains a query. Turning the capability off later stops new fields; it does not hide tables that already exist.

### Changed

- **The entity-type page offers the line-items type and its builder only for a tenant that has the capability.** It reads the setting from `GET /admin/tenant-settings`, and offers nothing while that loads or when it fails.
- **The read-site architecture test fails whenever any site is unreviewed.** It used to fail only if the global flag was on; with a per-tenant switch there is no flag to read, so it holds always.

### Removed

- The two compile-time flags that had to be flipped together (`LINE_ITEMS_FIELD_ENABLED` in the engine and `LINE_ITEMS_BUILDER_ENABLED` in the admin UI) and the test that checked they agreed.

### Not in this change

- A screen for platform staff to toggle a capability. The route is the interface for now.
- Moving any existing setting out of `tenants.config`.
