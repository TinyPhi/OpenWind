/**
 * request-kind.ts — centralized AuditAction -> read/write classification.
 *
 * Mirrors outcome.ts's own exhaustiveness pattern exactly: every new
 * AuditAction value must be added to WRITE_ACTIONS or left to the default
 * "read" classification in the same commit that adds it to the union in
 * index.ts, per that file's own "extend the TS union + the DB CHECK
 * constraint in the same commit" rule.
 */

import type { AuditAction } from "./index.js";

export type AuditRequestKind = "read" | "write";

// Everything that isn't listed here classifies as "read" by
// classifyRequestKind's default branch -- explicit allow-list of the writes,
// not the reads, since new actions are far more often reads (list/describe/
// download endpoints) than mutations.
const ALL_AUDIT_ACTIONS_EXHAUSTIVE: Record<AuditAction, true> = {
  created: true,
  updated: true,
  deleted: true,
  transitioned: true,
  restored: true,
  "purge.completed": true,
  "purge.failed": true,
  "tag.resolved_existing_access": true,
  "tag.auto_granted": true,
  "tag.access_request_created": true,
  "tag.fallback": true,
  "tag.resolution_failed": true,
  "tag.misuse_rate_capped": true,
  "transition.executed": true,
  "transition.access_denied": true,
  "comment.created": true,
  "comment.access_denied": true,
  "child.created": true,
  "child.access_denied": true,
  "attachment.referenced": true,
  "attachment.reference_denied": true,
  "attachment.quarantined": true,
  "attachment.scan_failed": true,
  "ticket.viewed": true,
  "ticket.view_denied": true,
  "ticket.listed": true,
  "workflow.listed": true,
  "workflow_fields.listed": true,
  "attachment.downloaded": true,
  "attachment.download_denied": true,
  "oncall.auto_assigned": true,
  "oncall.no_schedule": true,
  "oncall.skipped_explicit_assignee": true,
  "label.assigned": true,
  "label.removed": true,
  "notification.dispatched": true,
  "notification.channel_failed": true,
  "schedule.ticket_created": true,
  "schedule.execution_failed": true,
  "schedule.execution_skipped": true,
  "schedule.rule_paused": true,
  "schedule.rule_resumed": true,
  "schedule.rule_archived": true,
  // Not added to WRITE_ACTIONS below: a query and an export both only read
  // ticket data.
  "reporting.query_executed": true,
  "reporting.exported": true,
  // Minting a pass to view a dashboard reads data; refusing one reads none.
  "reporting.guest_token_issued": true,
  "reporting.guest_token_denied": true,
  // #638 entity-list exports: reads (default kind), like reporting.exported.
  "export.requested": true,
  "export.completed": true,
  "export.failed": true,
  // #693: fetching an export's URL, or being refused it, only reads data.
  "export.downloaded": true,
  "export.download_denied": true,
  "org_directory.sync_completed": true,
  "org_directory.sync_failed": true,
  "sandbox.provisioning_completed": true,
  "sandbox.provisioning_failed": true,
  "sandbox.reset_completed": true,
  "sandbox.reset_failed": true,
  "sandbox.delete_completed": true,
  "sandbox.delete_failed": true,
  "access.granted": true,
  "access.updated": true,
  "access.revoked": true,
  "workflow.admins_updated": true,
  "workflow.transition_roles_updated": true,
  "workflow.transition_conditions_updated": true,
  "workflow.state_overridden": true,
  "workflow.override_policy_updated": true,
  "superset_erasure.completed": true,
  "superset_erasure.failed": true,
  "superset_erasure.breached": true,
  "superset_erasure.not_owed": true,
  "workflow.state_added": true,
  "workflow.state_updated": true,
  "workflow.state_removed": true,
  "workflow.sla_hours_updated": true,
  "workflow.transition_added": true,
  "workflow.transition_removed": true,
  "workflow.transition_service_permitted_updated": true,
  "workflow.copied_fields_updated": true,
  "source.updated": true,
  "source.revision_reset": true,
  "entity_field.added": true,
  "entity_field.updated": true,
  "entity_field.removed": true,
  "pack.applied": true,
  "pack.owner_reassigned": true,
  "data_register.entry_written": true,
  "data_register.entry_retired": true,
  "unmatched_person.resolved": true,
  "workflow.transition_outcome_updated": true,
  "event_subscription.created": true,
  "event_subscription.updated": true,
  "event_subscription.approved": true,
  "event_subscription.disabled": true,
  "event_subscription.enabled": true,
  "event_subscription.secret_rotated": true,
  "event_subscription.deleted": true,
  "event_subscription.tested": true,
};

export const ALL_AUDIT_ACTIONS_FOR_REQUEST_KIND: readonly AuditAction[] =
  Object.keys(ALL_AUDIT_ACTIONS_EXHAUSTIVE) as AuditAction[];

