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
import { entityFields } from "@platform/db";
import { EntityError } from "./errors.js";

export const MAX_FIELDS_PER_ENTITY_TYPE = 200;

/**
 * Throws FIELD_LIMIT_EXCEEDED when the type already has the maximum. Takes a transaction-scoped
 * advisory lock on this tenant and this type first, so two requests adding a field at the same
 * moment cannot both pass the count; call it on the transaction that inserts the field.
 *
 * An advisory lock, not `SELECT ... FOR UPDATE` on the entity type row: a platform type (tenant_id
 * NULL, from module seed SQL) is visible to every tenant but its row is not updatable by one, so a
 * row lock on it took nothing and two simultaneous adds both got through (#1311). The count a tenant
 * is held to is the type's platform fields plus its own, so the lock is per tenant and type: adds
 * by other tenants never wait for each other and never change this tenant's count.
 */
export async function assertFieldCapacity(
  db: DbOrTx,
  tenantId: string,
  entityTypeId: string,
): Promise<void> {
  await db.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`field-capacity:${tenantId}:${entityTypeId}`}, 0))`,
  );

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
