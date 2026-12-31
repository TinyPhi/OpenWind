/**
 * Which outbox event types each poller claims. The pollers and the retention sweep read the same
 * lists, so the sweep knows which delivery markers a row of a type can ever get. A type in neither
 * list belongs to another consumer (the SLA, due date and alert schedulers) or to none.
 */

import { OUTBOUND_HANDOFF_EVENT } from "@platform/automation-engine";

// The exact literals of TriggerEventSchema's discriminated union
// (packages/automation-engine/src/event-schemas.ts), plus the outbound handoff, which the poller
// turns into a "notify-outbound" job (#1695). Claimed by outbox-poller.ts: `delivered_at`.
export const AUTOMATION_EVENT_TYPES = [
  "workflow.transitioned",
  "workflow.sla_breached",
  "entity.created",
  "entity.assigned",
  "entity.unassigned",
  "entity.updated",
  "entity.due_date_overdue",
  OUTBOUND_HANDOFF_EVENT,
] as const;

// The 8 trigger types the in-app notification hub cares about
// (docs/specs/in-app-notification-hub.md), plus the 3 ticket-room-only event
// types added for docs/specs/ticket-live-updates.md — these 3 have no inbox
// notification recipients of their own (resolveRecipients' default case
// returns []), but still need to reach notification-worker.ts so it can fire
// the room-scoped live push. Positive allowlist, matching outbox-poller.ts's
// own convention — a new outbox event type is excluded by default rather
// than silently claimed and mishandled.
// Claimed by notification-poller.ts: `notified_delivered_at`.
export const NOTIFICATION_EVENT_TYPES = [
  "entity.assigned",
  "entity.unassigned",
  "entity.updated",
  "comment.mentioned",
  "comment.mention_access_granted",
  "comment.replied",
  "access.granted",
  "access.revoked",
  "access.updated",
  "workflow.transitioned",
  "workflow.sla_breached",
  "entity.due_date_approaching",
  "system.error",
  "comment.created",
  "access_request.created",
  "access_request.updated",
  "ticket.severity_changed",
] as const;

// Old rows of these types are still read: the due date workers look for one before they write
// another, so a ticket restored or re-queued later does not raise the same date twice. Not swept.
const READ_BACK_EVENT_TYPES: readonly string[] = [
  "entity.due_date_overdue",
  "entity.due_date_approaching",
];

/**
 * Types only the automation poller claims: `delivered_at` alone says such a row is done. That holds
 * for the outbound handoff too: once its job is queued nothing reads the row again.
 */
export const SWEPT_AUTOMATION_ONLY_TYPES: readonly string[] =
  AUTOMATION_EVENT_TYPES.filter(
    (t) =>
      !(NOTIFICATION_EVENT_TYPES as readonly string[]).includes(t) &&
      !READ_BACK_EVENT_TYPES.includes(t),
  );

/** Types only the notification poller claims: `notified_delivered_at` alone says it is done. */
export const SWEPT_NOTIFICATION_ONLY_TYPES: readonly string[] =
  NOTIFICATION_EVENT_TYPES.filter(
    (t) =>
      !(AUTOMATION_EVENT_TYPES as readonly string[]).includes(t) &&
      !READ_BACK_EVENT_TYPES.includes(t),
  );
