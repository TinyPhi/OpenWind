/**
 * outcome.ts — centralized AuditAction -> allowed/denied classification.
 *
 * ADR-012 Phase F, spec §V — this is the ONE place action-name semantics are
 * classified. Every new AuditAction value must be added here in the same
 * commit that adds it to the union in index.ts, mirroring the established
 * "extend the TS union + the DB CHECK constraint in the same commit" rule.
 */

import type { AuditAction } from "./index.js";

export type AuditOutcome = "allowed" | "denied";

// PR #489 review, F-04 -- `Record<AuditAction, true>` forces a TypeScript
// error if any AuditAction union member is missing here, unlike a plain
// `readonly AuditAction[]` (which the array below satisfies whether or not
// it's exhaustive). A future action added to the union but forgotten here
// would otherwise silently classify as "allowed" (classifyOutcome falls
// through to the default) with no compile-time or test signal.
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
  // Genuinely missing before this exhaustiveness check existed (F-04 caught
  // it immediately on introduction) -- ADR-012 Phase D's AV-scan outcomes,
  // merged via PR #475. Classified "allowed" below: neither represents a
  // third-party caller's request being denied -- they're an async worker's
  // own system/status outcome on a file already accepted for upload.
  "attachment.quarantined": true,
  "attachment.scan_failed": true,
  // Phase F follow-up, migration 0089 -- read endpoints' own audit actions.
  "ticket.viewed": true,
  "ticket.view_denied": true,
  "ticket.listed": true,
  "workflow.listed": true,
  "workflow_fields.listed": true,
  "attachment.downloaded": true,
  "attachment.download_denied": true,
  // docs/specs/oncall-routing.md T4/T12-T14 -- resolve_oncall outcomes.
  // None represent a third-party caller's request being denied: no_schedule
  // is a fail-open lookup miss (R9) and skipped_explicit_assignee is an
  // intentional precedence rule (R10), not an access refusal -- same
  // reasoning as tag.fallback/tag.resolution_failed above.
  "oncall.auto_assigned": true,
  "oncall.no_schedule": true,
  "oncall.skipped_explicit_assignee": true,
  // Neither represents a denied caller request -- both are ordinary
  // successful mutations (assign/remove a label the caller had access to
  // make); denial for these paths is a plain 403/422 at the route layer,
  // never audited as a distinct label.* action.
  "label.assigned": true,
  "label.removed": true,
  // notification.* and schedule.* are all system/worker outcomes, not a
  // third-party caller's request being denied -- same reasoning as
  // attachment.quarantined/scan_failed above.
  "notification.dispatched": true,
  "notification.channel_failed": true,
  "schedule.ticket_created": true,
  "schedule.execution_failed": true,
  "schedule.execution_skipped": true,
  "schedule.rule_paused": true,
  "schedule.rule_resumed": true,
  "schedule.rule_archived": true,
  // Both record something that happened. Superset's role checks run before a
  // query or export, so a refusal never reaches the audit table as one of
  // these.
  "reporting.query_executed": true,
  "reporting.exported": true,
  "reporting.guest_token_issued": true,
  "reporting.guest_token_denied": true,
  // #638 entity-list exports. None is a denial: a refused export (unknown type,
  // too many rows) returns before anything is audited.
  "export.requested": true,
  "export.completed": true,
  "export.failed": true,
  "export.downloaded": true,
  "export.download_denied": true,
  "org_directory.sync_completed": true,
  // A sync the admin was entitled to trigger (requireRole("admin") already
  // passed) that then failed mid-run -- a worker/upstream-provider outcome,
  // not a denied caller request, same reasoning as schedule.execution_failed.
  "org_directory.sync_failed": true,
  // Worker outcomes of a job the platform_admin was already entitled to start
  // (requirePlatformAdmin already passed, R11's quota already checked) --
  // same reasoning as schedule.execution_failed above, not a denied caller
  // request.
  "sandbox.provisioning_completed": true,
  "sandbox.provisioning_failed": true,
  // Same reasoning as sandbox.provisioning_completed/.failed above -- a worker outcome of
  // a job the platform_admin was already entitled to start (requirePlatformAdmin already
  // passed, the sandbox-lifecycle lock already acquired), not a denied caller request.
  "sandbox.reset_completed": true,
  "sandbox.reset_failed": true,
  // Same reasoning as sandbox.reset_completed/.failed above.
  "sandbox.delete_completed": true,
  "sandbox.delete_failed": true,
  // Record permission changes the caller was already entitled to make (the
  // route's role/ownership check passed first); a refused attempt is a plain
  // 403/404 at the route layer and is never audited as one of these.
  "access.granted": true,
  "access.updated": true,
  "access.revoked": true,
  "workflow.admins_updated": true,
  "workflow.transition_roles_updated": true,
  "workflow.transition_conditions_updated": true,
  "workflow.state_overridden": true,
  "workflow.override_policy_updated": true,
  // System outcomes of a Superset erasure job, not a caller's request being denied.
  "superset_erasure.completed": true,
  "superset_erasure.failed": true,
  "superset_erasure.breached": true,
  "superset_erasure.not_owed": true,
  // #1248: edits to a definition by its admin; nothing here is a request being denied.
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
  // #1474: applying a solution pack to a tenant; never a caller denial.
  "pack.applied": true,
  // #1540: reassigning pack-managed schedule_rules to a new active admin; never a caller denial.
  "pack.owner_reassigned": true,
  // #1599: recording or retiring an outbound personal-data register entry; never a denial.
  "data_register.entry_written": true,
  "data_register.entry_retired": true,
  // #1606: resolving an unmatched person entry; never a denial.
  "unmatched_person.resolved": true,
  // #1592: editing a transition's outcome; never a caller denial.
  "workflow.transition_outcome_updated": true,
  // #1237: event subscriptions lifecycle; never a caller denial.
  "event_subscription.created": true,
  "event_subscription.updated": true,
  "event_subscription.approved": true,
  "event_subscription.disabled": true,
  "event_subscription.enabled": true,
  "event_subscription.secret_rotated": true,
  "event_subscription.deleted": true,
  "event_subscription.tested": true,
};

