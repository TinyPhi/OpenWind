# 2026-12-27 — identity adapter S4: the organisation calls (#1642)

The five organisation functions `@platform/auth` exports now ask the selected adapter, so callers and their tests are
unchanged; the org-directory importer reaches the adapter through the same export. `deleteOrg` answers "not removed" for
an adapter that cannot delete organisations (ADR-032 Decision 5). The removal-path inventory test gains the new file.

Not built: skipping sandbox user creation for an adapter that cannot create users, with an outstanding item. No adapter
lacks it, and `identity:outstanding` lists purged tenants from the database, so recording one needs a schema change that
this slice rules out.
