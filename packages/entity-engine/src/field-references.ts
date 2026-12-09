/**
 * Who names an entity field: ADR-028 Decision 2 item 3 (ADR-003 EV-02), issue #1247.
 *
 * Deleting a field that an automation rule, a workflow transition or a formula refers to leaves
 * that rule, step or formula failing or never matching, with no warning. deleteEntityField
 * refuses instead, and lists what refers to the field.
 *
 * The three kinds live in JSON this package does not own (rule conditions and actions, transition
 * conditions), and entity-engine may import only db, so the shapes are read here as plain data:
 *   - automation conditions and transition conditions: a tree whose leaves carry `field`
 *     (packages/workflow-engine/src/types.ts ConditionTree, FieldCondition);
 *   - automation actions: packages/automation-engine/src/types.ts ActionConfig;
 *   - formulas: `config.expression` of a sibling field, read as `fields.name` or a bare name.
 *
 * It errs towards refusing: a false refusal is fixed by editing the rule, a missed reference is
 * a silent breakage. A rule is skipped only when its trigger names a different entity type.
 */
import { and, eq, or, isNull } from "drizzle-orm";
import type { DbOrTx } from "@platform/db";
import {
  automationRules,
  entityFields,
  entityTypes,
  workflows,
  workflowTransitions,
} from "@platform/db";

export type FieldReferenceKind = "automation_rule" | "transition" | "formula";

export interface FieldReference {
  kind: FieldReferenceKind;
  id: string;
  /** What an admin would look for: the rule name, the formula field's label, or the workflow step. */
  name: string;
  /** How it refers to the field, e.g. "condition", "action set_field", "required field". */
  detail: string;
}

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** True when any leaf of a condition tree names the field. */
export function conditionNamesField(tree: unknown, name: string): boolean {
  if (!isRecord(tree)) return false;
  if (tree["field"] === name) return true;
  const children = tree["children"];
  if (Array.isArray(children)) {
    return children.some((child) => conditionNamesField(child, name));
  }
  return conditionNamesField(tree["child"], name);
}

function hasKey(value: unknown, name: string): boolean {
  return isRecord(value) && Object.prototype.hasOwnProperty.call(value, name);
}

function templateMentions(value: unknown, name: string): boolean {
  return typeof value === "string" && value.includes(`{{${name}}}`);
}

export interface RuleScope {
  entityTypeId: string;
  entityTypeName: string;
  /** workflow id (lowercase) -> the entity type it belongs to, for rules scoped to a workflow. */
  workflowTypeIds: ReadonlyMap<string, string>;
}

/**
 * Whether a rule could run against records of this entity type. Only an explicit scope on a
 * different type rules it out; an unscoped rule runs against every type.
 */
export function ruleMayApply(
  triggerConfig: unknown,
  scope: RuleScope,
): boolean {
  if (!isRecord(triggerConfig)) return true;
  const typeId = triggerConfig["entityTypeId"];
  if (typeof typeId === "string" && typeId !== "") {
    if (typeId.toLowerCase() !== scope.entityTypeId.toLowerCase()) return false;
  }
  const typeName = triggerConfig["entityType"];
  if (typeof typeName === "string" && typeName !== "") {
    if (typeName !== scope.entityTypeName) return false;
  }
  const workflowId = triggerConfig["workflowId"];
  if (typeof workflowId === "string" && workflowId !== "") {
    const owner = scope.workflowTypeIds.get(workflowId.toLowerCase());
    if (owner !== undefined && owner !== scope.entityTypeId) return false;
  }
  return true;
}

/**
 * How the rule's actions name the field, or null. `ruleApplies` is whether the rule runs against
 * this type at all: actions on the triggering record (set_field, a webhook allow-list, the parent
 * side of create_child) only count then; actions that target a named type count when it is this one.
 */
export function actionsNameField(
  actions: unknown,
  name: string,
  entityTypeId: string,
  ruleApplies: boolean,
): string | null {
  if (!Array.isArray(actions)) return null;
  for (const action of actions) {
    if (!isRecord(action)) continue;
    const type = action["type"];
    const config = action["config"];
    if (!isRecord(config)) continue;

    if (type === "set_field" && ruleApplies && config["field"] === name) {
      return "action set_field";
    }
    if (
      type === "webhook" &&
      ruleApplies &&
      Array.isArray(config["sendFields"]) &&
      config["sendFields"].includes(name)
    ) {
      return "action webhook field list";
    }
    if (
      type === "create_entity" &&
      config["entityTypeId"] === entityTypeId &&
      hasKey(config["fields"], name)
    ) {
      return "action create_entity";
    }
    if (type === "create_child") {
      const target = config["entityTypeId"];
      const childIsThisType =
        target === entityTypeId ||
        ((target === undefined || target === null) && ruleApplies);
      if (
        childIsThisType &&
        (hasKey(config["fields"], name) || config["descriptionField"] === name)
      ) {
        return "action create_child";
      }
      if (
        ruleApplies &&
        (config["writeBackField"] === name ||
          templateMentions(config["descriptionTemplate"], name))
      ) {
        return "action create_child (parent field)";
      }
    }
  }
  return null;
}

