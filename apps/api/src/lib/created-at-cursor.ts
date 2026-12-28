import { sql, type AnyColumn, type SQL } from "drizzle-orm";
import { z } from "zod";

/**
 * Keyset cursor "<created_at>_<id>" for lists ordered newest first by (created_at, id).
 *
 * The timestamp travels as text: a JS Date keeps milliseconds, the column keeps microseconds, and a
 * cursor cut to milliseconds skips the rows of the same millisecond at a page edge (the audit log had
 * the same bug, see queryAuditLog in @platform/audit).
 */
export interface CreatedAtCursor {
  /** ISO time in UTC. Six decimals; three in a cursor handed out by an older version. */
  createdAt: string;
  id: string;
}

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}(?:\d{3})?Z$/;

/** The column as ISO text with all its microseconds; select it to build the next cursor. */
export function cursorTimestamp(createdAt: AnyColumn): SQL<string> {
  return sql<string>`to_char(${createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

export function formatCreatedAtCursor(cursor: CreatedAtCursor): string {
  return `${cursor.createdAt}_${cursor.id}`;
}

/** null for a missing or malformed cursor, which lists from the start. */
export function parseCreatedAtCursor(
  cursor: string | undefined,
): CreatedAtCursor | null {
  if (!cursor) return null;
  const idx = cursor.lastIndexOf("_");
  if (idx === -1) return null;
  const createdAt = cursor.slice(0, idx);
  const id = cursor.slice(idx + 1);
  if (!ISO_UTC.test(createdAt) || !z.guid().safeParse(id).success) return null;
  // A date such as 30 February either does not parse or moves to another day; Postgres refuses it.
  const time = new Date(createdAt);
  if (
    Number.isNaN(time.getTime()) ||
    time.toISOString().slice(0, 19) !== createdAt.slice(0, 19)
  ) {
    return null;
  }
  return { createdAt, id };
}

/** The rows that come after the cursor in a list ordered newest first. */
export function olderThanCursor(
  createdAt: AnyColumn,
  id: AnyColumn,
  cursor: CreatedAtCursor,
): SQL {
  return sql`(${createdAt}, ${id}) < (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`;
}
