/**
 * How many fields one entity type may have (ADR-003 EV-04, issue #1250).
 *
 * Every field adds validation work to every write and every read of the type's records. A
 * measurement on 2026-12-08 found the cost linear at about 0.01 ms per field (200 fields: 1.9 ms
 * and 41 KB of schema per validation), against at most about 7 fields on a shipped module type. The
 * owner set 200 as the limit for any entity type.
 *
 * Only adding a field is refused. A type that already has more keeps working and can still delete,
 * and module seed SQL does not go through the engine, so shipped types are unaffected.
 */
import { and, eq, isNull, or, sql } from "drizzle-orm";
import type { DbOrTx } from "@platform/db";
import { entityFields, entityTypes } from "@platform/db";
import { EntityError } from "./errors.js";

export const MAX_FIELDS_PER_ENTITY_TYPE = 200;

/**
 * Throws FIELD_LIMIT_EXCEEDED when the type already has the maximum. Locks the entity type row
 * first, so two requests adding a field at the same moment cannot both pass the count; call it on
 * the transaction that inserts the field.
 */
export async function assertFieldCapacity(
  db: DbOrTx,
  tenantId: string,
  entityTypeId: string,
): Promise<void> {
  await db
    .select({ id: entityTypes.id })
    .from(entityTypes)
    .where(eq(entityTypes.id, entityTypeId))
    .for("update");

  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(entityFields)
    .where(
      and(
        eq(entityFields.entityTypeId, entityTypeId),
        or(isNull(entityFields.tenantId), eq(entityFields.tenantId, tenantId)),
      ),
    );

  const current = row?.count ?? 0;
  if (current >= MAX_FIELDS_PER_ENTITY_TYPE) {
    throw new EntityError("FIELD_LIMIT_EXCEEDED", {
      entityTypeId,
      limit: MAX_FIELDS_PER_ENTITY_TYPE,
      current,
    });
  }
}
