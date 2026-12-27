import { and, eq, isNull, or } from "drizzle-orm";
import type { DbOrTx } from "@platform/db";
import { entityInstances, entityTypes } from "@platform/db";

/**
 * App-relative link to a record, "/records/<type slug>/<id>". Mirrors buildRecordLink in
 * apps/worker/src/notification-templates.ts and toTypeSlug in
 * apps/admin-ui/src/entity-type-context.tsx: keep the slug rule identical in all three or links
 * stop opening the record. Takes the caller's transaction, which already has the tenant context.
 */
export async function buildRecordLink(
  db: DbOrTx,
  tenantId: string,
  instanceId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ typeName: entityTypes.name })
    .from(entityInstances)
    .innerJoin(entityTypes, eq(entityInstances.entityTypeId, entityTypes.id))
    .where(
      and(
        eq(entityInstances.id, instanceId),
        eq(entityInstances.tenantId, tenantId),
        or(eq(entityTypes.tenantId, tenantId), isNull(entityTypes.tenantId)),
      ),
    )
    .limit(1);
  if (!row) return null;
  const slug = row.typeName
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9-]/g, "");
  return `/records/${slug}/${instanceId}`;
}
