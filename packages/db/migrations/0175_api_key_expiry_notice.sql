-- Migration: 0175_api_key_expiry_notice
-- analytics: excluded (one nullable column on api_keys, which is not an analytics relation)
--
-- #1254. A partner integration breaks when its API key expires and nobody was told. The worker now
-- sends the key's creator one in-app notification and e-mail at 14 days and again at 3 days before
-- expiry (apps/worker/src/api-key-expiry-worker.ts).
--
-- expiry_notice_days is the once-only marker: the tightest threshold (14 or 3) already notified for
-- this key. NULL means no notice yet. A key's expires_at can only be shortened after it is created
-- (the rotate route sets the old key's expiry to the end of the overlap window), never extended, so
-- one column is enough: the marker only ever has to move towards a tighter threshold. A change that
-- extended an expiry would have to clear the marker, or the notices for the new date would be skipped. The worker claims a threshold with a conditional UPDATE in the same transaction that
-- writes the notification, so two worker instances cannot both send it.
--
-- api_keys already grants app_user table-level SELECT/INSERT/UPDATE/DELETE (0001), so the new
-- column needs no grant. No route returns it: every api_keys read in apps/api lists its columns.
--
-- notifications.type is a CHECK enum and a mocked-DB unit test cannot see it (see 0104's comment), so
-- the new type is added here. Re-lists every value from 0160_oncall_rotations.sql, the constraint
-- this builds on.
--
-- Rollback:
-- ALTER TABLE notifications DROP CONSTRAINT notifications_type_check;
-- ALTER TABLE notifications ADD CONSTRAINT notifications_type_check CHECK (type IN ('entity.assigned', 'comment.mentioned', 'comment.mention_access_granted', 'comment.replied', 'access.granted', 'access.revoked', 'workflow.sla_breached', 'system.error', 'automation.notify', 'ticket.alert', 'access.updated', 'workflow.transitioned', 'entity.updated', 'entity.due_date_approaching', 'access_request.created', 'access_request.updated', 'entity.unassigned', 'oncall.backup_tagged', 'ticket.severity_notification', 'oncall.rotation_notice'));
-- ALTER TABLE api_keys DROP COLUMN IF EXISTS expiry_notice_days;
-- (delete any api_key.expiring notifications first, or the restored constraint will fail)

ALTER TABLE api_keys ADD COLUMN expiry_notice_days smallint;

ALTER TABLE notifications DROP CONSTRAINT notifications_type_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_type_check CHECK (type IN (
  'entity.assigned',
  'comment.mentioned',
  'comment.mention_access_granted',
  'comment.replied',
  'access.granted',
  'access.revoked',
  'workflow.sla_breached',
  'system.error',
  'automation.notify',
  'ticket.alert',
  'access.updated',
  'workflow.transitioned',
  'entity.updated',
  'entity.due_date_approaching',
  'access_request.created',
  'access_request.updated',
  'entity.unassigned',
  'oncall.backup_tagged',
  'ticket.severity_notification',
  'oncall.rotation_notice',
  'api_key.expiring'
));
