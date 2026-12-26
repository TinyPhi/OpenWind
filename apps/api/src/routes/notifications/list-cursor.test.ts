import { describe, it, expect, beforeEach, vi } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import type { AuthContext } from "@platform/auth";
import type * as PlatformDb from "@platform/db";

type Env = { Variables: { auth: AuthContext } };

const { query } = vi.hoisted(() => ({
  query: { rows: [] as unknown[], where: undefined as unknown },
}));

vi.mock("@platform/auth", () => ({
  requireAuth: () => async (c: Context<Env>, next: Next) => {
    c.set("auth", {
      tenantId: "aaaaaaaa-0000-4000-8000-000000000001",
      userId: "user-1",
      displayName: "User One",
      roles: ["admin"],
      email: "test@example.com",
    });
    await next();
  },
  requireRole: () => async (_c: Context, next: Next) => {
    await next();
  },
}));

vi.mock("@platform/db", async (importOriginal) => {
  const actual = await importOriginal<typeof PlatformDb>();
  const tx = {
    select: () => tx,
    from: () => tx,
    innerJoin: () => tx,
    where: (condition: unknown) => {
      query.where = condition;
      return tx;
    },
    orderBy: () => tx,
    limit: () => Promise.resolve(query.rows),
  };
  return {
    ...actual,
    withTenantContext: (_tenant: string, fn: (t: unknown) => unknown) => fn(tx),
    withTenantAndUserContext: (
      _tenant: string,
      _user: string,
      fn: (t: unknown) => unknown,
    ) => fn(tx),
  };
});

const { listNotificationsHandler } = await import("./list.js");
const { getSystemLogsHandler } = await import("../admin/system-logs.js");

const app = new Hono<Env>();
app.get("/notifications", ...listNotificationsHandler);
app.get("/system-logs", ...getSystemLogsHandler);

const ID = "11111111-1111-4111-8111-111111111111";
const CURSOR_AT = "2026-01-02T00:00:00.123456Z";

interface Page {
  data: Record<string, unknown>[];
  nextCursor?: string | null;
  meta?: { nextCursor: string | null };
}

describe.each(["/notifications", "/system-logs"])(
  "GET %s — page edge inside one millisecond",
  (path) => {
    beforeEach(() => {
      query.where = undefined;
      query.rows = [
        {
          id: ID,
          type: "system.error",
          title: "Title",
          body: "Body",
          link: null,
          createdAt: new Date(CURSOR_AT),
          cursorAt: CURSOR_AT,
          readAt: null,
        },
      ];
    });

    it("hands out a cursor with the microseconds of the last row", async () => {
      const res = await app.request(`${path}?limit=1`);
      expect(res.status).toBe(200);
      const page = (await res.json()) as Page;
      expect(page.nextCursor ?? page.meta?.nextCursor).toBe(
        `${CURSOR_AT}_${ID}`,
      );
      expect(page.data[0]).not.toHaveProperty("cursorAt");
    });

    it("compares with the microseconds of the cursor", async () => {
      const res = await app.request(
        `${path}?cursor=${encodeURIComponent(`${CURSOR_AT}_${ID}`)}`,
      );
      expect(res.status).toBe(200);
      const { sql, params } = new PgDialect().sqlToQuery(query.where as SQL);
      expect(params.slice(-2)).toEqual([CURSOR_AT, ID]);
      expect(sql).toMatch(
        /\("notifications"\."created_at", "notifications"\."id"\) < \(\$\d+::timestamptz, \$\d+::uuid\)/,
      );
    });
  },
);
