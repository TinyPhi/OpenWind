import type {
  ActorContext,
  ConditionTree,
  FieldCondition,
  TransitionConditionTree,
  TransitionReasonCode,
} from "./types.js";

/**
 * `actor` is only needed for the actor rules (actor_not_creator, actor_is_creator, actor_is_assignee,
 * actor_not_prior_actor). A tree
 * that uses one without it evaluates to false: segregation of duties fails closed.
 */
export function evaluateConditionTree(
  tree: ConditionTree | TransitionConditionTree | null,
  fields: Record<string, unknown>,
  actor?: ActorContext,
): boolean {
  if (tree === null) return true;

  if ("children" in tree) {
    if (tree.op === "or")
      return tree.children.some((c) => evaluateConditionTree(c, fields, actor));
    return tree.children.every((c) => evaluateConditionTree(c, fields, actor));
  }
  if ("child" in tree) {
    // An actor rule fails closed for an unidentified actor; `not` would turn that refusal into
    // a pass, so a `not` over one is never satisfied. (The schema rejects it at write time;
    // this covers rows that reached the table another way, such as seed SQL.)
    if (treeUsesActorRule(tree.child)) return false;
    return !evaluateConditionTree(tree.child, fields, actor);
  }
  const actorId = actor?.actorId ?? null;
  // Integration contract D3: when the actor is a service and the work item has a
  // sourceSystem, slug equality decides creator identity (createdBy is ignored).
  const isCreator =
    actorId !== null &&
    (actorId.startsWith("service:") && actor?.sourceSystem
      ? Boolean(
          actor.actorSourceSlug && actor.actorSourceSlug === actor.sourceSystem,
        )
      : actorId === (actor?.createdBy ?? null));
  if (tree.op === "actor_not_creator") {
    return actorId !== null && !isCreator;
  }
  if (tree.op === "actor_is_creator") {
    return isCreator;
  }
  if (tree.op === "actor_is_assignee") {
    return actorId !== null && actorId === actor?.assignedTo;
  }
  if (tree.op === "actor_not_prior_actor") {
    const prior = actor?.priorActors;
    const states = tree.states;
    return (
      actorId !== null &&
      prior !== undefined &&
      !prior.some(
        (p) =>
          p.actorId === actorId &&
          (states === undefined || states.includes(p.fromState)),
      )
    );
  }

  return evaluateFieldCondition(tree, fields);
}

/** True when the tree contains any actor rule. */
export function treeUsesActorRule(
  tree: TransitionConditionTree | null,
): boolean {
  if (tree === null) return false;
  if ("children" in tree) return tree.children.some(treeUsesActorRule);
  if ("child" in tree) return treeUsesActorRule(tree.child);
  return (
    tree.op === "actor_not_creator" ||
    tree.op === "actor_is_creator" ||
    tree.op === "actor_is_assignee" ||
    tree.op === "actor_not_prior_actor"
  );
}

/** Every state name an `actor_not_prior_actor` rule in the tree refers to. */
export function collectRuleStates(
  tree: TransitionConditionTree | null,
): string[] {
  if (tree === null) return [];
  if ("children" in tree) return tree.children.flatMap(collectRuleStates);
  if ("child" in tree) return collectRuleStates(tree.child);
  return tree.op === "actor_not_prior_actor" ? (tree.states ?? []) : [];
}

/** True when the tree contains a rule that needs the instance's prior actors loaded. */
export function treeNeedsPriorActors(
  tree: TransitionConditionTree | null,
): boolean {
  if (tree === null) return false;
  if ("children" in tree) return tree.children.some(treeNeedsPriorActors);
  if ("child" in tree) return treeNeedsPriorActors(tree.child);
  return tree.op === "actor_not_prior_actor";
}

function evaluateFieldCondition(
  cond: FieldCondition,
  fields: Record<string, unknown>,
): boolean {
  const value = fields[cond.field];

  switch (cond.op) {
    case "eq":
      return value === cond.value;
    case "neq":
      return value !== cond.value;
    case "gt":
      return (
        typeof value === "number" &&
        typeof cond.value === "number" &&
        value > cond.value
      );
    case "gte":
      return (
        typeof value === "number" &&
        typeof cond.value === "number" &&
        value >= cond.value
      );
    case "lt":
      return (
        typeof value === "number" &&
        typeof cond.value === "number" &&
        value < cond.value
      );
    case "lte":
      return (
        typeof value === "number" &&
        typeof cond.value === "number" &&
        value <= cond.value
      );
    case "contains":
      return (
        typeof value === "string" &&
        typeof cond.value === "string" &&
        value.includes(cond.value)
      );
    case "in":
      return Array.isArray(cond.value) && cond.value.includes(value);
    case "empty":
      return value === null || value === undefined || value === "";
    case "not_empty":
      return value !== null && value !== undefined && value !== "";
    default:
      return false;
  }
}

/**
 * Why a tree is not met for this actor, as a stable reason code, or null when it is met
 * (ADR-033 Decision 2). `evaluateConditionTree` stays the one rule; this only names which rule
 * stood in the way, so it can never disagree with it:
 *  - `and`: the first child that fails;
 *  - `or`: every child failed, so the one code they share, else `CONDITION_NOT_MET`;
 *  - `not`, and any field condition: `CONDITION_NOT_MET`, which never names a field or a value.
 */
export function explainConditionTree(
  tree: ConditionTree | TransitionConditionTree | null,
  fields: Record<string, unknown>,
  actor?: ActorContext,
): TransitionReasonCode | null {
  if (evaluateConditionTree(tree, fields, actor)) return null;
  if (tree === null) return null;
  if ("children" in tree) {
    if (tree.op === "or") {
      const codes = new Set(
        tree.children.map(
          (c) => explainConditionTree(c, fields, actor) ?? "CONDITION_NOT_MET",
        ),
      );
      const [only] = [...codes];
      return codes.size === 1 && only !== undefined
        ? only
        : "CONDITION_NOT_MET";
    }
    for (const child of tree.children) {
      const code = explainConditionTree(child, fields, actor);
      if (code !== null) return code;
    }
    return "CONDITION_NOT_MET";
  }
  if ("child" in tree) return "CONDITION_NOT_MET";
  switch (tree.op) {
    case "actor_not_creator":
    case "actor_is_creator":
      return "CREATOR_RULE";
    case "actor_is_assignee":
      return "ASSIGNEE_RULE";
    case "actor_not_prior_actor":
      return "PRIOR_ACTOR_RULE";
    default:
      return "CONDITION_NOT_MET";
  }
}

/** Every record field a tree reads (actor rules read none). Used to withhold a verdict that would leak a value. */
export function conditionFieldsRead(
  tree: TransitionConditionTree | null,
): string[] {
  if (tree === null) return [];
  if ("children" in tree) return tree.children.flatMap(conditionFieldsRead);
  if ("child" in tree) return conditionFieldsRead(tree.child);
  return "field" in tree && typeof tree.field === "string" ? [tree.field] : [];
}
