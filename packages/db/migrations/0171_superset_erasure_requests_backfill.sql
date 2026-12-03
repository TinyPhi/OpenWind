-- ============================================================
-- Migration: 0171_superset_erasure_requests_backfill
-- #1212 -- docs/specs/superset-erasure-requests.md (R5)
-- ============================================================
-- analytics: excluded (data backfill into superset_erasure_requests, no new table)
--
-- DOWN MIGRATION (rollback): none needed. Rows it inserted are ordinary requests; to remove them
-- before the worker closes them: DELETE FROM superset_erasure_requests WHERE state <> 'completed';
-- (as a superuser; app_user cannot DELETE).
--
-- Opens a request for every erasure the audit-based reconcile sweep sees as unfinished today, so
-- the sweep that switches to the table in the next release loses nothing: a `deleted` user row with
-- metadata.wasMember = true, and a `purge.completed` tenant row, each with no later
-- `superset_erasure.completed` for the same resource (a completed tenant erasure closes the
-- tenant's user rows too). A terminal `superset_erasure.failed` row (any status except
-- 'unverified') after it makes the request 'failed'; a `superset_erasure.breached` marker naming
-- the row gives breached_at.
--
-- Only on a deployment that has used Superset (any superset_erasure.* or reporting.* audit row), so
-- one that never had it does not gain rows that hold user ids for nothing. Only rows still inside
-- the 90-day retention window exist to read, which is the same set the sweep sees. Idempotent:
-- ON CONFLICT leaves a request that already exists alone. Runs as the migration owner, which is
-- not subject to RLS on these tables (no FORCE ROW LEVEL SECURITY).

WITH used_superset AS (
  SELECT 1
  FROM admin_audit_log
  WHERE action LIKE 'superset\_erasure.%' OR action LIKE 'reporting.%'
  LIMIT 1
),
open_rows AS (
  SELECT a.id, a.tenant_id, a.resource_type, a.resource_id, a.created_at,
         a.metadata->>'userId' AS subject
  FROM admin_audit_log a
  WHERE EXISTS (SELECT 1 FROM used_superset)
    AND (
      (a.resource_type = 'user' AND a.action = 'deleted' AND a.metadata->>'wasMember' = 'true')
      OR (a.resource_type = 'tenant' AND a.action = 'purge.completed')
    )
    AND NOT EXISTS (
      SELECT 1 FROM admin_audit_log s
      WHERE s.tenant_id = a.tenant_id
        AND s.action = 'superset_erasure.completed'
        AND s.created_at >= a.created_at
        AND (
          (s.resource_type = a.resource_type AND s.resource_id = a.resource_id)
          OR (a.resource_type = 'user' AND s.resource_type = 'tenant')
        )
    )
),
-- One request per user (or tenant): the earliest unfinished episode, which is when the clock started.
first_open AS (
  SELECT DISTINCT ON (tenant_id, resource_type, resource_id) *
  FROM open_rows
  WHERE resource_type = 'tenant' OR (subject IS NOT NULL AND subject <> '')
  ORDER BY tenant_id, resource_type, resource_id, created_at ASC
)
INSERT INTO superset_erasure_requests
  (tenant_id, kind, subject, subject_hash, requested_at, state, failed_at, breached_at)
SELECT
  f.tenant_id,
  f.resource_type,
  CASE WHEN f.resource_type = 'user' THEN f.subject END,
  CASE WHEN f.resource_type = 'user' THEN f.resource_id END,
  f.created_at,
  CASE WHEN fail.created_at IS NULL THEN 'open' ELSE 'failed' END,
  fail.created_at,
  breach.created_at
FROM first_open f
LEFT JOIN LATERAL (
  SELECT x.created_at
  FROM admin_audit_log x
  WHERE x.tenant_id = f.tenant_id
    AND x.resource_type = f.resource_type
    AND x.resource_id = f.resource_id
    AND x.action = 'superset_erasure.failed'
    AND x.created_at >= f.created_at
    AND (x.metadata->>'status' IS NULL OR x.metadata->>'status' <> 'unverified')
  ORDER BY x.created_at DESC
  LIMIT 1
) fail ON true
LEFT JOIN LATERAL (
  SELECT x.created_at
  FROM admin_audit_log x
  WHERE x.tenant_id = f.tenant_id
    AND x.resource_type = f.resource_type
    AND x.resource_id = f.resource_id
    AND x.action = 'superset_erasure.breached'
    AND x.metadata->>'sourceAuditId' = f.id::text
  ORDER BY x.created_at ASC
  LIMIT 1
) breach ON true
ON CONFLICT ("tenant_id", "kind", "subject_hash") WHERE "state" <> 'completed' DO NOTHING;
