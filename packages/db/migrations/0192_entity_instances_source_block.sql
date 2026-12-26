-- analytics: excluded (source_system, external_ref, source_url, source_version, source_revision,
-- source_updated_at and closed_at: identifiers and links of another system's records, plus a close
-- time; no ADR-019 grant change. closed_at may be granted later by its own change)
--
-- ============================================================
-- Migration: 0192_entity_instances_source_block
-- Integration contract T3, PR A (docs/specs/integration-contract.md C1, R2, V3; ADR-012 Amendment 2 C1):
-- the source block as platform columns on every work item, its own closed_at, and the partial unique
-- index that holds at most one open, not deleted, work item per (tenant, workflow, source_system,
-- external_ref).
-- ============================================================
--
-- DOWN MIGRATION (rollback):
--   DROP TRIGGER IF EXISTS workflow_states_insert_closed_at ON workflow_states;
--   DROP TRIGGER IF EXISTS workflow_states_cascade_closed_at ON workflow_states;
--   DROP FUNCTION IF EXISTS cascade_workflow_state_closed_at();
--   DROP TRIGGER IF EXISTS entity_instances_set_closed_at ON entity_instances;
--   DROP FUNCTION IF EXISTS set_entity_instance_closed_at();
--   DROP INDEX IF EXISTS entity_instances_open_source_ref_uidx;
--   ALTER TABLE entity_instances
--     DROP CONSTRAINT IF EXISTS entity_instances_source_block_check,
--     DROP COLUMN IF EXISTS closed_at, DROP COLUMN IF EXISTS source_updated_at,
--     DROP COLUMN IF EXISTS source_revision, DROP COLUMN IF EXISTS source_version,
--     DROP COLUMN IF EXISTS source_url, DROP COLUMN IF EXISTS external_ref,
--     DROP COLUMN IF EXISTS source_system;
-- Nothing writes a source block before PR B, so a rollback before then loses no data.
--
-- RLS: no new table. The columns are on entity_instances, whose tenant policies cover every column.
-- Both trigger functions are SECURITY INVOKER (the default), so their reads of workflow_states and
-- their writes to entity_instances run under the caller's role and tenant context, and RLS applies.
-- No column holds a user id, so ADR-015 erasure needs no change; a tenant purge deletes the rows.
--
-- closed_at is owned by the trigger (decision recorded in the PR, 2026-12-26). It is set when the item's
-- current_state is a terminal state of its own workflow and empty otherwise, on INSERT and on every
-- UPDATE that changes current_state, workflow_id or closed_at itself. That covers every state write
-- (executeTransition and overrideWorkflowState through commitStateChange, so single, automation and
-- SLA transitions; the bulk state route; the direct state write in updateEntity; createEntity; the
-- child reset; set-child-status; the state-rename cascade) and any future one, raw SQL included.
-- An item with no workflow, or in a state with no workflow_states row, is open (NULL).
-- An item moving between two terminal states keeps its first close time.
-- A write to closed_at alone is recomputed, so nothing can set a value that disagrees with the state.
-- An UPDATE that touches none of the three costs no lookup.
--
-- A state's is_terminal changing, or a state row inserted under a name items carry, cascades to the
-- items in that state (the triggers on workflow_states). If turning a
-- state non-terminal, or a transition out of a terminal state, would give a source pair a second open
-- item, the unique index refuses it (23505 on entity_instances_open_source_ref_uidx); the API maps that
-- to 409 SOURCE_REF_OPEN and nothing changes.
--
-- Backfill: items already in a terminal state get closed_at = updated_at, an approximation (the last
-- write is usually the close). It runs before the trigger exists, or the trigger would stamp now().
--
-- Locking: entity_instances is a LARGE_TABLES table.
--   - ADD COLUMN (nullable, no default) is a catalogue change under ACCESS EXCLUSIVE, no rewrite.
--   - ADD CONSTRAINT ... CHECK takes ACCESS EXCLUSIVE and scans the table to validate; every existing
--     row has all seven columns NULL, so it passes. The runner applies every pending file in one
--     transaction, so NOT VALID + VALIDATE would not shorten the hold.
--   - The backfill UPDATE takes row locks on the items in a terminal state only (it has a WHERE). Each
--     row it writes also runs entity_instances_set_reporting_projections (0121, BEFORE INSERT OR UPDATE
--     with no column list), so its time grows with the number of closed items, all inside the run's
--     hold of ACCESS EXCLUSIVE from ADD COLUMN. If a deployment has many closed items, check the count
--     first (SELECT count(*) of the backfill's WHERE) and deploy at a quiet time.
--   - CREATE TRIGGER takes SHARE ROW EXCLUSIVE, catalogue only.
--   - CREATE UNIQUE INDEX takes SHARE (writes wait, reads do not) while it builds; the predicate
--     excludes every existing row (source_system IS NULL), but the build still scans the table.
--   All of these are held until the migration run commits. lock_timeout bounds the wait to take them;
--   deploy at a quiet time, as for 0189 and 0191. workflow_states is configuration, a few rows per
--   workflow, and is not a large table.

SET LOCAL lock_timeout = '5s';

-- ── 1. Columns ────────────────────────────────────────────────────────────────
ALTER TABLE entity_instances
  ADD COLUMN IF NOT EXISTS source_system text,
  ADD COLUMN IF NOT EXISTS external_ref text,
  ADD COLUMN IF NOT EXISTS source_url text,
  ADD COLUMN IF NOT EXISTS source_version text,
  ADD COLUMN IF NOT EXISTS source_revision bigint,
  ADD COLUMN IF NOT EXISTS source_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS closed_at timestamptz;

-- The required fields of the source block (spec §I) are set together or not at all; the optional
-- ones exist only with them. Caps are the §I limits; the route checks them first with a clearer error.
ALTER TABLE entity_instances
  ADD CONSTRAINT entity_instances_source_block_check CHECK (
    (
      source_system IS NULL AND external_ref IS NULL AND source_version IS NULL
      AND source_revision IS NULL AND source_url IS NULL AND source_updated_at IS NULL
    )
    OR (
      source_system IS NOT NULL AND external_ref IS NOT NULL AND source_version IS NOT NULL
      AND source_revision IS NOT NULL
      AND char_length(source_system) BETWEEN 1 AND 64
      AND char_length(external_ref) BETWEEN 1 AND 256
      AND char_length(source_version) BETWEEN 1 AND 128
      AND source_revision >= 1
      AND (source_url IS NULL OR (char_length(source_url) <= 2048 AND source_url LIKE 'https://%'))
    )
  );

COMMENT ON COLUMN entity_instances.source_system IS
  'The creating registered service''s source_slug (integration contract D3). Never taken from a request.';
COMMENT ON COLUMN entity_instances.closed_at IS
  'Set while current_state is a terminal state of the item''s workflow, NULL otherwise. Maintained by '
  'trigger (set_entity_instance_closed_at); never written by application code.';

-- ── 2. Backfill, before the trigger exists ───────────────────────────────────
UPDATE entity_instances ei
   SET closed_at = ei.updated_at
  FROM workflow_states ws
 WHERE ws.workflow_id = ei.workflow_id
   AND ws.tenant_id = ei.tenant_id
   AND ws.name = ei.current_state
   AND ws.is_terminal
   AND ei.closed_at IS NULL;

-- ── 3. closed_at follows the state on every write ────────────────────────────
CREATE OR REPLACE FUNCTION set_entity_instance_closed_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  terminal boolean;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.current_state IS NOT DISTINCT FROM OLD.current_state
     AND NEW.workflow_id IS NOT DISTINCT FROM OLD.workflow_id
     AND NEW.closed_at IS NOT DISTINCT FROM OLD.closed_at THEN
    RETURN NEW;
  END IF;

  SELECT ws.is_terminal INTO terminal
    FROM workflow_states ws
   WHERE ws.workflow_id = NEW.workflow_id
     AND ws.tenant_id = NEW.tenant_id
     AND ws.name = NEW.current_state;

  IF coalesce(terminal, false) THEN
    IF TG_OP = 'UPDATE' THEN
      NEW.closed_at := coalesce(OLD.closed_at, now());
    ELSE
      NEW.closed_at := now();
    END IF;
  ELSE
    NEW.closed_at := NULL;
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS entity_instances_set_closed_at ON entity_instances;
CREATE TRIGGER entity_instances_set_closed_at
  BEFORE INSERT OR UPDATE ON entity_instances
  FOR EACH ROW
  EXECUTE FUNCTION set_entity_instance_closed_at();

-- A state turned terminal closes the items in it, and one turned non-terminal reopens them. A state
-- row inserted under a name items already carry (the canvas save and module seeds delete and re-add
-- steps) does the same, so the items follow the new row's is_terminal. The write to closed_at is only
-- a nudge: the trigger above recomputes the value from the state, keeping an earlier close time.
-- Deleting a state row leaves its items' closed_at as it was: reopening them there would make a
-- delete-and-re-add-as-terminal in one save collide on the unique index before the re-add, since the
-- index cannot be deferred. The insert, or the item's next state write, recomputes it.
CREATE OR REPLACE FUNCTION cascade_workflow_state_closed_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE entity_instances
     SET closed_at = CASE WHEN NEW.is_terminal THEN coalesce(closed_at, now()) ELSE NULL END
   WHERE tenant_id = NEW.tenant_id
     AND workflow_id = NEW.workflow_id
     AND current_state = NEW.name
     AND (closed_at IS NULL) = NEW.is_terminal;
  RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS workflow_states_cascade_closed_at ON workflow_states;
CREATE TRIGGER workflow_states_cascade_closed_at
  AFTER UPDATE OF is_terminal ON workflow_states
  FOR EACH ROW
  WHEN (OLD.is_terminal IS DISTINCT FROM NEW.is_terminal)
  EXECUTE FUNCTION cascade_workflow_state_closed_at();

DROP TRIGGER IF EXISTS workflow_states_insert_closed_at ON workflow_states;
CREATE TRIGGER workflow_states_insert_closed_at
  AFTER INSERT ON workflow_states
  FOR EACH ROW
  EXECUTE FUNCTION cascade_workflow_state_closed_at();

-- ── 4. At most one open, not deleted, work item per source pair (V3) ─────────
-- source_system IS NOT NULL keeps every work item without a source block out of the index.
CREATE UNIQUE INDEX IF NOT EXISTS entity_instances_open_source_ref_uidx
  ON entity_instances (tenant_id, workflow_id, source_system, external_ref)
  WHERE closed_at IS NULL AND deleted_at IS NULL AND source_system IS NOT NULL;

SET LOCAL lock_timeout = DEFAULT;
