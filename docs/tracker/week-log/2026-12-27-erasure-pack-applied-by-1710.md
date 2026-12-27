# 2026-12-27 — erasure and `tenant_pack_versions.applied_by` (#1710)

Decided on #1540 (ADR-022 Amendment 3, proposed in #1711): the column stays as history on a pack owner reassignment, and per-user erasure
redacts it. The erasure statement filters on the tenant, the coverage guard's name pattern now includes
`applied_by`, and the every-table seed carries a user id in the column so the coverage test proves the redaction.

The user data export now includes the pack version records a person applied, as the export coverage guard requires for
every column that erasure handles.
