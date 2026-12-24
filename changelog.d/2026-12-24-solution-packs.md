## [Unreleased — solution packs apply validated configuration to real tenants (#1474, ADR-022 Amendment 2)]

### Added

- **Solution pack mode (`mode: "solution"`).** Applies validated configuration packs (config SQL, schedule rules, and automation rules) to real tenants while keeping demo packs restricted to sandboxes.
- **Per-tenant version tracking and content-hash upgrade safety.** Tracks applied versions and deterministic SHA-256 `row_hashes` in `tenant_pack_versions` (migration `0186`), rejects downgrades, treats re-applying the same version as a no-op, and refuses to overwrite tenant-edited or unmanaged rows.
- **Dry-run preview and dual audit trail.** `--dry-run` reports planned changes, refused edits, and declared outbound actions without writing to the database (noting that `config/*.sql` changes are not previewed). Completed applies record entries in both `admin_audit_log` (with `operatorActorSub`) and `platform_admin_audit_log`.
- **Static outbound-action lint for solution pack SQL.** Flags undeclared URLs and outbound action types (including `jsonb_build_object` patterns as a review aid) in solution pack config files.

### Changed

- **Pack CLI (`demo:apply`).** Requires explicit `--owner <userId>` and `--actor <sub/email>` in solution mode, supports `--dry-run`, and refuses `--wipe` and `--grant-roles` for solution packs.
- **Atomic guarded apply.** Executes solution pack config SQL inside the same serialized `withTenantContext` transaction after the advisory lock, version check, `NOT is_sandbox` check, schedule-rule type validation, and row-hash edit guard.

### Not in this change

- Previewing arbitrary `config/*.sql` changes during `--dry-run`.
- A UI for applying or inspecting solution packs; the CLI is the interface for now.
