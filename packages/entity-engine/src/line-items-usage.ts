/**
 * Whether a tenant has any record that holds a value for a line-items field (issue #1311, from the
 * review of the first slice, S3). The column rules of `assertColumnChange` are stricter once rows may
 * exist, so the caller needs an honest answer.
 *
 * It counts **soft-deleted records too**: a restore brings their rows back, and a column removed while
 * they were deleted would leave stored values with no column. It looks at this tenant's records only,
 * as row security allows. That is complete for what a tenant can change: a platform field (tenant_id
 * NULL) cannot be edited by a tenant at all (SYSTEM_FIELD_IMMUTABLE), so another tenant's rows can
 * never be affected by this tenant's column change.
 */
import { and, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@platform/db";
import { entityInstances } from "@platform/db";

export async function lineItemsFieldHasData(
  db: DbOrTx,
  tenantId: string,
  entityTypeId: string,
  fieldName: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: entityInstances.id })
    .from(entityInstances)
    .where(
      and(
        eq(entityInstances.tenantId, tenantId),
        eq(entityInstances.entityTypeId, entityTypeId),
        // no deleted_at filter, on purpose
        sql`jsonb_exists(${entityInstances.fields}, ${fieldName})`,
        sql`${entityInstances.fields} -> ${fieldName} <> 'null'::jsonb`,
      ),
    )
    .limit(1);
  return rows.length > 0;
}
