/**
 * Issue #1247 (ADR-028 Decision 2 item 3, ADR-003 EV-02): deleting an entity field is refused while
 * an automation rule, a workflow transition or a formula names it, and the refusal lists them.
 * Real Postgres. Also pins what must NOT block: a rule or workflow scoped to a different entity
 * type, and another tenant's rules.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import {
  db,
  withTenantContext,
  tenants,
  entityTypes,
  entityFields,
  automationRules,
} from "@platform/db";
import {
  createEntityType,
  deleteEntityField,
  type FieldReference,
} from "@platform/entity-engine";
import {
  createWorkflow,
  addWorkflowState,
  addWorkflowTransition,
} from "@platform/workflow-engine";

const TENANT = "aaaaaaaa-1247-4000-a000-000000000001";
const OTHER_TENANT = "bbbbbbbb-1247-4000-b000-000000000002";
const ADMIN = "u-1247-admin";

let typeId: string;
let otherTypeId: string;
let workflowId: string;
let otherWorkflowId: string;
const fieldIds = new Map<string, string>();

async function addField(
  tenantId: string,
  entityTypeId: string,
  name: string,
  extra: { fieldType?: string; config?: Record<string, unknown> } = {},
): Promise<string> {
  const [row] = await db
    .insert(entityFields)
    .values({
      tenantId,
      entityTypeId,
      name,
      label: name,
      fieldType: extra.fieldType ?? "text",
      config: extra.config ?? {},
    })
    .returning({ id: entityFields.id });
  return row!.id;
}

async function addRule(
  tenantId: string,
  name: string,
  parts: {
    triggerConfig?: Record<string, unknown>;
    conditions?: unknown;
    actions?: unknown;
  },
): Promise<string> {
  const [row] = await db
    .insert(automationRules)
    .values({
      tenantId,
      name,
      triggerType: "entity.updated",
      triggerConfig: parts.triggerConfig ?? {},
      conditions: parts.conditions ?? null,
      actions: parts.actions ?? [],
    })
    .returning({ id: automationRules.id });
  return row!.id;
}

async function tryDelete(
  name: string,
  tenantId = TENANT,
  entityTypeId = typeId,
): Promise<{ code?: string; references: FieldReference[] }> {
  const fieldId = fieldIds.get(`${entityTypeId}:${name}`);
  if (!fieldId) throw new Error(`no field ${name}`);
  try {
    await withTenantContext(tenantId, (tx) =>
      deleteEntityField(tx, tenantId, entityTypeId, fieldId),
    );
    return { references: [] };
  } catch (err) {
    const e = err as {
      code?: string;
      meta?: { references?: FieldReference[] };
    };
    return { code: e.code, references: e.meta?.references ?? [] };
  }
}

async function fieldExists(
  name: string,
  entityTypeId = typeId,
): Promise<boolean> {
  const rows = await db
    .select({ id: entityFields.id })
    .from(entityFields)
    .where(
      and(
        eq(entityFields.entityTypeId, entityTypeId),
        eq(entityFields.name, name),
      ),
    );
  return rows.length > 0;
}

async function sweepTenant(tenantId: string): Promise<void> {
  await db.execute(sql`
    DELETE FROM entity_fields WHERE entity_type_id IN
      (SELECT id FROM entity_types WHERE tenant_id = ${tenantId})
  `);
  const tables = await db.execute<{ table_name: string }>(sql`
    SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables t
      ON t.table_name = c.table_name AND t.table_schema = c.table_schema
    WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id'
      AND t.table_type = 'BASE TABLE' AND c.table_name <> 'tenants'
  `);
  for (let pass = 0; pass < 4; pass++) {
    for (const { table_name } of tables) {
      await db
        .execute(
          sql`DELETE FROM ${sql.identifier(table_name)} WHERE tenant_id = ${tenantId}`,
        )
        .catch((err: unknown) => {
          if (pass === 3) {
            console.warn(`sweep: could not clear ${table_name}`, String(err));
          }
        });
    }
  }
}

async function workflowWithStates(
  entityTypeId: string,
  name: string,
): Promise<string> {
  const workflow = await withTenantContext(TENANT, (tx) =>
    createWorkflow(tx, TENANT, ADMIN, {
      entityTypeId,
      name,
      initialState: "open",
    }),
  );
  const caller = { userId: ADMIN, isGlobalAdmin: true };
  for (const state of ["open", "done"]) {
    await withTenantContext(TENANT, (tx) =>
      addWorkflowState(tx, TENANT, workflow.id, caller, {
        name: state,
        label: state,
        isTerminal: state === "done",
      }),
    );
  }
  return workflow.id;
}

async function addTransition(
  wfId: string,
  input: { conditions?: unknown; requiresFields?: string[] },
): Promise<void> {
  await withTenantContext(TENANT, (tx) =>
    addWorkflowTransition(
      tx,
      TENANT,
      wfId,
      { userId: ADMIN, isGlobalAdmin: true },
      {
        fromState: "open",
        toState: "done",
        // the engine's own type for conditions is a union this test does not need to build
        conditions: (input.conditions ?? null) as never,
        requiresFields: input.requiresFields ?? [],
      },
    ),
  );
}

beforeAll(async () => {
  await sweepTenant(TENANT);
  await sweepTenant(OTHER_TENANT);
  for (const id of [TENANT, OTHER_TENANT]) {
    await db
      .insert(tenants)
      .values({ id, name: "#1247", slug: `field-refs-${id}` })
      .onConflictDoNothing();
  }
  typeId = (
    await createEntityType(db, TENANT, {
      name: `refs_ticket_${Date.now()}`,
      plural: "refs_tickets",
      allowCustomFields: true,
    })
  ).id;
  otherTypeId = (
    await createEntityType(db, TENANT, {
      name: `refs_invoice_${Date.now()}`,
      plural: "refs_invoices",
      allowCustomFields: true,
    })
  ).id;

  for (const name of [
    "via_condition",
    "via_action",
    "via_transition_condition",
    "via_required",
    "via_formula",
    "via_create_child",
    "multi",
    "unused",
    "scoped_away",
    "shared_name",
    "other_tenant_rule",
  ]) {
    fieldIds.set(`${typeId}:${name}`, await addField(TENANT, typeId, name));
  }
  fieldIds.set(
    `${typeId}:doubled`,
    await addField(TENANT, typeId, "doubled", {
      fieldType: "formula",
      config: { expression: "fields.via_formula * 2 + fields.multi" },
    }),
  );
  fieldIds.set(
    `${otherTypeId}:shared_name`,
    await addField(TENANT, otherTypeId, "shared_name"),
  );

  workflowId = await workflowWithStates(typeId, "Refs ticket flow");
  otherWorkflowId = await workflowWithStates(otherTypeId, "Refs invoice flow");

  await addRule(TENANT, "Escalate by condition", {
    conditions: {
      op: "and",
      children: [{ op: "eq", field: "via_condition", value: 1 }],
    },
  });
  await addRule(TENANT, "Stamp a field", {
    actions: [
      { type: "set_field", config: { field: "via_action", value: "x" } },
    ],
  });
  await addRule(TENANT, "Child description", {
    actions: [
      {
        type: "create_child",
        config: { entityTypeId: typeId, fields: { via_create_child: "y" } },
      },
    ],
  });
  await addRule(TENANT, "Both a rule and a formula use this", {
    conditions: { op: "not", child: { op: "empty", field: "multi" } },
  });
  await addRule(TENANT, "Invoice-only rule", {
    triggerConfig: { entityTypeId: otherTypeId },
    conditions: { op: "eq", field: "scoped_away", value: 1 },
  });
  await addTransition(workflowId, {
    conditions: { op: "eq", field: "via_transition_condition", value: "ok" },
  });
  await addTransition(workflowId, { requiresFields: ["via_required"] });
  await addTransition(otherWorkflowId, { requiresFields: ["shared_name"] });

  await addRule(OTHER_TENANT, "Another tenant's rule", {
    conditions: { op: "eq", field: "unused", value: 1 },
  });
  await addRule(OTHER_TENANT, "Another tenant's rule 2", {
    conditions: { op: "eq", field: "other_tenant_rule", value: 1 },
  });
});

afterAll(async () => {
  await sweepTenant(TENANT);
  await sweepTenant(OTHER_TENANT);
  await db.delete(entityTypes).where(eq(entityTypes.tenantId, TENANT));
  await db.delete(tenants).where(eq(tenants.id, TENANT));
  await db.delete(tenants).where(eq(tenants.id, OTHER_TENANT));
});

describe("deleteEntityField refuses a field that is still referenced (#1247)", () => {
  it("refuses when an automation rule's condition names it", async () => {
    const result = await tryDelete("via_condition");
    expect(result.code).toBe("FIELD_IN_USE");
    expect(result.references).toEqual([
      expect.objectContaining({
        kind: "automation_rule",
        name: "Escalate by condition",
        detail: "condition",
      }),
    ]);
    expect(await fieldExists("via_condition")).toBe(true);
  });

  it("refuses when an automation rule's action names it", async () => {
    const result = await tryDelete("via_action");
    expect(result.code).toBe("FIELD_IN_USE");
    expect(result.references[0]).toMatchObject({
      kind: "automation_rule",
      name: "Stamp a field",
      detail: "action set_field",
    });
  });

  it("refuses when a create_child action sets it on the child", async () => {
    const result = await tryDelete("via_create_child");
    expect(result.code).toBe("FIELD_IN_USE");
    expect(result.references[0]).toMatchObject({
      kind: "automation_rule",
      detail: "action create_child",
    });
  });

  it("refuses when a transition condition names it, and names the step", async () => {
    const result = await tryDelete("via_transition_condition");
    expect(result.code).toBe("FIELD_IN_USE");
    expect(result.references).toEqual([
      expect.objectContaining({
        kind: "transition",
        name: "Refs ticket flow: open to done",
        detail: "condition",
      }),
    ]);
  });

  it("refuses when a transition requires it", async () => {
    const result = await tryDelete("via_required");
    expect(result.code).toBe("FIELD_IN_USE");
    expect(result.references[0]).toMatchObject({
      kind: "transition",
      detail: "required field",
    });
  });

  it("refuses when a formula field's expression names it", async () => {
    const result = await tryDelete("via_formula");
    expect(result.code).toBe("FIELD_IN_USE");
    expect(result.references).toEqual([
      expect.objectContaining({
        kind: "formula",
        name: "doubled",
        detail: "formula expression",
      }),
    ]);
  });

  it("lists every kind that names the field", async () => {
    const result = await tryDelete("multi");
    expect(result.code).toBe("FIELD_IN_USE");
    expect(result.references.map((r) => r.kind).sort()).toEqual([
      "automation_rule",
      "formula",
    ]);
  });
});

describe("deleteEntityField still deletes what nothing uses (#1247)", () => {
  it("deletes an unreferenced field", async () => {
    const result = await tryDelete("unused");
    expect(result.code).toBeUndefined();
    expect(await fieldExists("unused")).toBe(false);
  });

  it("is not blocked by a rule scoped to a different entity type", async () => {
    const result = await tryDelete("scoped_away");
    expect(result.code).toBeUndefined();
    expect(await fieldExists("scoped_away")).toBe(false);
  });

  it("is not blocked by a workflow of a different entity type that uses the same name", async () => {
    const result = await tryDelete("shared_name");
    expect(result.code).toBeUndefined();
    expect(await fieldExists("shared_name")).toBe(false);
    expect(await fieldExists("shared_name", otherTypeId)).toBe(true);
  });

  it("is not blocked by another tenant's rule", async () => {
    const result = await tryDelete("other_tenant_rule");
    expect(result.code).toBeUndefined();
    expect(await fieldExists("other_tenant_rule")).toBe(false);
  });

  it("deletes a field once the rule that named it is gone", async () => {
    expect((await tryDelete("via_action")).code).toBe("FIELD_IN_USE");
    await db
      .delete(automationRules)
      .where(
        and(
          eq(automationRules.tenantId, TENANT),
          eq(automationRules.name, "Stamp a field"),
        ),
      );
    const result = await tryDelete("via_action");
    expect(result.code).toBeUndefined();
    expect(await fieldExists("via_action")).toBe(false);
  });
});
