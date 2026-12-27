/**
 * The admin lists that page oldest first (labels, services, teams, notification
 * policies, schedule rules), and the engine's lists of sub-tasks, linked
 * tickets and record types, must not repeat the cursor's own row on the next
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
  entityInstances,
  entityRelations,
  labels,
  services,
  teams,
  notificationPolicies,
  scheduleRules,
} from "@platform/db";
import {
  listChildInstances,
  listEntityTypes,
  listRelations,
} from "@platform/entity-engine";
import type { AuthContext } from "@platform/auth";
import { labelsRouter } from "../../src/routes/admin/labels.js";
import { servicesRouter } from "../../src/routes/admin/services.js";
import { teamsRouter } from "../../src/routes/admin/teams.js";
import { notificationPoliciesRouter } from "../../src/routes/admin/notification-policies.js";
import { scheduleRulesRouter } from "../../src/routes/admin/schedule-rules.js";

const TENANT = "aaaaaaaa-7777-4000-a000-000000000037";
const MODULE = "aaaaaaaa-7777-4000-a000-000000000038";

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
  await db.delete(entityRelations).where(eq(entityRelations.tenantId, TENANT));
  await db.delete(entityInstances).where(eq(entityInstances.tenantId, TENANT));
  await db.delete(entityTypes).where(eq(entityTypes.tenantId, TENANT));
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

type Page = { data: { id: string }[]; nextCursor: string | null };

/** Reads page by page, one row at a time; the page cap ends a list that never does. */
async function readAll(
  list: (cursor: string | undefined) => Promise<Page>,
): Promise<string[]> {
  const seen: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 50; page++) {
    const { data, nextCursor } = await list(cursor);
    seen.push(...data.map((r) => r.id));
    if (nextCursor === null) return seen;
    cursor = nextCursor;
  }
  throw new Error("the list never ended");
}

describe("entity-engine lists", () => {
  let parentId: string;

  beforeAll(async () => {
    const instances = await db
      .insert(entityInstances)
      .values(
        [0, 1, 2, 3].map(() => ({
          tenantId: TENANT,
          entityTypeId,
          fields: {},
          createdBy: "u-test",
        })),
      )
      .returning({ id: entityInstances.id });
    const [parent, ...others] = instances;
    if (!parent) throw new Error("record insert failed");
    parentId = parent.id;
    await db.insert(entityRelations).values(
      ["parent_of", "references"].flatMap((relationType) =>
        others.map((other, i) => ({
          tenantId: TENANT,
          fromInstanceId: parentId,
          toInstanceId: other.id,
          relationType,
          createdAt: rows[i]?.common.createdAt,
        })),
      ),
    );
    await db.insert(entityTypes).values(
      rows.map((r, i) => ({
        tenantId: TENANT,
        name: `cursor_type_${i}`,
        plural: `cursor_types_${i}`,
        moduleId: MODULE,
        createdAt: r.common.createdAt,
      })),
    );
  });

  it.each([
    [
      "sub-tasks",
      (cursor?: string) =>
        listChildInstances(db, TENANT, parentId, { limit: 1, cursor }),
    ],
    [
      "linked tickets",
      (cursor?: string) =>
        listRelations(db, TENANT, parentId, {
          relationType: "references",
          direction: "from",
          limit: 1,
          cursor,
        }),
    ],
    [
      "record types",
      (cursor?: string) =>
        listEntityTypes(db, TENANT, {
          moduleId: MODULE,
          limit: 1,
          cursor,
        }),
    ],
  ])("lists every row of %s once, page by page", async (_name, list) => {
    const seen = await readAll(list);
    expect(seen).toHaveLength(3);
    expect(new Set(seen).size).toBe(3);
  });
});
