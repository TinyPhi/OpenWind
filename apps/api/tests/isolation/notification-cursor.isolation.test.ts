/**
 * GET /notifications and GET /admin/system-logs must not skip rows that differ
 * only in microseconds when a page ends between them.
 *
 * Runs against a real Postgres instance (no mocks).
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import {
  db,
  tenants,
  notifications,
  notificationRecipients,
} from "@platform/db";
import type { AuthContext } from "@platform/auth";
import { listNotificationsHandler } from "../../src/routes/notifications/list.js";
import { getSystemLogsHandler } from "../../src/routes/admin/system-logs.js";

const TENANT = "aaaaaaaa-3333-4000-a000-000000000037";
const USER = "notif_cursor_user";

const ids: string[] = [];

const app = new Hono<{ Variables: { auth: AuthContext } }>();
app.use("*", async (c, next) => {
  c.set("auth", {
    tenantId: TENANT,
    userId: USER,
    displayName: "Cursor User",
    roles: ["admin"],
    email: "test@example.com",
  });
  await next();
});
app.get("/notifications", ...listNotificationsHandler);
app.get("/system-logs", ...getSystemLogsHandler);

beforeAll(async () => {
  await db.insert(tenants).values({
    id: TENANT,
    name: "Notif Cursor Tenant",
    slug: `notif-cursor-${Date.now()}`,
  });
  // Newest first, all inside one millisecond.
  for (const micros of ["123900", "123456", "123100"]) {
    const [row] = await db
      .insert(notifications)
      .values({
        tenantId: TENANT,
        type: "system.error",
        title: "Error",
        body: micros,
        createdAt: sql`${`2026-01-02 00:00:00.${micros}+00`}::timestamptz`,
      })
      .returning({ id: notifications.id });
    if (!row) throw new Error("seed failed");
    ids.push(row.id);
    await db.insert(notificationRecipients).values({
      notificationId: row.id,
      tenantId: TENANT,
      userId: USER,
    });
  }
});

afterAll(async () => {
  await db
    .delete(notificationRecipients)
    .where(eq(notificationRecipients.tenantId, TENANT));
  await db.delete(notifications).where(eq(notifications.tenantId, TENANT));
  await db.delete(tenants).where(eq(tenants.id, TENANT));
});

describe.each(["/notifications", "/system-logs"])("GET %s", (path) => {
  it("lists every row once when all fall in one millisecond", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page++) {
      const query = new URLSearchParams({ limit: "1" });
      if (cursor) query.set("cursor", cursor);
      const res = await app.request(`${path}?${query.toString()}`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        data: { id: string }[];
        nextCursor?: string | null;
        meta?: { nextCursor: string | null };
      };
      seen.push(...body.data.map((r) => r.id));
      cursor = body.nextCursor ?? body.meta?.nextCursor ?? null;
      if (cursor === null) break;
    }
    expect(seen).toEqual(ids);
  });
});
