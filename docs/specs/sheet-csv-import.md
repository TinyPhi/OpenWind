# Sheet and CSV import (Integration Contract T16)

> An admin can upload a CSV or Excel (`.xlsx`) sheet, dry-run validate every row against the
> integration contract, and commit it asynchronously as a registered service — reusing T14's
> declarative field mapping, revision ordering, and health reporting.

status: draft
created: 2026-12-26
updated: 2026-12-26
issue: #1612 (part of #1505, D13; depends on T14 #1609)

> **Hard blocker:** Do not start code implementation until **T14 (#1609)** and its upstream chain
> (T3–T6, T21, T7/#1237, T10, T13) are merged and a human signs off on this spec. Run
> `/security-review` on the implementation PR diff before merge.

---

## §G Goal

Give tenants whose "source system" is a spreadsheet (Excel/Google Sheets export) a safe, auditable,
repeatable import path into OpenWind that obeys every integration contract rule (`R1`–`R5`, `R12`,
`R14`, `R15`, `V2`, `V3`, `V7`, `V10`) without adding a separate bulk-bypass path or storing domain
calculations in OpenWind (ADR-031).

## §C Constraints

| constraint       | value                                                                                                                                                                                                                                                                    |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| prerequisite     | T14 (`#1609`, generic inbound webhook connection & declarative field mapping)                                                                                                                                                                                            |
| permissions      | **admin-only** (`requireAuth()`, `requireRole("admin")`) — owner decision 2026-12-26                                                                                                                                                                                     |
| formats (v1)     | CSV (UTF-8) and `.xlsx` (reusing `exceljs`, already in `apps/api/package.json`). **Macros (`.xlsm`), formulas/DDE execution, and arbitrary XML external entities are refused.**                                                                                          |
| identity         | caller selects a `registered_services` row in their tenant; `sourceSystem` comes strictly from that service's `source_slug` — **never** from a CSV/sheet column. A service with `source_slug IS NULL` is refused with `422 SOURCE_NOT_REGISTERED` (matching contract R1) |
| config & limits  | `IMPORT_MAX_FILE_BYTES`, `IMPORT_MAX_UNCOMPRESSED_BYTES` (`.xlsx` zip-bomb cap, enforced before/during decompression), `IMPORT_MAX_ROWS`, `IMPORT_BATCH_SIZE`, `IMPORT_RETENTION_DAYS` read exclusively from `@platform/config` (no `process.env`, no hardcoded secrets) |
| file storage     | uploaded bytes stored via `@platform/files` (tenant-scoped local disk + ClamAV scan). Storage directory is never served directly; downloads stream after tenant + admin check                                                                                            |
| tenant isolation | two-layer mandatory: explicit `WHERE tenant_id = ?` + `withTenantContext` (`SET LOCAL ROLE app_user`). Cross-tenant lookups return `404`                                                                                                                                 |
| out of scope     | parallel approval (`#65`), live Google Sheets / O365 OAuth polling, domain formulas or calculations (ADR-031), agent-role imports                                                                                                                                        |

## §I Interfaces

### Database table (`import_jobs`, new migration)

- `id` UUID PK
- `tenant_id` UUID NOT NULL REFERENCES `tenants(id)`
- `service_id` UUID NOT NULL (composite FK `(tenant_id, service_id)` → `registered_services(tenant_id, id)`)
- `workflow_id` UUID NOT NULL REFERENCES `workflows(id)`
- `file_id` UUID REFERENCES `files(id)` (scanned upload in `@platform/files`)
- `mapping_snapshot` JSONB NOT NULL (declarative column → source-block / `summary` mapping, frozen at start)
- `status` TEXT NOT NULL CHECK (`pending`, `scanning`, `preview_ready`, `queued`, `running`, `completed`, `completed_with_errors`, `failed`, `cancelled`)
- `total_rows` INTEGER NOT NULL DEFAULT 0
- `applied_rows` INTEGER NOT NULL DEFAULT 0
- `skipped_rows` INTEGER NOT NULL DEFAULT 0
- `error_rows` INTEGER NOT NULL DEFAULT 0
- `row_errors` JSONB NOT NULL DEFAULT `[]` (capped entry count & sanitized message — no raw sensitive cell dumps)
- `created_by` TEXT NOT NULL (Zitadel user id of admin)
- `started_at` TIMESTAMPTZ
- `completed_at` TIMESTAMPTZ
- `created_at` TIMESTAMPTZ NOT NULL DEFAULT `now()`
- `updated_at` TIMESTAMPTZ NOT NULL DEFAULT `now()`

Before inserting `import_jobs`, `workflow_id` and `file_id` must be validated in the application
layer against `tenant_id` (via `@platform/teams`'s `validateCrossTenantRefs` /
`lookupValidIdsInTable`, returning `422` on mismatch — Postgres FK checks bypass RLS).

Indexes: `tenant_id`, composite `(tenant_id, status, created_at DESC)`, composite `(tenant_id, service_id, created_at DESC)`.
Migration annotations: down-migration comment block, `-- analytics: excluded (transient import job metadata and bounded error diagnostics)`,
`ENABLE` + `FORCE ROW LEVEL SECURITY`, `app_user` grants (`SELECT`, `INSERT`, `UPDATE`, `DELETE`).
GDPR: wired into `apps/worker/src/tenant-purge.ts` (`PURGED_TENANT_TABLES`),
`apps/api/src/services/user-erasure.ts` (`USER_REFERENCE_COLUMNS_HANDLED` for `created_by`), and
`apps/worker/tests/isolation/fixtures/seed-every-tenant-table.sql`.

### HTTP endpoints (all `requireAuth()`, `requireRole("admin")`, rate-limited)

1. `POST /api/v1/imports` — upload CSV/`.xlsx` + `serviceId` + `workflowId` + declarative column
   mapping (Zod-validated). Validates extension/MIME, size cap, tenant ownership of `workflowId` and
   `fileId` (`422`), and that the selected service is `active` with a non-null `source_slug` (`422
SOURCE_NOT_REGISTERED`), stores via `@platform/files` (AV scan queued), creates `import_jobs` row
   (`201`).
2. `POST /api/v1/imports/:id/preview` — dry-run validate every row (requires clean AV scan). Zero
   `entity_instances` writes. Runs synchronously only for small files within a bounded cap; files
   exceeding the preview threshold are queued on the `sheet-import` worker (`202`) so large uploads
   cannot tie up HTTP memory/CPU (R6). Returns summary counts + per-row validation errors (duplicate
   headers, missing required fields, unknown `summary` keys, values > 4000 chars / `summary` > 16 KB,
   invalid `sourceRevision`, duplicate `externalRef` within file, `CONTRACT_VERSION_UNSUPPORTED`).
3. `POST /api/v1/imports/:id/commit` — atomically transitions `preview_ready` → `queued` with a
   conditional update (`WHERE id = $1 AND tenant_id = $2 AND status = 'preview_ready' RETURNING *`,
   returning `409` on concurrent double-click so it cannot queue twice), enqueues a BullMQ job on the
   dedicated `sheet-import` queue, and writes an `admin_audit_log` entry (`202`). Preview counts are
   advisory only — the worker re-validates every row at apply time (R3).
4. `GET /api/v1/imports/:id` — job status, counts, and bounded `row_errors` (`404` on cross-tenant).
5. `GET /api/v1/imports/:id/errors.csv` — streams sanitized error report with CSV formula-injection
   neutralization on **text cells** (prefix `'` when matching `/^[=+\-@\t\r]/` unless the value is a
   plain numeric literal such as `-123.45`, so negative numbers stay numeric) and
   `Content-Security-Policy: sandbox`.

### Async worker (`apps/worker/src/import-worker.ts`)

- Streams/reads rows in bounded chunks (`IMPORT_BATCH_SIZE`) inside `withTenantContext(tenantId, ...)`.
- Resolves `sourceSystem` from `registered_services.source_slug` (re-verifies service is `active` and `source_slug IS NOT NULL`; otherwise fails the job with `SOURCE_NOT_REGISTERED`).
- Applies the **exact same R1–R5 & R12 engine calls as T14**:
  - Create or update by `(tenant_id, workflow_id, source_system, external_ref)`.
  - `older_revision` / `same_revision` skipped and counted on connection health (R14).
  - `SOURCE_REVISION_CONFLICT` / `SOURCE_REF_OPEN` recorded per row (never silently swallowed).
  - Assignee email matched via R12 verified org-directory lookup; misses create unmatched-people rows.
  - Per-row failure never aborts unrelated valid rows.
- Updates progress counters and emits one `admin_audit_log` entry on completion.

## §R Requirements

- **R1 (Admin-only, tenant-scoped):** Only tenant admins may upload, preview, commit, read, or
  download imports. Cross-tenant access returns `404` (never `403`).
- **R2 (T14 parity — no bypass):** Every imported row obeys R1–R5, R11, R12, R14, and R15.
  `sourceSystem` is never taken from a sheet column.
- **R3 (Dry-run safety & commit re-validation):** Preview performs zero writes to `entity_instances`
  or `workflow_events`; its counts are advisory only. `commit` performs a conditional update
  (`WHERE status = 'preview_ready'`) so a double-click cannot enqueue twice, and the worker
  re-validates every row at apply time against current workflow, service, and record state.
- **R4 (Parser hardening):** Rejects `.xlsm`, macros, oversized files/rows/cells, `.xlsx` uploads
  whose uncompressed size exceeds `IMPORT_MAX_UNCOMPRESSED_BYTES` (zip-bomb guard, checked before /
  during decompression alongside entry-count and ratio caps), duplicate headers, invalid UTF-8, and
  non-https `sourceUrl`. Neutralizes formula-injection prefixes on text cells in any exported error
  CSV (leaving plain numeric literals such as `-45.67` unprefixed).
- **R5 (AV & storage safety):** Bytes flow through `@platform/files` + ClamAV. Commit requires
  `scan_status = 'clean'` and refuses every other status (`pending`, `quarantined`, `scan_failed`,
  `deleted`, `unscanned`). Dev-only exception: when `SKIP_AV_SCAN=true` outside production, files
  stored as `unscanned` may be imported; production always requires `clean`.
- **R6 (Bounded resources & performance):** Streaming/chunked processing on a dedicated BullMQ queue
  with configurable caps from `@platform/config`; HTTP requests never parse large files inline.
- **R7 (Audit & privacy):** Upload, commit, and completion are recorded in `admin_audit_log`.
  `row_errors` never dump raw `pii`/`financial` field values. Retention sweep deletes old import jobs
  after `IMPORT_RETENTION_DAYS`.
- **R8 (GDPR & RLS):** `import_jobs` has RLS enabled + forced, explicit `WHERE tenant_id = ?` in
  every query, and passes both erasure coverage guards and real-Postgres isolation tests.

## §V Invariants

- V1: `sourceSystem` comes exclusively from `registered_services.source_slug`, never the file.
- V2: Dry-run preview never mutates work items; `commit` is conditional (`status = 'preview_ready'`)
  and the worker re-validates every row at apply time.
- V3: In production, only files with `scan_status = 'clean'` may be committed (`pending`,
  `quarantined`, `scan_failed`, `deleted`, and `unscanned` are refused); `unscanned` is allowed only
  when dev-only `SKIP_AV_SCAN=true` outside production.
- V4: Formula-injection prefixes are neutralized on text cells in exported error CSVs (plain numeric
  literals such as `-45.67` remain numeric).
- V5: Every row obeys the same R3 copied-field caps and R5 revision ordering as API/webhook writes.

## §STRIDE Abuse cases

| threat                 | abuse case                                                                        | blocked by                                                                                                                                                           |
| ---------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| spoofing               | CSV includes a `sourceSystem` column claiming another product's slug              | column ignored/rejected; `sourceSystem` comes from selected `registered_services.source_slug` (R2, V1)                                                               |
| tampering              | malicious `.xlsm` macro or XML bomb / formula injection                           | `.xlsm` rejected; `exceljs` safe read; formula-injection neutralization on export; ClamAV scan (R4, R5, V4)                                                          |
| tampering              | re-uploading stale sheet overwrites newer source data                             | R5 `sourceRevision` ordering; older/equal rows skipped and counted on health (R2, V5)                                                                                |
| repudiation            | admin denies importing bad rows                                                   | `admin_audit_log` records upload, commit, completion, actor, service, workflow, and counts (R7)                                                                      |
| information disclosure | cross-tenant user guesses an `import_jobs.id`                                     | explicit `WHERE tenant_id = ?` + RLS; returns `404` (R1, R8)                                                                                                         |
| information disclosure | error report CSV leaks `pii`/`financial` values from failed rows                  | `row_errors` stores row number + column name + error code only (R7)                                                                                                  |
| denial of service      | 500 MB / 1M row upload or small `.xlsx` zip bomb exhausts API memory              | `IMPORT_MAX_FILE_BYTES`, `IMPORT_MAX_UNCOMPRESSED_BYTES`, `IMPORT_MAX_ROWS`, `IMPORT_BATCH_SIZE` (`@platform/config`), dedicated BullMQ worker, rate limits (R4, R6) |
| elevation of privilege | agent or partner key invokes import route; or import triggers deciding transition | `requireRole("admin")`; worker runs as `service:<id>` with D9 `servicePermitted` enforced (R1, R2)                                                                   |

## §T Tasks (gated on T14 `#1609`)

| id    | task                                                                                                                                                                 | status | depends      |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------------ |
| T16.1 | Spec review & human sign-off on `docs/specs/sheet-csv-import.md`                                                                                                     | todo   | —            |
| T16.2 | Migration `import_jobs` + Drizzle schema + `tenant-purge.ts` + `user-erasure.ts` + seed fixture                                                                      | todo   | T14, T16.1   |
| T16.3 | `@platform/config` limits (incl. `IMPORT_MAX_UNCOMPRESSED_BYTES`) + streaming CSV / safe `.xlsx` (`exceljs`) parser + zip-bomb & formula neutralization + unit tests | todo   | T16.1        |
| T16.4 | API routes (`upload`, `preview`, `commit`, `status`, `errors.csv`) + error handler + rate limits                                                                     | todo   | T16.2, T16.3 |
| T16.5 | BullMQ `import-worker.ts` reusing T14 mapping, R1–R5/R12/R14 + audit logging                                                                                         | todo   | T16.4        |
| T16.6 | Admin-UI upload, column mapping, dry-run preview, status + 11 locale files                                                                                           | todo   | T16.4        |
| T16.7 | Integration + real-Postgres RLS isolation tests (`tests/isolation/`) + `/security-review`                                                                            | todo   | T16.4–T16.6  |

## §B Bugs / Backprop Log

| id  | what failed | root cause | promoted to §V? |
| --- | ----------- | ---------- | --------------- |
