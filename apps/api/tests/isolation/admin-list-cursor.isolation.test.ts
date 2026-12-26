/**
 * The admin lists that page oldest first (labels, services, teams, notification
 * policies, schedule rules) must not repeat the cursor's own row on the next
 * page. created_at keeps microseconds; a cursor cut to milliseconds sorts
 * before its own row.
 *
 * Runs against a real Postgres instance (no mocks).
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import {
  db,
  tenants,
  entityTypes,
  labels,
  services,
  teams,
  notificationPolicies,
  scheduleRules,
} from "@platform/db";
import type { AuthContext } from "@platform/auth";
import { labelsRouter } from "../../src/routes/admin/labels.js";
import { servicesRouter } from "../../src/routes/admin/services.js";
import { teamsRouter } from "../../src/routes/admin/teams.js";
import { notificationPoliciesRouter } from "../../src/routes/admin/notification-policies.js";
import { scheduleRulesRouter } from "../../src/routes/admin/schedule-rules.js";

const TENANT = "aaaaaaaa-7777-4000-a000-000000000037";

const app = new Hono<{ Variables: { auth: AuthContext } }>();
app.use("*", async (c, next) => {
  c.set("auth", {
    tenantId: TENANT,
    userId: "u-test",
    displayName: "Test User",
    roles: ["admin"],
    email: "test@example.com",
  });
  await next();
});
app.route("/labels", labelsRouter);
app.route("/services", servicesRouter);
app.route("/teams", teamsRouter);
app.route("/notification-policies", notificationPoliciesRouter);
app.route("/schedule-rules", scheduleRulesRouter);

let entityTypeId: string;

// Three rows inside one millisecond.
const rows = ["low", "medium", "high"].map((severity, i) => ({
  name: `Row ${i}`,
  severity,
  common: {
    tenantId: TENANT,
    createdBy: "u-test",
    createdAt: sql`${`2026-01-02 00:00:00.12345${i}+00`}::timestamptz`,
  },
}));

beforeAll(async () => {
  await db.insert(tenants).values({
    id: TENANT,
    name: "Admin List Cursor",
    slug: `admin-list-cursor-${Date.now()}`,
  });
  const ts = Date.now();
  const [entityType] = await db
    .insert(entityTypes)
    .values({
      tenantId: null,
      name: `list_cursor_${ts}`,
      plural: `list_cursors_${ts}`,
      allowCustomFields: true,
    })
    .returning({ id: entityTypes.id });
  if (!entityType) throw new Error("entity type insert failed");
  entityTypeId = entityType.id;
  await db
    .insert(labels)
    .values(rows.map((r) => ({ ...r.common, name: r.name, color: "#123456" })));
  await db
    .insert(services)
    .values(rows.map((r) => ({ ...r.common, name: r.name })));
  await db
    .insert(teams)
    .values(rows.map((r) => ({ ...r.common, name: r.name })));
  await db.insert(notificationPolicies).values(
    rows.map((r) => ({
      ...r.common,
      severity: r.severity,
      channels: ["email"],
    })),
  );
  await db.insert(scheduleRules).values(
    rows.map((r) => ({
      ...r.common,
      name: r.name,
      cronExpr: "0 9 * * *",
      entityTypeId,
      template: { title: "Row" },
    })),
  );
});

afterAll(async () => {
  for (const table of [
    labels,
    services,
    teams,
    notificationPolicies,
    scheduleRules,
  ]) {
    await db.delete(table).where(eq(table.tenantId, TENANT));
  }
  await db.delete(entityTypes).where(eq(entityTypes.id, entityTypeId));
  await db.delete(tenants).where(eq(tenants.id, TENANT));
});

describe.each([
  "labels",
  "services",
  "teams",
  "notification-policies",
  "schedule-rules",
])("GET /admin/%s", (path) => {
  it("lists every row once, page by page", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page++) {
      const query = new URLSearchParams({ limit: "1" });
      if (cursor) query.set("cursor", cursor);
      const res = await app.request(`/${path}?${query.toString()}`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        data: { id: string }[];
        meta: { nextCursor: string | null };
      };
      seen.push(...body.data.map((r) => r.id));
      cursor = body.meta.nextCursor;
      if (cursor === null) break;
    }
    expect(seen).toHaveLength(3);
    expect(new Set(seen).size).toBe(3);
  });
});