// Object.keys() widens to string[] -- safe to narrow back since
// ALL_AUDIT_ACTIONS_EXHAUSTIVE's own type already guarantees its keys are
// exactly the AuditAction union, nothing more or less.
export const ALL_AUDIT_ACTIONS: readonly AuditAction[] = Object.keys(
  ALL_AUDIT_ACTIONS_EXHAUSTIVE,
) as AuditAction[];

// tag.fallback and tag.resolution_failed classify as "allowed", not
// "denied" (PR #489 review, S-01): neither represents an access decision
// that was actively refused -- fallback means the mention simply didn't
// resolve to anyone, and resolution_failed is a lookup error, not a denial.
// Only tag.misuse_rate_capped is a real denial among the tag.* actions.
const DENIED_ACTIONS: ReadonlySet<AuditAction> = new Set<AuditAction>([
  "tag.misuse_rate_capped",
  "transition.access_denied",
  "comment.access_denied",
  "child.access_denied",
  "attachment.reference_denied",
  "ticket.view_denied",
  "attachment.download_denied",
  // A dashboard the caller's role does not entitle them to.
  "reporting.guest_token_denied",
  // A PII export polled by someone who is neither its requester nor PII-capable.
  "export.download_denied",
]);

/**
 * Classifies an AuditAction as "allowed" or "denied". Denial is a semantic
 * property of the action, not a naming convention — e.g. `tag.misuse_rate_capped`
 * is a denial despite not ending in `.access_denied` or `.denied`.
 */
export function classifyOutcome(action: AuditAction): AuditOutcome {
  return DENIED_ACTIONS.has(action) ? "denied" : "allowed";
}

/** The full set of AuditAction values classified under the given outcome — used to build an `outcome` DB filter (outcome itself is derived, never stored). */
export function actionsForOutcome(outcome: AuditOutcome): AuditAction[] {
  return ALL_AUDIT_ACTIONS.filter((a) => classifyOutcome(a) === outcome);
}
