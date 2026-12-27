import { and, eq, isNull, or } from "drizzle-orm";
import { entityFields, type DbOrTx } from "@platform/db";
import { collectFileIds } from "@platform/entity-engine";

/**
 * Whether one of the record's file fields names this file. Such a file cannot also be attached to a
 * comment: a comment's attachment never fills a field (ADR-033 R5), and removing the attachment
 * deletes the file.
 */
export async function isFieldFile(
  db: DbOrTx,
  tenantId: string,
  instance: { entityTypeId: string; fields: unknown },
  fileId: string,
): Promise<boolean> {
  // The usual case is a new upload that no field mentions: answer it without a query.
  if (!JSON.stringify(instance.fields ?? {}).includes(fileId)) return false;
  const definitions = await db
    .select({ name: entityFields.name, fieldType: entityFields.fieldType })
    .from(entityFields)
    .where(
      and(
        eq(entityFields.entityTypeId, instance.entityTypeId),
        or(isNull(entityFields.tenantId), eq(entityFields.tenantId, tenantId)),
      ),
    );
  return collectFileIds(
    new Map(definitions.map((d) => [d.name, d.fieldType])),
    (instance.fields ?? {}) as Record<string, unknown>,
  ).includes(fileId);
}
