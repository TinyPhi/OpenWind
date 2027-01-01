import { zValidator } from "../../../lib/validator.js";
import { z } from "zod";
import { requireAuth, requireRole } from "@platform/auth";
import {
  workflows,
  workflowTransitions,
  withTenantContext,
} from "@platform/db";
import { and, eq } from "drizzle-orm";
import {
  TRANSITION_OUTCOMES,
  assertWorkflowOwned,
  updateWorkflowTransition,
} from "@platform/workflow-engine";
import { factory } from "../factory.js";
import { TransitionConditionsSchema } from "./condition-schema.js";
import { handleWorkflowError } from "../../../lib/handle-workflow-error.js";
import {
  assertMayEditRuledWorkflow,
  assertMaySetActorRules,
  SodRuleForbiddenError,
} from "../../../lib/sod-rule-gate.js";
import { toWorkflowCaller } from "../../../lib/workflow-caller.js";
import {
  auditTransitionRoleChanges,
  auditTransitionConditionChanges,
  sameJson,
  sameMembers,
} from "../../../lib/audit-workflow-access.js";
import {
  auditServicePermittedChanges,
  auditTransitionOutcomeChanges,
} from "../../../lib/audit-definition-edits.js";
import { notifyServicePermittedCleared } from "../../../lib/service-permitted-clear-notice.js";
import { logger } from "@platform/logger";

const UpdateTransitionSchema = z.object({
  label: z.string().max(200).nullable().optional(),
  allowedRoles: z.array(z.string()).optional(),
  conditions: TransitionConditionsSchema.nullable().optional(),
  requiresComment: z.boolean().optional(),
  requiresFields: z.array(z.string()).optional(),
  servicePermitted: z.boolean().optional(),
  outcome: z.enum(TRANSITION_OUTCOMES).nullable().optional(),
});

