## [Unreleased — integration contract Phase 1, Slices B–E (#1600, #1601, #1602, #1603)]

### Added

- `POST /api/v1/tickets` now supports `contractVersion: 1` and the `source` block for registered service callers, enforcing `422 SOURCE_NOT_REGISTERED`, `422 CONTRACT_VERSION_UNSUPPORTED`, and caller-scoped `409 SOURCE_REF_OPEN`.
- Option C role visibility: `externalRef` and `sourceUrl` are returned only to tenant `admin` and the owning `service:<id>` caller (omitted for `agent`, `customer`, and non-owning partner keys).
- `PATCH /api-keys/services/:id` can assign a `sourceSlug` when unset (`409 SOURCE_SLUG_TAKEN` on collision), and `POST /api-keys/services/:id/release-slug` releases a slug when no open work items exist.
- Unified D3 slug-precedence access check across all third-party routes, `hasEntityAccess`, `hasTransitionAccess`, and `actor_is_creator`/`actor_not_creator` guards, with fail-closed `403 SOURCE_TRANSFERRED_READ_ONLY` on pre-transfer closed items.
- Workflow `copied_fields` configuration (migration `0195`), `summary` allowlist and size caps (4000 chars per value / 16 KB total), and read-only enforcement in `updateEntity` (covering internal API/UI and automation `set_field`).
- `PUT /api/v1/tickets/:id/source`, `POST /api/v1/workflows/:workflowId/source-updates` (by key with `externalRef` in body), atomic ignored/conflict counters (migration `0196`), timeline attribution to `service:<id>`, and human-admin `POST /entities/:id/reset-source-revision`.

### Upgrade notes

- Migrations `0194`, `0195`, and `0196` add nullable/defaulted metadata columns on `registered_services` and `workflows` and extend `admin_audit_log`'s `audit_log_action_check` with `workflow.copied_fields_updated`, `source.updated`, and `source.revision_reset`.
