import { sql, type AnyColumn, type SQL } from "drizzle-orm";

export type CursorPage<T> = {
  data: T[];
  nextCursor: string | null;
};

export type CursorOrder = "asc" | "desc";

// `order` is written only for a descending cursor, so an ascending cursor is byte-identical to the
// ones issued before ordering existed and those still decode as ascending.
type CursorPayload = { createdAt: string; id: string; order?: CursorOrder };

export function encodeCursor(
  createdAt: Date,
  id: string,
  order: CursorOrder = "asc",
): string {
  const payload: CursorPayload = {
    createdAt: createdAt.toISOString(),
    id,
    ...(order === "desc" && { order }),
  };
  return Buffer.from(JSON.stringify(payload)).toString("base64url");
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function decodeCursor(
  cursor: string,
): { createdAt: Date; id: string; order: CursorOrder } | null {
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf-8");
    const payload = JSON.parse(raw) as CursorPayload;
    if (
      typeof payload.createdAt !== "string" ||
      typeof payload.id !== "string" ||
      !UUID_RE.test(payload.id)
    ) {
      return null;
    }
    const createdAt = new Date(payload.createdAt);
    const year = createdAt.getUTCFullYear();
    if (isNaN(createdAt.getTime()) || year < 1970 || year > 9999) return null;
    return {
      createdAt,
      id: payload.id,
      order: payload.order === "desc" ? "desc" : "asc",
    };
  } catch {
    return null;
  }
}

/**
 * `created_at` cut to the millisecond a cursor can hold. Sort by this, not by the column: Postgres keeps
 * microseconds, so a cursor's own row would otherwise come after its cursor and be listed again.
 */
export function cursorTime(createdAt: AnyColumn): SQL {
  return sql`date_trunc('milliseconds', ${createdAt})`;
}

/** The rows after an ascending cursor, for a list sorted by `cursorTime(createdAt)` and then `id`. */
export function afterCursor(
  createdAt: AnyColumn,
  id: AnyColumn,
  cursor: { createdAt: Date; id: string },
): SQL {
  return sql`(${cursorTime(createdAt)}, ${id}) > (${cursor.createdAt.toISOString()}::timestamptz, ${cursor.id}::uuid)`;
}

export const MAX_PAGE_SIZE = 100;
export const DEFAULT_PAGE_SIZE = 50;