export const updateTransitionHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin", "agent", "user"),
  zValidator("json", UpdateTransitionSchema),
  async (c) => {
    const workflowId = c.req.param("id") ?? "";
    const transitionId = c.req.param("transitionId") ?? "";
    const input = c.req.valid("json");
    const auth = c.get("auth");
    const { tenantId } = auth;
    try {
      const { transition, workflowName } = await withTenantContext(
        tenantId,
        async (tx) => {
          const caller = toWorkflowCaller(auth);
          const editsAccess =
            input.allowedRoles !== undefined || input.conditions !== undefined;
          let workflowRows: Array<{
            id: string;
            allowedRoles: string[];
            conditions: unknown;
          }> = [];
          if (editsAccess) {
            // Ownership first, so a caller who does not administer the workflow gets 404 whatever the
            // stored rule state.
            await assertWorkflowOwned(tx, tenantId, workflowId, caller);
            workflowRows = await tx
              .select({
                id: workflowTransitions.id,
                allowedRoles: workflowTransitions.allowedRoles,
                conditions: workflowTransitions.conditions,
              })
              .from(workflowTransitions)
              .where(
                and(
                  eq(workflowTransitions.workflowId, workflowId),
                  eq(workflowTransitions.tenantId, tenantId),
                ),
              );
          }
          const before = workflowRows.find((r) => r.id === transitionId);
          if (before) {
            if (input.conditions !== undefined) {
              assertMaySetActorRules(
                auth,
                before.conditions ?? null,
                input.conditions,
              );
              if (!sameJson(before.conditions ?? null, input.conditions)) {
                assertMayEditRuledWorkflow(
                  auth,
                  workflowRows,
                  "change transition conditions",
                );
              }
            }
            if (
              input.allowedRoles !== undefined &&
              !sameMembers(before.allowedRoles, input.allowedRoles)
            ) {
              assertMayEditRuledWorkflow(
                auth,
                workflowRows,
                "change allowed roles",
              );
            }
          }
          // Read before the write so the audit entry has the old value; ownership is asserted by
          // updateWorkflowTransition, and nothing read here is returned to the caller.
          let priorServicePermitted: boolean | undefined;
          let priorOutcome: string | null | undefined;
          if (
            input.servicePermitted !== undefined ||
            input.outcome !== undefined
          ) {
            const [prior] = await tx
              .select({
                servicePermitted: workflowTransitions.servicePermitted,
                outcome: workflowTransitions.outcome,
              })
              .from(workflowTransitions)
              .where(
                and(
                  eq(workflowTransitions.id, transitionId),
                  eq(workflowTransitions.workflowId, workflowId),
                  eq(workflowTransitions.tenantId, tenantId),
                ),
              )
              .limit(1);
            priorServicePermitted = prior?.servicePermitted;
            priorOutcome = prior?.outcome ?? null;
          }
          const updated = await updateWorkflowTransition(
            tx,
            tenantId,
            workflowId,
            transitionId,
            caller,
            {
              label: input.label ?? undefined,
              allowedRoles: input.allowedRoles,
              conditions: input.conditions,
              requiresComment: input.requiresComment,
              requiresFields: input.requiresFields,
              servicePermitted: input.servicePermitted,
              outcome: input.outcome,
            },
          );
          if (before) {
            await auditTransitionRoleChanges(tx, {
              tenantId,
              actorId: auth.userId,
              workflowId,
              changes: [
                {
                  transitionId,
                  fromState: updated.fromState,
                  toState: updated.toState,
                  before: before.allowedRoles,
                  after: updated.allowedRoles,
                },
              ],
            });
          }
          if (priorServicePermitted !== undefined) {
            await auditServicePermittedChanges(tx, {
              tenantId,
              actorId: auth.userId,
              workflowId,
              changes: [
                {
                  transitionId,
                  fromState: updated.fromState,
                  toState: updated.toState,
                  before: priorServicePermitted,
                  after: updated.servicePermitted,
                },
              ],
            });
          }
          if (priorOutcome !== undefined && input.outcome !== undefined) {
            await auditTransitionOutcomeChanges(tx, {
              tenantId,
              actorId: auth.userId,
              workflowId,
              changes: [
                {
                  transitionId,
                  fromState: updated.fromState,
                  toState: updated.toState,
                  before: priorOutcome,
                  after: updated.outcome,
                },
              ],
            });
          }
          if (before && input.conditions !== undefined) {
            await auditTransitionConditionChanges(tx, {
              tenantId,
              actorId: auth.userId,
              workflowId,
              changes: [
                {
                  transitionId,
                  fromState: updated.fromState,
                  toState: updated.toState,
                  before: before.conditions,
                  after: updated.conditions,
                },
              ],
            });
          }
          let workflowName = workflowId;
          if (updated.servicePermittedCleared) {
            const [wf] = await tx
              .select({ name: workflows.name })
              .from(workflows)
              .where(
                and(
                  eq(workflows.id, workflowId),
                  eq(workflows.tenantId, tenantId),
                ),
              )
              .limit(1);
            if (wf) workflowName = wf.name;
          }
          return { transition: updated, workflowName };
        },
      );
      if (transition.servicePermittedCleared) {
        await notifyServicePermittedCleared({
          tenantId,
          workflowId,
          workflowName,
          clearedTransitions: [
            {
              id: transition.id,
              fromState: transition.fromState,
              toState: transition.toState,
              label: transition.label,
              outcome: transition.outcome,
            },
          ],
        }).catch((err: unknown) => {
          logger.error(
            { err, tenantId, workflowId, transitionId },
            "update-transition: failed to dispatch service-permitted cleared notice",
          );
        });
      }
      return c.json({ data: transition });
    } catch (err) {
      if (err instanceof SodRuleForbiddenError) {
        return c.json({ error: "FORBIDDEN", message: err.message }, 403);
      }
      return handleWorkflowError(c, err);
    }
  },
);