/** True when a formula expression names the field, as `fields.name`, `fields["name"]` or a bare name. */
export function formulaMentions(expression: unknown, name: string): boolean {
  if (typeof expression !== "string" || name === "") return false;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`).test(
    expression,
  );
}

export async function findFieldReferences(
  db: DbOrTx,
  tenantId: string,
  entityTypeId: string,
  field: { id: string; name: string },
): Promise<FieldReference[]> {
  const references: FieldReference[] = [];

  const [type] = await db
    .select({ name: entityTypes.name })
    .from(entityTypes)
    .where(
      and(
        eq(entityTypes.id, entityTypeId),
        or(isNull(entityTypes.tenantId), eq(entityTypes.tenantId, tenantId)),
      ),
    )
    .limit(1);

  const tenantWorkflows = await db
    .select({
      id: workflows.id,
      name: workflows.name,
      entityTypeId: workflows.entityTypeId,
    })
    .from(workflows)
    .where(eq(workflows.tenantId, tenantId));
  const scope: RuleScope = {
    entityTypeId,
    entityTypeName: type?.name ?? "",
    workflowTypeIds: new Map(
      tenantWorkflows.map((w) => [w.id.toLowerCase(), w.entityTypeId]),
    ),
  };

  const rules = await db
    .select({
      id: automationRules.id,
      name: automationRules.name,
      triggerConfig: automationRules.triggerConfig,
      conditions: automationRules.conditions,
      actions: automationRules.actions,
    })
    .from(automationRules)
    .where(eq(automationRules.tenantId, tenantId));
  for (const rule of rules) {
    const applies = ruleMayApply(rule.triggerConfig, scope);
    const detail =
      applies && conditionNamesField(rule.conditions, field.name)
        ? "condition"
        : actionsNameField(rule.actions, field.name, entityTypeId, applies);
    if (detail) {
      references.push({
        kind: "automation_rule",
        id: rule.id,
        name: rule.name,
        detail,
      });
    }
  }

  const workflowNames = new Map(
    tenantWorkflows
      .filter((w) => w.entityTypeId === entityTypeId)
      .map((w) => [w.id, w.name]),
  );
  const transitions = await db
    .select({
      id: workflowTransitions.id,
      workflowId: workflowTransitions.workflowId,
      fromState: workflowTransitions.fromState,
      toState: workflowTransitions.toState,
      conditions: workflowTransitions.conditions,
      requiresFields: workflowTransitions.requiresFields,
    })
    .from(workflowTransitions)
    .where(eq(workflowTransitions.tenantId, tenantId));
  for (const transition of transitions) {
    const workflowName = workflowNames.get(transition.workflowId);
    if (workflowName === undefined) continue;
    const detail = transition.requiresFields.includes(field.name)
      ? "required field"
      : conditionNamesField(transition.conditions, field.name)
        ? "condition"
        : null;
    if (detail) {
      references.push({
        kind: "transition",
        id: transition.id,
        name: `${workflowName}: ${transition.fromState} to ${transition.toState}`,
        detail,
      });
    }
  }

  const siblings = await db
    .select({
      id: entityFields.id,
      name: entityFields.name,
      label: entityFields.label,
      fieldType: entityFields.fieldType,
      config: entityFields.config,
    })
    .from(entityFields)
    .where(
      and(
        eq(entityFields.entityTypeId, entityTypeId),
        or(isNull(entityFields.tenantId), eq(entityFields.tenantId, tenantId)),
      ),
    );
  for (const sibling of siblings) {
    if (sibling.id === field.id || sibling.fieldType !== "formula") continue;
    const expression = isRecord(sibling.config)
      ? sibling.config["expression"]
      : undefined;
    if (formulaMentions(expression, field.name)) {
      references.push({
        kind: "formula",
        id: sibling.id,
        name: sibling.label || sibling.name,
        detail: "formula expression",
      });
    }
  }

  return references;
}
