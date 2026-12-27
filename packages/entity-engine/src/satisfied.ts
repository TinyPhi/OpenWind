import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { DbOrTx } from "@platform/db";
import { entityFields, files, workflowEvents } from "@platform/db";
import { logger } from "@platform/logger";

/**
 * The one rule for "this required field is filled" (ADR-033 Decision 4). The engine's
 * `requires_fields` check and the next-steps answer both call it, so they cannot disagree.
 *
 * Pure: the caller loads the facts it needs (the record's files) and passes them in. Nothing
 * here reads the environment; `skipAvScan` says whether this stack stores uploads unscanned.
 */

/** What a file row says about itself; the caller loads it inside the tenant's context. */
export interface FileFact {
  /** The record the file was uploaded for, or null if it belongs to none. */
  entityId: string | null;
  scanStatus: string;
}

export interface SatisfiedContext {
  /** The record being judged: a file only fills a field of the record it belongs to. */
  entityId: string;
  /** True only on a stack that skips virus scanning (SKIP_AV_SCAN): then `unscanned` counts. */
  skipAvScan: boolean;
  /** Facts about the files named by the record's file fields, by file id. A file not in the map is unknown. */
  files: ReadonlyMap<string, FileFact>;
}

/** `pending_scan` is a requirement that fixes itself, so a client says "waiting for the scan", not "blocked". */
export type FillStatus = "filled" | "missing" | "pending_scan";

function isAbsent(value: unknown): boolean {
  return value === null || value === undefined || value === "";
}

function fileStatus(
  fileId: unknown,
  context: SatisfiedContext,
): FillStatus | "unusable" {
  if (typeof fileId !== "string" || fileId === "") return "unusable";
  const fact = context.files.get(fileId);
  // Another record's file, or one nobody knows, never fills this record's field (V3).
  if (fact?.entityId !== context.entityId) return "unusable";
  if (fact.scanStatus === "clean") return "filled";
  if (fact.scanStatus === "unscanned" && context.skipAvScan) return "filled";
  if (fact.scanStatus === "pending") return "pending_scan";
  // quarantined, scan_failed, deleted, or `unscanned` where scanning is on: it cannot be opened.
  return "unusable";
}

export function fillStatus(
  fieldType: string,
  value: unknown,
  context: SatisfiedContext,
): FillStatus {
  if (isAbsent(value)) return "missing";
  if (fieldType === "file") {
    const status = fileStatus(value, context);
    return status === "unusable" ? "missing" : status;
  }
  if (fieldType === "files") {
    if (!Array.isArray(value)) return "missing";
    const statuses = value.map((id) => fileStatus(id, context));
    if (statuses.includes("filled")) return "filled";
    return statuses.includes("pending_scan") ? "pending_scan" : "missing";
  }
  if (fieldType === "line_items") {
    // A table with no rows is not filled; the write path stores an empty table as null, this is the backstop.
    return Array.isArray(value) && value.length > 0 ? "filled" : "missing";
  }
  return "filled";
}

export function satisfied(
  fieldType: string,
  value: unknown,
  context: SatisfiedContext,
): boolean {
  return fillStatus(fieldType, value, context) === "filled";
}

/** The file ids a record's file and files fields name, so a caller can load their facts in one query. */
export function collectFileIds(
  fieldTypes: ReadonlyMap<string, string>,
  fields: Record<string, unknown>,
): string[] {
  const ids: string[] = [];
  for (const [name, type] of fieldTypes) {
    const value = fields[name];
    if (type === "file" && typeof value === "string" && value !== "") {
      ids.push(value);
    } else if (type === "files" && Array.isArray(value)) {
      for (const id of value) {
        if (typeof id === "string" && id !== "") ids.push(id);
      }
    }
  }
  return ids;
}

/**
 * Loads what `satisfied` needs for the named fields of one record, in at most two queries however
 * many transitions the caller is judging: the fields' types, then the facts of the files they name.
 * Tenant-scoped on both reads (ADR-001).
 */
export async function loadFillContext(
  db: DbOrTx,
  tenantId: string,
  instance: { id: string; entityTypeId: string; fields: unknown },
  fieldNames: readonly string[],
  skipAvScan: boolean,
): Promise<{
  types: Map<string, string>;
  labels: Map<string, string>;
  context: SatisfiedContext;
}> {
  const types = new Map<string, string>();
  const labels = new Map<string, string>();
  if (fieldNames.length > 0) {
    const rows = await db
      .select({
        name: entityFields.name,
        label: entityFields.label,
        fieldType: entityFields.fieldType,
      })
      .from(entityFields)
      .where(
        and(
          eq(entityFields.entityTypeId, instance.entityTypeId),
          inArray(entityFields.name, [...fieldNames]),
          or(
            isNull(entityFields.tenantId),
            eq(entityFields.tenantId, tenantId),
          ),
        ),
      );
    for (const r of rows) {
      types.set(r.name, r.fieldType);
      labels.set(r.name, r.label);
    }
    // A required field with no definition counts as filled by any value, which is nearly always a typo
    // in the seed (a name that no entity_fields row has).
    const undefinedNames = fieldNames.filter((n) => !types.has(n));
    if (undefinedNames.length > 0) {
      logger.warn(
        {
          tenantId,
          entityTypeId: instance.entityTypeId,
          fields: undefinedNames,
        },
        "a required field has no field definition; any value counts as filled",
      );
    }
  }

  const values = (instance.fields ?? {}) as Record<string, unknown>;
  const ids = collectFileIds(types, values);
  const facts = new Map<string, FileFact>();
  if (ids.length > 0) {
    const rows = await db
      .select({
        id: files.id,
        entityId: files.entityId,
        scanStatus: files.scanStatus,
      })
      .from(files)
      .where(and(eq(files.tenantId, tenantId), inArray(files.id, ids)));
    for (const r of rows) {
      facts.set(r.id, { entityId: r.entityId, scanStatus: r.scanStatus });
    }
    // A comment's attachment is bound to the record like a field's file, and never fills a field
    // (ADR-033 R5). Only the comment's metadata tells the two apart.
    const comments = await db
      .select({ metadata: workflowEvents.metadata })
      .from(workflowEvents)
      .where(
        and(
          eq(workflowEvents.tenantId, tenantId),
          eq(workflowEvents.instanceId, instance.id),
          sql`jsonb_typeof(${workflowEvents.metadata}->'fileIds') = 'array'`,
        ),
      );
    for (const { metadata } of comments) {
      const attached = (metadata as { fileIds: unknown[] }).fileIds;
      for (const id of attached) {
        if (typeof id === "string") facts.delete(id);
      }
    }
  }
  return {
    types,
    labels,
    context: { entityId: instance.id, skipAvScan, files: facts },
  };
}