// Every action that represents a mutation attempt (allowed or denied) on
// tenant data. AV-scan outcomes (quarantined/scan_failed) are an async
// worker's own status update on an already-accepted upload, not a
// third-party caller's request -- classified "write" since they do mutate
// the attachment's state, but they never appear in the third-party access
// logs screen anyway (actor_type is 'system', not 'api_key', for those two).
const WRITE_ACTIONS: ReadonlySet<AuditAction> = new Set<AuditAction>([
  "created",
  "updated",
  "deleted",
  "transitioned",
  "restored",
  "purge.completed",
  "purge.failed",
  "tag.resolved_existing_access",
  "tag.auto_granted",
  "tag.access_request_created",
  "tag.fallback",
  "tag.resolution_failed",
  "tag.misuse_rate_capped",
  "attachment.quarantined",
  "attachment.scan_failed",
  "transition.executed",
  "transition.access_denied",
  "comment.created",
  "comment.access_denied",
  "child.created",
  "child.access_denied",
  "attachment.referenced",
  "attachment.reference_denied",
  // oncall.auto_assigned mutates the ticket's assignee; the other two are
  // written at the same decision point (a team_id-change event) even though
  // no assignee mutation happens on that particular outcome -- classified
  // "write" for consistency with where they appear in the automation flow.
  "oncall.auto_assigned",
  "oncall.no_schedule",
  "oncall.skipped_explicit_assignee",
  "label.assigned",
  "label.removed",
  "notification.dispatched",
  "notification.channel_failed",
  "schedule.ticket_created",
  "schedule.execution_failed",
  "schedule.execution_skipped",
  "schedule.rule_paused",
  "schedule.rule_resumed",
  "schedule.rule_archived",
  // An admin-triggered tree rebuild, completed or failed mid-run -- a
  // mutation (attempt), same reasoning as schedule.execution_failed.
  "org_directory.sync_completed",
  "org_directory.sync_failed",
  // Provisioning creates a tenant row + Zitadel org/accounts -- a mutation
  // regardless of whether the job ultimately succeeded or failed partway.
  "sandbox.provisioning_completed",
  "sandbox.provisioning_failed",
  // Reset wipes and re-seeds a tenant's business data -- a mutation regardless of whether
  // the job ultimately succeeded or failed partway, same reasoning as provisioning above.
  "sandbox.reset_completed",
  "sandbox.reset_failed",
  // Delete removes the Zitadel org and initiates OpenWind-side deletion -- a mutation
  // regardless of outcome, same reasoning as reset/provisioning above.
  "sandbox.delete_completed",
  "sandbox.delete_failed",
  // Grant, level change or revocation of access, and workflow admin / transition-role edits.
  "access.granted",
  "access.updated",
  "access.revoked",
  "workflow.admins_updated",
  "workflow.transition_roles_updated",
  "workflow.transition_conditions_updated",
  "workflow.state_overridden",
  "workflow.override_policy_updated",
  "workflow.state_added",
  "workflow.state_updated",
  "workflow.state_removed",
  "workflow.sla_hours_updated",
  "workflow.transition_added",
  "workflow.transition_removed",
  "workflow.transition_service_permitted_updated",
  "workflow.copied_fields_updated",
  "source.updated",
  "source.revision_reset",
  "entity_field.added",
  "entity_field.updated",
  "entity_field.removed",
  "pack.applied",
  "pack.owner_reassigned",
  "data_register.entry_written",
  "data_register.entry_retired",
  "unmatched_person.resolved",
  "workflow.transition_outcome_updated",
  "event_subscription.created",
  "event_subscription.updated",
  "event_subscription.approved",
  "event_subscription.disabled",
  "event_subscription.enabled",
  "event_subscription.secret_rotated",
  "event_subscription.deleted",
  "event_subscription.tested",
  // Erasing personal data from Superset deletes rows; a breach marker records that it did not finish.
  "superset_erasure.completed",
  "superset_erasure.failed",
  "superset_erasure.breached",
  "superset_erasure.not_owed",
]);

/**
 * Classifies an AuditAction as a "read" (view/list/download, including a
 * denied attempt at one) or a "write" (create/update/transition/comment/
 * etc., including a denied attempt at one).
 */
export function classifyRequestKind(action: AuditAction): AuditRequestKind {
  return WRITE_ACTIONS.has(action) ? "write" : "read";
}

/** The full set of AuditAction values classified under the given kind -- used to build a `type` DB filter (kind itself is derived, never stored). */
export function actionsForRequestKind(kind: AuditRequestKind): AuditAction[] {
  return ALL_AUDIT_ACTIONS_FOR_REQUEST_KIND.filter(
    (a) => classifyRequestKind(a) === kind,
  );
}
