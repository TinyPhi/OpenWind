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

export function decodeCursor(
  cursor: string,
): { createdAt: Date; id: string; order: CursorOrder } | null {
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf-8");
    const payload = JSON.parse(raw) as CursorPayload;
    if (
      typeof payload.createdAt !== "string" ||
      typeof payload.id !== "string"
    ) {
      return null;
    }
    const createdAt = new Date(payload.createdAt);
    if (isNaN(createdAt.getTime())) return null;
    return {
      createdAt,
      id: payload.id,
      order: payload.order === "desc" ? "desc" : "asc",
    };
  } catch {
    return null;
  }
}

export const MAX_PAGE_SIZE = 100;
export const DEFAULT_PAGE_SIZE = 50;
