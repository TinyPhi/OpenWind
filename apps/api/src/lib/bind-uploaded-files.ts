import { and, eq, inArray, isNull, or } from "drizzle-orm";
import type { DbOrTx } from "@platform/db";
import { entityFields, files } from "@platform/db";
import { collectFileIds } from "@platform/entity-engine";

/**
 * Binds the caller's own unbound uploads that a write put into the record's file and files fields to
 * that record. Without it GET /entities/:id/attachments (which filters on files.entity_id) never finds
 * them, and a required file field is never filled (ADR-033 Decision 4: only a file bound to this
 * record counts).
 *
 * Only fields the entity type defines as `file` or `files` count: a UUID-shaped string in any other
 * field never attaches a file. A file uploaded by someone else, bound to another record, or in another
 * tenant is left alone (unbound + same tenant + same uploader in the WHERE). That is deliberate: nobody
 * claims another person's file, so an agent who edits a requester's record cannot bind the requester's
 * unbound upload into a field; the requester attaches it themselves.
 *
 * It takes the caller's transaction, so a write and its binding commit together: a failed bind cannot
 * leave a committed update behind an error response.
 */
export async function bindUploadedFiles(
  tx: DbOrTx,
  input: {
    tenantId: string;
    userId: string;
    entityId: string;
    entityTypeId: string;
    fields: Record<string, unknown> | undefined;
  },
): Promise<void> {
  const { tenantId, userId, entityId, entityTypeId, fields } = input;
  if (!fields) return;
  const names = Object.keys(fields);
  if (names.length === 0) return;

  const defs = await tx
    .select({ name: entityFields.name, fieldType: entityFields.fieldType })
    .from(entityFields)
    .where(
      and(
        eq(entityFields.entityTypeId, entityTypeId),
        inArray(entityFields.name, names),
        inArray(entityFields.fieldType, ["file", "files"]),
        or(isNull(entityFields.tenantId), eq(entityFields.tenantId, tenantId)),
      ),
    );
  if (defs.length === 0) return;

  const candidates = collectFileIds(
    new Map(defs.map((d) => [d.name, d.fieldType])),
    fields,
  );
  if (candidates.length === 0) return;

  await tx
    .update(files)
    .set({ entityId })
    .where(
      and(
        inArray(files.id, candidates),
        eq(files.tenantId, tenantId),
        eq(files.uploadedBy, userId),
        isNull(files.entityId),
      ),
    );
}
