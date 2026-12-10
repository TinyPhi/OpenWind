import { eq, and, asc, or, isNull } from "drizzle-orm";
import type { DbOrTx } from "@platform/db";
import { entityFields } from "@platform/db";
import { logger } from "@platform/logger";
import type { EntityField, FieldSensitivity } from "./types.js";
import { EntityError, ValidationError } from "./errors.js";
import { invalidateSchemaCache, isSafeRegex } from "./validation/index.js";
import { findFieldReferences } from "./field-references.js";
import {
  assertColumnChange,
  parseLineItemsConfig,
} from "./line-items-field.js";
import { lineItemsFieldHasData } from "./line-items-usage.js";

export type UpdateEntityFieldInput = {
  label?: string | undefined;
  config?: Record<string, unknown> | undefined;
  isRequired?: boolean | undefined;
  sortOrder?: number | undefined;
  sensitivity?: FieldSensitivity | undefined;
};

// Fields per entity type are bounded in size, so we return all sorted by
// sortOrder rather than paginating — this is the natural form-layout order.
export async function listEntityFields(
  db: DbOrTx,
  tenantId: string,
  entityTypeId: string,
): Promise<EntityField[]> {
  const rows = await db
    .select()
    .from(entityFields)
    .where(
      and(
        eq(entityFields.entityTypeId, entityTypeId),
        or(isNull(entityFields.tenantId), eq(entityFields.tenantId, tenantId)),
      ),
    )
    .orderBy(asc(entityFields.sortOrder), asc(entityFields.id));

  return rows.map(rowToEntityField);
}

export async function updateEntityField(
  db: DbOrTx,
  tenantId: string,
  entityTypeId: string,
  fieldId: string,
  input: UpdateEntityFieldInput,
): Promise<EntityField> {
  const [existing] = await db
    .select()
    .from(entityFields)
    .where(
      and(
        eq(entityFields.id, fieldId),
        eq(entityFields.entityTypeId, entityTypeId),
        or(isNull(entityFields.tenantId), eq(entityFields.tenantId, tenantId)),
      ),
    )
    .limit(1);

  if (!existing) throw new EntityError("FIELD_NOT_FOUND", { fieldId });

  // A platform field (tenant_id NULL, from module seed SQL) belongs to every tenant, and the row
  // security policy lets a tenant write only its own rows. Without this check the UPDATE or DELETE
  // below matched nothing, so a delete answered 204 and removed nothing (#1311, #1288 G1). It is
  // also why the reference scan in deleteEntityField can look at one tenant's rules only: a tenant
  // can only ever delete a field of its own.
  if (existing.isSystem || existing.tenantId === null) {
    throw new EntityError("SYSTEM_FIELD_IMMUTABLE", {
      fieldId,
      ...(existing.tenantId === null ? { platformField: true } : {}),
    });
  }

  // ReDoS guard: validate config.pattern only for text fields.
  // Checked here (not at the route layer) because the engine already holds
  // the existing field's type — the update schema does not carry fieldType.
  if (existing.fieldType === "text" && input.config !== undefined) {
    const pattern = input.config["pattern"];
    if (typeof pattern === "string" && pattern.length > 0) {
      const safe = await isSafeRegex(pattern);
      if (!safe) {
        throw new ValidationError([
          {
            field: "config.pattern",
            code: "INVALID_FORMAT",
            message:
              "Pattern is invalid or vulnerable to ReDoS — use a simpler regex",
          },
        ]);
      }
    }
  }

  // A line-items definition is checked like a new one, and against what may change once records hold
  // rows (ADR-026 Decision 9): a type never changes, a column with data is retired, not removed, and a
  // column cannot become required. A definition the check would refuse is never stored, so a read
  // never meets one (#1259).
  if (existing.fieldType === "line_items" && input.config !== undefined) {
    const after = parseLineItemsConfig(input.config);
    const before = parseLineItemsConfig(existing.config);
    assertColumnChange(
      before,
      after,
      await lineItemsFieldHasData(db, tenantId, entityTypeId, existing.name),
    );
  }

  const updates: Partial<typeof entityFields.$inferInsert> = {};
  if (input.label !== undefined) updates.label = input.label;
  if (input.config !== undefined) updates.config = input.config;
  if (input.isRequired !== undefined) updates.isRequired = input.isRequired;
  if (input.sortOrder !== undefined) updates.sortOrder = input.sortOrder;
  if (input.sensitivity !== undefined) updates.sensitivity = input.sensitivity;

  if (Object.keys(updates).length === 0) return rowToEntityField(existing);

  const [row] = await db
    .update(entityFields)
    .set(updates)
    .where(eq(entityFields.id, fieldId))
    .returning();

  if (!row) throw new EntityError("FIELD_NOT_FOUND", { fieldId });

  await invalidateSchemaCache(entityTypeId, tenantId);

  logger.info({ tenantId, entityTypeId, fieldId }, "Entity field updated");

  return rowToEntityField(row);
}

