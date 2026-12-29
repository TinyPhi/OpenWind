import { describe, it, expect, beforeEach, vi } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import type { AuthContext } from "@platform/auth";
import type * as PlatformDb from "@platform/db";

type Env = { Variables: { auth: AuthContext } };

const { query } = vi.hoisted(() => ({
  query: {
    selected: [] as unknown[],
    where: [] as unknown[],
    results: [] as unknown[][],
  },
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
    select: (fields?: unknown) => {
      query.selected.push(fields);
      return tx;
    },
    from: () => tx,
    where: (condition: unknown) => {
      query.where.push(condition);
      return tx;
    },
    orderBy: () => tx,
    limit: () => Promise.resolve(query.results.shift() ?? []),
  };
  return {
    ...actual,
    withTenantContext: (_tenant: string, fn: (t: unknown) => unknown) => fn(tx),
  };
});

const { labelsRouter } = await import("./labels.js");
const { servicesRouter } = await import("./services.js");
const { teamsRouter } = await import("./teams.js");
const { notificationPoliciesRouter } =
  await import("./notification-policies.js");
const { scheduleRulesRouter } = await import("./schedule-rules.js");

const ID = "11111111-1111-4111-8111-111111111111";
const CREATED_AT = "2026-01-02 00:00:00.123456+00";

describe.each([
  ["labels", labelsRouter],
  ["services", servicesRouter],
  ["teams", teamsRouter],
  ["notification-policies", notificationPoliciesRouter],
  ["schedule-rules", scheduleRulesRouter],
])("GET /admin/%s — next page", (path, router) => {
  beforeEach(() => {
    query.selected = [];
    query.where = [];
    query.results = [[{ createdAt: CREATED_AT, id: ID }], []];
  });

  it("starts after the cursor's row with all its microseconds", async () => {
    const app = new Hono<Env>();
    app.route(`/${path}`, router);
    const res = await app.request(`/${path}?cursor=${ID}`);
    expect(res.status).toBe(200);

    const dialect = new PgDialect();
    const cursorFields = query.selected[0] as { createdAt: SQL };
    expect(dialect.sqlToQuery(cursorFields.createdAt).sql).toMatch(
      /"created_at"::text$/,
    );
    const { sql, params } = dialect.sqlToQuery(query.where[1] as SQL);
    expect(params.slice(-2)).toEqual([CREATED_AT, ID]);
    expect(sql).toMatch(/> \(\$\d+::timestamptz, \$\d+::uuid\)/);
  });
});
