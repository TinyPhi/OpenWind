/**
 * GET /admin/system-logs — minimal viewer for system.error notifications
 * (docs/specs/in-app-notification-hub.md, T9). Deliberately small: a raw
 * queryable list, not a full observability/log-aggregation product.
 */
import {
  cursorTimestamp,
  formatCreatedAtCursor,
  olderThanCursor,
  parseCreatedAtCursor,
} from "../../lib/created-at-cursor.js";
import { zValidator } from "../../lib/validator.js";
import { z } from "zod";
import { requireAuth, requireRole } from "@platform/auth";
import { withTenantContext, notifications } from "@platform/db";
import { eq, and, desc } from "drizzle-orm";
import { factory } from "./factory.js";

const SystemLogsQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
});

export const getSystemLogsHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  zValidator("query", SystemLogsQuerySchema),
  async (c) => {
    const { tenantId } = c.get("auth");
    const { cursor, limit } = c.req.valid("query");
    const parsedCursor = parseCreatedAtCursor(cursor);

    const rows = await withTenantContext(tenantId, (tx) =>
      tx
        .select({
          id: notifications.id,
          title: notifications.title,
          body: notifications.body,
          createdAt: notifications.createdAt,
          cursorAt: cursorTimestamp(notifications.createdAt),
        })
        .from(notifications)
        .where(
          and(
            eq(notifications.tenantId, tenantId),
            eq(notifications.type, "system.error"),
            parsedCursor
              ? olderThanCursor(
                  notifications.createdAt,
                  notifications.id,
                  parsedCursor,
                )
              : undefined,
          ),
        )
        .orderBy(desc(notifications.createdAt), desc(notifications.id))
        .limit(limit),
    );

    const last = rows.at(-1);
    const nextCursor = last
      ? formatCreatedAtCursor({ createdAt: last.cursorAt, id: last.id })
      : null;

    return c.json({
      data: rows.map((r) => ({
        id: r.id,
        title: r.title,
        body: r.body,
        createdAt: r.createdAt,
      })),
      meta: { nextCursor: rows.length === limit ? nextCursor : null },
    });
  },
);