export async function deleteEntityField(
  db: DbOrTx,
  tenantId: string,
  entityTypeId: string,
  fieldId: string,
): Promise<void> {
  const [existing] = await db
    .select()
    .from(entityFields)
    .where(
      and(
        eq(entityFields.id, fieldId),
        eq(entityFields.entityTypeId, entityTypeId),
        or(isNull(entityFields.tenantId), eq(entityFields.tenantId, tenantId)),
      ),
    )
    .limit(1);

  if (!existing) throw new EntityError("FIELD_NOT_FOUND", { fieldId });

  // A platform field (tenant_id NULL, from module seed SQL) belongs to every tenant, and the row
  // security policy lets a tenant write only its own rows. Without this check the UPDATE or DELETE
  // below matched nothing, so a delete answered 204 and removed nothing (#1311, #1288 G1). It is
  // also why the reference scan in deleteEntityField can look at one tenant's rules only: a tenant
  // can only ever delete a field of its own.
  if (existing.isSystem || existing.tenantId === null) {
    throw new EntityError("SYSTEM_FIELD_IMMUTABLE", {
      fieldId,
      ...(existing.tenantId === null ? { platformField: true } : {}),
    });
  }

  // ADR-028 Decision 2 item 3: refuse while a rule, a transition or a formula names the field.
  const references = await findFieldReferences(db, tenantId, entityTypeId, {
    id: existing.id,
    name: existing.name,
  });
  if (references.length > 0) {
    throw new EntityError("FIELD_IN_USE", {
      fieldId,
      fieldName: existing.name,
      references,
    });
  }

  // Existing instance.fields JSONB retains the orphaned key after deletion.
  // The key is ignored at validation time because the schema is rebuilt from
  // the remaining fields after cache invalidation below.
  await db.delete(entityFields).where(eq(entityFields.id, fieldId));

  await invalidateSchemaCache(entityTypeId, tenantId);

  logger.info({ tenantId, entityTypeId, fieldId }, "Entity field deleted");
}

function rowToEntityField(row: typeof entityFields.$inferSelect): EntityField {
  return {
    id: row.id,
    entityTypeId: row.entityTypeId,
    tenantId: row.tenantId ?? null,
    name: row.name,
    label: row.label,
    fieldType: row.fieldType as EntityField["fieldType"],
    // Drizzle types jsonb columns as `unknown` in select inference; the schema
    // declares this column NOT NULL with a default of `{}`, so it is always an
    // object at runtime.  The cast is safe but cannot be narrowed statically.
    config: row.config as Record<string, unknown>,
    isRequired: row.isRequired,
    isIndexed: row.isIndexed,
    isSystem: row.isSystem,
    sortOrder: row.sortOrder,
    // Drizzle types text columns as string; the CHECK constraint guarantees the
    // value is one of the four valid sensitivity levels.
    sensitivity: row.sensitivity as FieldSensitivity,
    createdAt: row.createdAt,
  };
}
