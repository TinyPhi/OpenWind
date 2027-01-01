import { zValidator } from "../../lib/validator.js";
import { z } from "zod";
import { requireAuth, requireRole } from "@platform/auth";
import { withTenantContext } from "@platform/db";
import { workflows, workflowStates, workflowTransitions } from "@platform/db";
import { and, eq, inArray } from "drizzle-orm";
import {
  TRANSITION_OUTCOMES,
  assertStateNotNamedByRule,
  assertStatesNotOccupied,
  lockStatesForDelete,
  findServicePermittedInvalid,
  findServicePermittedTerminal,
  getWorkflow,
  isTransitionDeciding,
  isWorkflowAdmin,
  throwServicePermittedDeciding,
  throwServicePermittedTerminal,
  type TransitionOutcome,
} from "@platform/workflow-engine";
import { logger } from "@platform/logger";
import { factory } from "./factory.js";
import {
  assertMayEditRuledWorkflow,
  assertMaySetActorRules,
  SodRuleForbiddenError,
} from "../../lib/sod-rule-gate.js";
import { handleWorkflowError } from "../../lib/handle-workflow-error.js";
import {
  checkAddedRoles,
  loadRoleDirectory,
  rolesAddedBySave,
  UnknownProjectRoleError,
  type RoleCheckOutcome,
} from "../../lib/project-role-check.js";
import { toWorkflowCaller } from "../../lib/workflow-caller.js";
import {
  auditTransitionRoleChanges,
  auditTransitionConditionChanges,
  sameMembers,
  type TransitionRoleChange,
  type TransitionConditionChange,
} from "../../lib/audit-workflow-access.js";
import {
  auditStatesAdded,
  auditStatesRemoved,
  auditStateChanges,
  auditTransitionsAdded,
  auditTransitionsRemoved,
  auditServicePermittedChanges,
  auditTransitionOutcomeChanges,
  type StateChange,
  type StateDefinition,
} from "../../lib/audit-definition-edits.js";
import { notifyServicePermittedCleared } from "../../lib/service-permitted-clear-notice.js";

const NEW_PREFIX = "__new_";

const CanvasStateSchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(100),
  label: z.string().min(1).max(200),
  color: z.string().nullable().optional(),
  isTerminal: z.boolean().default(false),
  slaHours: z.number().int().positive().nullable().optional(),
  sortOrder: z.number().int().min(0).default(0),
});

const CanvasTransitionSchema = z.object({
  id: z.string(),
  fromState: z.string().min(1).max(100),
  toState: z.string().min(1).max(100),
  label: z.string().max(200).default(""),
  allowedRoles: z.array(z.string()).default([]),
  requiresComment: z.boolean().default(false),
  requiresFields: z.array(z.string()).default([]),
  // Optional, not defaulted: a canvas client that does not send it must leave an existing
  // transition's flag as it is rather than clear it (integration contract D9).
  servicePermitted: z.boolean().optional(),
  // Optional, not defaulted: omitting outcome on an existing transition preserves its stored value.
  outcome: z.enum(TRANSITION_OUTCOMES).nullable().optional(),
});

export const CanvasSaveSchema = z.object({
  states: z.array(CanvasStateSchema),
  transitions: z.array(CanvasTransitionSchema),
});

