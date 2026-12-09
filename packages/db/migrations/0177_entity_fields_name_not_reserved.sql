-- Migration: 0177_entity_fields_name_not_reserved
-- analytics: excluded (no new table: a CHECK constraint on entity_fields)
--
-- DOWN MIGRATION (rollback):
--   ALTER TABLE entity_fields DROP CONSTRAINT entity_fields_name_not_reserved;
--
-- Keys that start with two underscores in a record's `fields` belong to the engine: `__accessUsers`
-- (ADR-006) and, with the line-items field (ADR-026), `__rev`, the per-table revision. A field an admin
-- defines with such a name would share its key with the engine's, and a write to it would overwrite
-- the revision map. `addEntityField` already refuses these names (isReservedFieldName: a leading `__`,
-- `prototype`, `constructor`), but module seed SQL inserts into entity_fields without going through the
-- engine, so only the database can refuse them for every writer (#1311, from the #1306 review).
--
-- Locking: entity_fields holds a few thousand rows at most (a few hundred per tenant, capped at 200 per
-- type), so adding the constraint scans it for a moment under a lock that the table's own writers
-- (field definitions) hardly contend for. If a row already breaks the rule the migration fails and names
-- it; none can exist from the engine, and no shipped seed uses such a name.
ALTER TABLE entity_fields
  ADD CONSTRAINT entity_fields_name_not_reserved
  CHECK (name !~ '^__' AND name NOT IN ('prototype', 'constructor'));
