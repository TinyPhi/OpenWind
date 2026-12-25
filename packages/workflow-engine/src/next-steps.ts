import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "@platform/db";
import {
  entityInstances,
  workflowStates,
  workflowTransitions,
} from "@platform/db";
import { fillStatus, loadFillContext } from "@platform/entity-engine";
import {
  conditionFieldsRead,
  evaluateConditionTree,
  explainConditionTree,
} from "./condition-evaluator.js";
import { hasRequiredRole, loadActorContext } from "./engine.js";
import type {
  NextStep,
  NextStepRequirement,
  NextStepsAnswer,
  NextStepsCaller,
  TransitionConditionTree,
} from "./types.js";

/**
 * What the caller can do next on a record, and why not where they cannot (ADR-033). It uses the
 * rules `executeTransition` uses (the role guard, `evaluateConditionTree`, and `fillStatus` for
 * required fields), so the two cannot disagree. A snapshot: it takes no row lock, and
 * `executeTransition` re-evaluates everything under its lock, so a stale answer can only cause a
 * refusal (V6). The number of queries does not depend on the number of transitions (R11).
 *
 * Returns null when the record does not exist for this tenant or has no workflow.
 */
export async function getNextSteps(
  db: DbOrTx,
  tenantId: string,
  instanceId: string,
  caller: NextStepsCaller,
): Promise<NextStepsAnswer | null> {
  const [instance] = await db
    .select()
    .from(entityInstances)
    .where(
      and(
        eq(entityInstances.id, instanceId),
        eq(entityInstances.tenantId, tenantId),
      ),
    )
    .limit(1);
  if (!instance?.workflowId) return null;

  const [state] = await db
    .select({
      name: workflowStates.name,
      label: workflowStates.label,
      isTerminal: workflowStates.isTerminal,
    })
    .from(workflowStates)
    .where(
      and(
        eq(workflowStates.workflowId, instance.workflowId),
        eq(workflowStates.tenantId, tenantId),
        eq(workflowStates.name, instance.currentState),
      ),
    )
    .limit(1);

  const transitions = await db
    .select()
    .from(workflowTransitions)
    .where(
      and(
        eq(workflowTransitions.workflowId, instance.workflowId),
        eq(workflowTransitions.fromState, instance.currentState),
        eq(workflowTransitions.tenantId, tenantId),
      ),
    );
  transitions.sort((a, b) => a.sortOrder - b.sortOrder);

  const fields = instance.fields as Record<string, unknown>;
  const treeOf = (t: { conditions: unknown }): TransitionConditionTree | null =>
    t.conditions as TransitionConditionTree | null;

  // A step the caller's role cannot take is never listed, whatever else would block it, so its
  // label stays private; it only makes the record "waiting on someone else".
  const eligible = transitions.filter(
    (t) =>
      t.allowedRoles.length === 0 ||
      hasRequiredRole(caller.roles, t.allowedRoles),
  );
  const someoneElse = eligible.length < transitions.length;

  const actorContext = await loadActorContext(
    db,
    tenantId,
    instance,
    caller.actorId,
    eligible.map(treeOf),
  );
  const requiredNames = [...new Set(eligible.flatMap((t) => t.requiresFields))];
  const { types, labels, context } = await loadFillContext(
    db,
    tenantId,
    instance,
    requiredNames,
    caller.skipAvScan ?? false,
  );

  const unreadable = caller.unreadableFields ?? new Set<string>();
  const steps: NextStep[] = eligible.map((t) => {
    const tree = treeOf(t);
    const base = { transitionId: t.id, label: t.label ?? null };

    // V7: a condition that reads a field this caller cannot read has one fixed answer, so the
    // status is never a yes/no oracle on that field. executeTransition still decides on the value.
    if (conditionFieldsRead(tree).some((f) => unreadable.has(f))) {
      return {
        ...base,
        toState: t.toState,
        status: "blocked",
        requirements: [],
        blockedBy: [{ code: "CONDITION_NOT_MET" }],
      };
    }
    const code = evaluateConditionTree(tree, fields, actorContext)
      ? null
      : explainConditionTree(tree, fields, actorContext);
    if (code !== null) {
      return {
        ...base,
        toState: t.toState,
        status: "blocked",
        requirements: [],
        blockedBy: [{ code }],
      };
    }

    const requirements: NextStepRequirement[] = t.requiresFields.map((name) => {
      const status = fillStatus(
        types.get(name) ?? "text",
        fields[name],
        context,
      );
      const fieldType = types.get(name);
      const label = labels.get(name);
      return {
        kind: "field",
        name,
        ...(label !== undefined ? { label } : {}),
        ...(fieldType !== undefined ? { fieldType } : {}),
        satisfied: status === "filled",
        ...(status === "pending_scan" ? { waitingForScan: true } : {}),
      };
    });
    if (t.requiresComment)
      requirements.push({ kind: "comment", satisfied: false });

    return {
      ...base,
      toState: t.toState,
      status: requirements.some((r) => !r.satisfied) ? "needs_input" : "ready",
      requirements,
      blockedBy: [],
    };
  });

  const canAct = eligible.length > 0;
  const isFinal = state?.isTerminal ?? false;
  return {
    state: {
      name: instance.currentState,
      label: state?.label ?? instance.currentState,
      isFinal,
    },
    steps,
    waitingOn: isFinal
      ? null
      : {
          roles: canAct
            ? [...new Set(transitions.flatMap((t) => t.allowedRoles))].sort()
            : null,
          anyone: transitions.some((t) => t.allowedRoles.length === 0),
          assigneeUserId: canAct ? (instance.assignedTo ?? null) : null,
          someoneElse: someoneElse || !canAct,
        },
  };
}