export const canvasSaveHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin", "agent", "user"),
  zValidator("json", CanvasSaveSchema),
  async (c) => {
    const workflowId = c.req.param("id") ?? "";
    const input = c.req.valid("json");
    const auth = c.get("auth");
    const { tenantId } = auth;
    const caller = toWorkflowCaller(auth);

    try {
      if (!caller.isGlobalAdmin) {
        const [row] = await withTenantContext(tenantId, (tx) =>
          tx
            .select({
              id: workflows.id,
              createdBy: workflows.createdBy,
              assignedTo: workflows.assignedTo,
            })
            .from(workflows)
            .where(
              and(
                eq(workflows.id, workflowId),
                eq(workflows.tenantId, tenantId),
              ),
            )
            .limit(1),
        );
        if (
          row &&
          !isWorkflowAdmin(caller.userId, {
            createdBy: row.createdBy ?? null,
            assignedTo: row.assignedTo ?? [],
          })
        ) {
          return c.json(
            { error: "NOT_FOUND", message: "Workflow not found" },
            404,
          );
        }
      }

      // The identity provider is read before the transaction opens, so no network call holds a DB lock.
      const roleDirectory = input.transitions.some(
        (t) => t.allowedRoles.length > 0,
      )
        ? await loadRoleDirectory(auth.orgId)
        : null;
      let roleCheck: RoleCheckOutcome = { verified: true, warnings: [] };

      const { updated, workflowName, clearedTransitions } =
        await withTenantContext(tenantId, async (tx) => {
          // Integration contract V6: the same workflow row lock the state and transition routes take,
          // so a concurrent edit cannot turn a step final under a flagged transition this save keeps.
          // Taken before the read, so the checks below see the graph this save will change.
          await tx
            .select({ id: workflows.id })
            .from(workflows)
            .where(
              and(
                eq(workflows.id, workflowId),
                eq(workflows.tenantId, tenantId),
              ),
            )
            .for("no key update")
            .limit(1);
          const current = await getWorkflow(tx, tenantId, workflowId, caller);

          const currentStateIds = new Set(current.states.map((s) => s.id));
          const currentTransitionIds = new Set(
            current.transitions.map((t) => t.id),
          );

          const newStates = input.states.filter((s) =>
            s.id.startsWith(NEW_PREFIX),
          );
          const existingStates = input.states.filter(
            (s) => !s.id.startsWith(NEW_PREFIX) && currentStateIds.has(s.id),
          );
          const incomingStateIds = new Set(
            input.states
              .filter((s) => !s.id.startsWith(NEW_PREFIX))
              .map((s) => s.id),
          );
          const deletedStates = current.states.filter(
            (s) => !incomingStateIds.has(s.id),
          );
          const deletedStateIds = deletedStates.map((s) => s.id);
          const deletedStateNames = new Set(deletedStates.map((s) => s.name));

          if (deletedStateNames.has(current.initialState)) {
            const err = new Error("Cannot delete the workflow's initial state");
            (err as Error & { code: string }).code = "INITIAL_STATE_DELETE";
            throw err;
          }

          // A step a segregation rule names cannot be deleted, here as on the standalone delete route:
          // deleting it with its unruled edges leaves the rule naming a step that no longer exists, so
          // it matches nothing for new records.
          for (const deleted of deletedStates) {
            await assertStateNotNamedByRule(
              tx,
              tenantId,
              workflowId,
              deleted.name,
              deleted.id,
            );
          }

          const newTransitions = input.transitions.filter((t) =>
            t.id.startsWith(NEW_PREFIX),
          );
          const existingTransitions = input.transitions.filter(
            (t) =>
              !t.id.startsWith(NEW_PREFIX) && currentTransitionIds.has(t.id),
          );
          const incomingTransitionIds = new Set(
            input.transitions
              .filter((t) => !t.id.startsWith(NEW_PREFIX))
              .map((t) => t.id),
          );
          // Cascade-delete transitions referencing removed states
          const deletedTransitionIds = current.transitions
            .filter(
              (t) =>
                !incomingTransitionIds.has(t.id) ||
                deletedStateNames.has(t.fromState) ||
                deletedStateNames.has(t.toState),
            )
            .map((t) => t.id);

          const priorById = new Map(current.transitions.map((t) => [t.id, t]));
          const deletedIds = new Set(deletedTransitionIds);

          for (const t of current.transitions) {
            if (deletedIds.has(t.id)) {
              assertMaySetActorRules(auth, t.conditions, null);
            }
          }
          // Moving a ruled transition to other steps strands the rule on the wrong edge.
          const repointedTransitions = existingTransitions.filter((t) => {
            const prior = priorById.get(t.id);
            return (
              prior !== undefined &&
              (prior.fromState !== t.fromState || prior.toState !== t.toState)
            );
          });
          for (const t of repointedTransitions) {
            assertMaySetActorRules(auth, priorById.get(t.id)?.conditions, null);
          }
          // A segregation-of-duties rule only holds if the graph around it cannot be rewired, so on a
          // workflow that still carries an actor rule after this save, adding or re-pointing a
          // transition and changing who may take one are admin-only for every transition, not only the
          // ruled one: an unruled path through a new step or a skip edge would never run the rule
          // (#1132). The sets are the write path's own partition (`newTransitions`, known
          // `existingTransitions`), so the gate and the write agree.
          const survivingTransitions = current.transitions.filter(
            (t) => !deletedIds.has(t.id),
          );
          const rolesChangedTransitions = existingTransitions.filter((t) => {
            const prior = priorById.get(t.id);
            return (
              prior !== undefined &&
              !sameMembers(prior.allowedRoles, t.allowedRoles)
            );
          });
          if (newTransitions.length > 0) {
            assertMayEditRuledWorkflow(
              auth,
              survivingTransitions,
              "add a transition",
            );
          }
          if (repointedTransitions.length > 0) {
            assertMayEditRuledWorkflow(
              auth,
              survivingTransitions,
              "re-point a transition",
            );
          }
          if (rolesChangedTransitions.length > 0) {
            assertMayEditRuledWorkflow(
              auth,
              survivingTransitions,
              "change allowed roles",
            );
          }

          // ADR-030 Decision 3: a role the project does not define can never be held, so the transition
          // would be unreachable. Only names on the transitions this save writes, and only the ones it adds, are checked, so a workflow that already
          // carries one can still be saved for an unrelated edit. Nothing is written before this throws.
          if (roleDirectory !== null) {
            roleCheck = checkAddedRoles(
              rolesAddedBySave(
                [...newTransitions, ...existingTransitions],
                priorById,
              ),
              roleDirectory,
            );
          }

          // Integration contract D9 / V6: checked against the graph as this save leaves it, before
          // anything is written. An existing state keeps its stored name (names are immutable here).
          const priorStateById = new Map(current.states.map((s) => [s.id, s]));

          // #1661: refuse permanently removing an occupied step (runs after the SoD 403 gate so an
          // SoD-blocked workflow admin cannot probe occupancy). Delete-and-re-add of the same name
          // stays allowed because the name survives via newStates (migration 0192's insert trigger
          // recomputes closed_at). Including existingStates also covers duplicate-named rows.
          const survivingStateNames = new Set([
            ...existingStates.map(
              (s) => priorStateById.get(s.id)?.name ?? s.name,
            ),
            ...newStates.map((s) => s.name),
          ]);
          const removedStateNames = [
            ...new Set(
              deletedStates
                .map((s) => s.name)
                .filter((name) => !survivingStateNames.has(name)),
            ),
          ];
          // #1694: before the count, so an item being moved into one of these is counted.
          await lockStatesForDelete(tx, tenantId, workflowId, deletedStateIds);
          await assertStatesNotOccupied(
            tx,
            tenantId,
            workflowId,
            removedStateNames,
          );

          const terminalAfterSave = new Set(
            input.states
              .filter((s) => s.isTerminal)
              .map((s) => priorStateById.get(s.id)?.name ?? s.name),
          );
          const nextOutcomeOf = (t: {
            id: string;
            outcome?: TransitionOutcome | null | undefined;
          }): TransitionOutcome | null =>
            t.outcome !== undefined
              ? t.outcome
              : (priorById.get(t.id)?.outcome ?? null);
          const isAutoCleared = (t: {
            id: string;
            toState: string;
            servicePermitted?: boolean | undefined;
            outcome?: TransitionOutcome | null | undefined;
          }): boolean => {
            const prior = priorById.get(t.id);
            return (
              t.servicePermitted === undefined &&
              t.outcome !== undefined &&
              prior?.servicePermitted === true &&
              // R6 auto-clear only applies when a deciding outcome (approved/rejected) is set;
              // a transition with outcome=null whose target step becomes terminal must still
              // return 422 SERVICE_PERMITTED_TERMINAL.
              isTransitionDeciding(nextOutcomeOf(t), false)
            );
          };
          const servicePermittedOf = (t: {
            id: string;
            toState: string;
            servicePermitted?: boolean | undefined;
            outcome?: TransitionOutcome | null | undefined;
          }): boolean =>
            isAutoCleared(t)
              ? false
              : (t.servicePermitted ??
                priorById.get(t.id)?.servicePermitted ??
                false);
          const servicePermittedCandidates = [
            ...newTransitions,
            ...existingTransitions,
          ].map((t) => ({
            id: t.id.startsWith(NEW_PREFIX) ? null : t.id,
            fromState: t.fromState,
            toState: t.toState,
            label: t.label || null,
            servicePermitted: servicePermittedOf(t),
            outcome: nextOutcomeOf(t),
          }));
          const flaggedIntoTerminal = findServicePermittedTerminal(
            servicePermittedCandidates,
            terminalAfterSave,
          );
          if (flaggedIntoTerminal.length > 0) {
            throwServicePermittedTerminal(flaggedIntoTerminal);
          }
          const flaggedDeciding = findServicePermittedInvalid(
            servicePermittedCandidates,
            terminalAfterSave,
          );
          if (flaggedDeciding.length > 0) {
            throwServicePermittedDeciding(flaggedDeciding);
          }

          if (deletedTransitionIds.length > 0) {
            await tx
              .delete(workflowTransitions)
              .where(
                and(
                  eq(workflowTransitions.workflowId, workflowId),
                  eq(workflowTransitions.tenantId, tenantId),
                  inArray(workflowTransitions.id, deletedTransitionIds),
                ),
              );
          }

          if (deletedStateIds.length > 0) {
            await tx
              .delete(workflowStates)
              .where(
                and(
                  eq(workflowStates.workflowId, workflowId),
                  eq(workflowStates.tenantId, tenantId),
                  inArray(workflowStates.id, deletedStateIds),
                ),
              );
          }

          let insertedStates: StateDefinition[] = [];
          if (newStates.length > 0) {
            insertedStates = await tx
              .insert(workflowStates)
              .values(
                newStates.map((s) => ({
                  tenantId,
                  workflowId,
                  name: s.name,
                  label: s.label,
                  color: s.color ?? null,
                  isTerminal: s.isTerminal,
                  slaHours: s.slaHours ?? null,
                  sortOrder: s.sortOrder,
                })),
              )
              .returning({
                id: workflowStates.id,
                name: workflowStates.name,
                label: workflowStates.label,
                color: workflowStates.color,
                isTerminal: workflowStates.isTerminal,
                slaHours: workflowStates.slaHours,
                sortOrder: workflowStates.sortOrder,
              });
          }

          // State name is immutable (referenced by transitions and automation rules);
          // only mutable display/config fields are updated here.
          await Promise.all(
            existingStates.map((s) =>
              tx
                .update(workflowStates)
                .set({
                  label: s.label,
                  color: s.color ?? null,
                  isTerminal: s.isTerminal,
                  slaHours: s.slaHours ?? null,
                  sortOrder: s.sortOrder,
                })
                .where(
                  and(
                    eq(workflowStates.id, s.id),
                    eq(workflowStates.workflowId, workflowId),
                    eq(workflowStates.tenantId, tenantId),
                  ),
                ),
            ),
          );

          const roleChanges: TransitionRoleChange[] = [];
          let insertedTransitions: Array<{
            id: string;
            fromState: string;
            toState: string;
            label: string | null;
            requiresComment: boolean;
            requiresFields: string[];
            servicePermitted: boolean;
          }> = [];
          // A transition removed with its conditions removes any segregation-of-duties rule on it,
          // so deletions are audited. Known limit: the canvas never writes `conditions` (it inserts
          // null and its updates leave the column alone), so no condition change can be missed here
          // today. If an inline condition editor is ever added to the canvas, its edits must be
          // pushed onto this list as well, or they would go unaudited.
          const conditionChanges: TransitionConditionChange[] = [];

          if (newTransitions.length > 0) {
            const inserted = await tx
              .insert(workflowTransitions)
              .values(
                newTransitions.map((t) => ({
                  tenantId,
                  workflowId,
                  fromState: t.fromState,
                  toState: t.toState,
                  label: t.label || null,
                  allowedRoles: t.allowedRoles,
                  conditions: null,
                  requiresComment: t.requiresComment,
                  requiresFields: t.requiresFields,
                  servicePermitted: t.servicePermitted ?? false,
                  outcome: t.outcome ?? null,
                })),
              )
              .returning({
                id: workflowTransitions.id,
                fromState: workflowTransitions.fromState,
                toState: workflowTransitions.toState,
                allowedRoles: workflowTransitions.allowedRoles,
                label: workflowTransitions.label,
                requiresComment: workflowTransitions.requiresComment,
                requiresFields: workflowTransitions.requiresFields,
                servicePermitted: workflowTransitions.servicePermitted,
              });
            insertedTransitions = inserted;
            for (const t of inserted) {
              roleChanges.push({
                transitionId: t.id,
                fromState: t.fromState,
                toState: t.toState,
                before: null,
                after: t.allowedRoles,
              });
            }
          }

          // fromState/toState are included so the DB reflects the authoritative shape.
          // The canvas UI does not support reconnecting existing edges — any endpoint
          // change always produces a __new_ transition ID — so these fields are
          // effectively immutable in practice, but we write them for correctness.
          const clearedAt = new Date();
          const autoClearedTransitions = existingTransitions.filter((t) =>
            isAutoCleared(t),
          );
          await Promise.all(
            existingTransitions.map((t) =>
              tx
                .update(workflowTransitions)
                .set({
                  fromState: t.fromState,
                  toState: t.toState,
                  label: t.label || null,
                  allowedRoles: t.allowedRoles,
                  requiresComment: t.requiresComment,
                  requiresFields: t.requiresFields,
                  servicePermitted: servicePermittedOf(t),
                  outcome: nextOutcomeOf(t),
                  ...(isAutoCleared(t)
                    ? {
                        servicePermittedClearedAt: clearedAt,
                        servicePermittedClearedBy: caller.userId,
                      }
                    : {}),
                })
                .where(
                  and(
                    eq(workflowTransitions.id, t.id),
                    eq(workflowTransitions.workflowId, workflowId),
                    eq(workflowTransitions.tenantId, tenantId),
                  ),
                ),
            ),
          );

          const priorTransitions = new Map(
            current.transitions.map((t) => [t.id, t]),
          );
          for (const id of deletedTransitionIds) {
            const prior = priorTransitions.get(id);
            if (!prior) continue;
            roleChanges.push({
              transitionId: id,
              fromState: prior.fromState,
              toState: prior.toState,
              before: prior.allowedRoles,
              after: null,
            });
            conditionChanges.push({
              transitionId: id,
              fromState: prior.fromState,
              toState: prior.toState,
              before: prior.conditions,
              after: null,
            });
          }
          for (const t of existingTransitions) {
            const prior = priorTransitions.get(t.id);
            roleChanges.push({
              transitionId: t.id,
              fromState: t.fromState,
              toState: t.toState,
              before: prior?.allowedRoles ?? [],
              after: t.allowedRoles,
            });
          }
          // #1248: the definition edits themselves, one entry per kind per save. The role and
          // condition entries below keep their own actions.
          const priorStates = new Map(current.states.map((s) => [s.id, s]));
          const stateChanges: StateChange[] = [];
          for (const s of existingStates) {
            const before = priorStates.get(s.id);
            if (!before) continue;
            stateChanges.push({
              before,
              after: {
                ...before,
                label: s.label,
                color: s.color ?? null,
                isTerminal: s.isTerminal,
                slaHours: s.slaHours ?? null,
                sortOrder: s.sortOrder,
              },
            });
          }
          const definitionActor = {
            tenantId,
            actorId: caller.userId,
            workflowId,
          };
          await auditStatesAdded(tx, {
            ...definitionActor,
            states: insertedStates,
          });
          await auditStatesRemoved(tx, {
            ...definitionActor,
            states: deletedStates,
          });
          await auditStateChanges(tx, {
            ...definitionActor,
            changes: stateChanges,
          });
          await auditTransitionsAdded(tx, {
            ...definitionActor,
            transitions: insertedTransitions,
          });
          await auditServicePermittedChanges(tx, {
            ...definitionActor,
            changes: existingTransitions.map((t) => ({
              transitionId: t.id,
              fromState: t.fromState,
              toState: t.toState,
              before: priorById.get(t.id)?.servicePermitted ?? false,
              after: servicePermittedOf(t),
            })),
          });
          await auditTransitionOutcomeChanges(tx, {
            ...definitionActor,
            changes: existingTransitions.map((t) => ({
              transitionId: t.id,
              fromState: t.fromState,
              toState: t.toState,
              before: priorById.get(t.id)?.outcome ?? null,
              after: nextOutcomeOf(t),
            })),
          });
          await auditTransitionsRemoved(tx, {
            ...definitionActor,
            transitions: deletedTransitionIds.flatMap((id) => {
              const prior = priorTransitions.get(id);
              return prior ? [prior] : [];
            }),
          });
          await auditTransitionRoleChanges(tx, {
            tenantId,
            actorId: caller.userId,
            workflowId,
            changes: roleChanges,
          });
          await auditTransitionConditionChanges(tx, {
            tenantId,
            actorId: caller.userId,
            workflowId,
            changes: conditionChanges,
          });

          logger.info(
            {
              tenantId,
              workflowId,
              addedStates: newStates.length,
              deletedStates: deletedStateIds.length,
              addedTransitions: newTransitions.length,
              deletedTransitions: deletedTransitionIds.length,
            },
            "Canvas save applied",
          );

          const workflowResult = await getWorkflow(
            tx,
            tenantId,
            workflowId,
            caller,
          );
          return {
            updated: workflowResult,
            workflowName: current.name,
            clearedTransitions: autoClearedTransitions.map((t) => ({
              id: t.id,
              fromState: t.fromState,
              toState: t.toState,
              label: t.label || null,
              outcome: nextOutcomeOf(t),
            })),
          };
        });

      if (clearedTransitions.length > 0) {
        await notifyServicePermittedCleared({
          tenantId,
          workflowId,
          workflowName,
          clearedTransitions,
        }).catch((err: unknown) => {
          logger.error(
            { err, tenantId, workflowId },
            "canvas-save: failed to dispatch service-permitted cleared notice",
          );
        });
      }

      return c.json({
        data: updated,
        meta: {
          roleCheck,
          ...(clearedTransitions.length > 0
            ? { servicePermittedCleared: true }
            : {}),
        },
      });
    } catch (err) {
      if (err instanceof SodRuleForbiddenError) {
        return c.json({ error: "FORBIDDEN", message: err.message }, 403);
      }
      if (err instanceof UnknownProjectRoleError) {
        return c.json(
          {
            error: "UNKNOWN_PROJECT_ROLE",
            message: `The project does not define: ${err.roles.join(", ")}. A role created in the last 5 minutes may not show yet. A role names a function (for example "legal"), never a customer.`,
            meta: { roles: err.roles },
          },
          422,
        );
      }
      if (
        err instanceof Error &&
        (err as Error & { code?: string }).code === "INITIAL_STATE_DELETE"
      ) {
        return c.json(
          {
            error: "INVALID_OPERATION",
            message: "Cannot delete the workflow's initial state",
          },
          422,
        );
      }
      return handleWorkflowError(c, err);
    }
  },
);
