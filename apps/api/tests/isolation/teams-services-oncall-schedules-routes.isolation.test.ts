/**
 * Tenant isolation tests for the /admin/teams, /admin/services, and
 * /admin/on-call-schedules ROUTES (PR #590) -- the existing
 * teams.isolation.test.ts / services.isolation.test.ts /
 * on-call-schedules.isolation.test.ts files only exercise the raw tables
 * via withTenantContext, not the actual HTTP routes. Mirrors
 * labels-and-notification-policies-routes.isolation.test.ts's pattern:
 * mount the real router behind a pre-populated `auth` context (requireAuth
 * short-circuits when `c.get("auth")` is already set), issue real HTTP
 * requests against a real Postgres instance (run with docker compose up -d).
 */

import { describe, it, expect, afterAll, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import {
  db,
  tenants,
  tenantUsers,
  teams,
  services,
  onCallSchedules,
} from "@platform/db";
import type { AuthContext } from "@platform/auth";
import { teamsRouter } from "../../src/routes/admin/teams.js";
import { servicesRouter } from "../../src/routes/admin/services.js";
import { onCallSchedulesRouter } from "../../src/routes/admin/on-call-schedules.js";

const TENANT_A = "aaaaaaaa-9999-4000-a000-000000000001";
const TENANT_B = "bbbbbbbb-9999-4000-b000-000000000002";
const USER_A = "aaaaaaaa-9999-4000-a000-000000000900";
const USER_B = "bbbbbbbb-9999-4000-b000-000000000900";

// Schedule writes confirm every picked person's on-call role with Zitadel (spec R13a) and
// refuse the pick when they can't, so this suite stands in for Zitadel at that boundary: both
// test users hold the admin role. Everything else (the router, the database, RLS) is real.
vi.mock("../../src/lib/zitadel-management.js", () => ({
  listUserRolesByUserId: () =>
    Promise.resolve(
      new Map<string, string[]>([
        ["aaaaaaaa-9999-4000-a000-000000000900", ["admin"]],
        ["bbbbbbbb-9999-4000-b000-000000000900", ["admin"]],
      ]),
    ),
  // Reached only for a picked person with no tenant_users row yet; none here, so an empty org.
  listOrgUsers: () => Promise.resolve([]),
}));

function makeApp(tenantId: string, userId: string, roles: string[]) {
  const app = new Hono<{ Variables: { auth: AuthContext } }>();
  app.use(
    "*",
    async (c: Context<{ Variables: { auth: AuthContext } }>, next: Next) => {
      c.set("auth", {
        tenantId,
        userId,
        roles,
        email: "test@example.com",
        // Without an org there is nobody to confirm roles against, so the route refuses picks.
        orgId: "isolation-test-org",
      });
      await next();
    },
  );
  app.route("/admin/teams", teamsRouter);
  app.route("/admin/services", servicesRouter);
  app.route("/admin/on-call-schedules", onCallSchedulesRouter);
  return app;
}

afterAll(async () => {
  await db
    .delete(onCallSchedules)
    .where(inArray(onCallSchedules.tenantId, [TENANT_A, TENANT_B]));
  await db
    .delete(services)
    .where(inArray(services.tenantId, [TENANT_A, TENANT_B]));
  await db.delete(teams).where(inArray(teams.tenantId, [TENANT_A, TENANT_B]));
  await db
    .delete(tenantUsers)
    .where(inArray(tenantUsers.tenantId, [TENANT_A, TENANT_B]));
  await db.delete(tenants).where(inArray(tenants.id, [TENANT_A, TENANT_B]));
});

describe("teams router — tenant isolation", () => {
  it("Tenant B cannot read, update, or delete Tenant A's team via the real route", async () => {
    await db.insert(tenants).values([
      {
        id: TENANT_A,
        name: "Teams Route A",
        slug: `teams-route-a-${TENANT_A}`,
      },
      {
        id: TENANT_B,
        name: "Teams Route B",
        slug: `teams-route-b-${TENANT_B}`,
      },
    ]);

    const appA = makeApp(TENANT_A, USER_A, ["admin"]);
    const createRes = await appA.request("/admin/teams", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "route-isolation-team" }),
    });
    expect(createRes.status).toBe(201);
    const { data: created } = (await createRes.json()) as {
      data: { id: string };
    };

    const appB = makeApp(TENANT_B, USER_B, ["admin"]);

    const getRes = await appB.request(`/admin/teams/${created.id}`);
    expect(getRes.status).toBe(404);

    const patchRes = await appB.request(`/admin/teams/${created.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "smuggled-rename" }),
    });
    expect(patchRes.status).toBe(404);

    const deleteRes = await appB.request(`/admin/teams/${created.id}`, {
      method: "DELETE",
    });
    expect(deleteRes.status).toBe(404);

    const listRes = await appB.request("/admin/teams");
    const { data: listB } = (await listRes.json()) as {
      data: { id: string }[];
    };
    expect(listB.some((t) => t.id === created.id)).toBe(false);
  });
});

describe("services router — tenant isolation", () => {
  it("Tenant B cannot read, update, or delete Tenant A's service via the real route", async () => {
    const appA = makeApp(TENANT_A, USER_A, ["admin"]);
    const createRes = await appA.request("/admin/services", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "route-isolation-service" }),
    });
    expect(createRes.status).toBe(201);
    const { data: created } = (await createRes.json()) as {
      data: { id: string };
    };

    const appB = makeApp(TENANT_B, USER_B, ["admin"]);

    const getRes = await appB.request(`/admin/services/${created.id}`);
    expect(getRes.status).toBe(404);

    const patchRes = await appB.request(`/admin/services/${created.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "smuggled-rename" }),
    });
    expect(patchRes.status).toBe(404);

    const deleteRes = await appB.request(`/admin/services/${created.id}`, {
      method: "DELETE",
    });
    expect(deleteRes.status).toBe(404);

    const listRes = await appB.request("/admin/services");
    const { data: listB } = (await listRes.json()) as {
      data: { id: string }[];
    };
    expect(listB.some((s) => s.id === created.id)).toBe(false);
  });
});

describe("on-call-schedules router — tenant isolation", () => {
  it("Tenant B cannot read, update, or delete Tenant A's schedule via the real route", async () => {
    const [teamA] = await db
      .insert(teams)
      .values({
        tenantId: TENANT_A,
        name: "On-Call Route Team A",
        createdBy: USER_A,
      })
      .returning({ id: teams.id });
    await db.insert(tenantUsers).values({
      tenantId: TENANT_A,
      userId: USER_A,
      email: "usera@example.com",
      displayName: "User A",
    });

    const appA = makeApp(TENANT_A, USER_A, ["admin"]);
    const createRes = await appA.request("/admin/on-call-schedules", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        teamId: teamA!.id,
        label: "Route Isolation Week",
        startsAt: "2026-11-01T00:00:00Z",
        endsAt: "2026-11-08T00:00:00Z",
        primaryUserId: USER_A,
      }),
    });
    expect(createRes.status).toBe(201);
    const { data: created } = (await createRes.json()) as {
      data: { id: string };
    };

    const appB = makeApp(TENANT_B, USER_B, ["admin"]);

    const getRes = await appB.request(`/admin/on-call-schedules/${created.id}`);
    expect(getRes.status).toBe(404);

    const patchRes = await appB.request(
      `/admin/on-call-schedules/${created.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "smuggled-rename" }),
      },
    );
    expect(patchRes.status).toBe(404);

    const deleteRes = await appB.request(
      `/admin/on-call-schedules/${created.id}`,
      { method: "DELETE" },
    );
    expect(deleteRes.status).toBe(404);

    const listRes = await appB.request("/admin/on-call-schedules");
    const { data: listB } = (await listRes.json()) as {
      data: { id: string }[];
    };
    expect(listB.some((s) => s.id === created.id)).toBe(false);
  });

  it("GET list returns a schedule that overlaps the from/to window without being fully contained in it", async () => {
    // Regression test for a real bug: the route used to filter with
    // startsAt >= from && endsAt <= to (full containment), so a schedule
    // extending even a minute past the queried window's edge -- routine
    // for a week-long schedule queried against a calendar-week boundary --
    // silently never appeared. Fixed to startsAt <= to && endsAt >= from
    // (interval overlap).
    const [team] = await db
      .insert(teams)
      .values({
        tenantId: TENANT_A,
        name: "Overlap Query Team",
        createdBy: USER_A,
      })
      .returning({ id: teams.id });

    const appA = makeApp(TENANT_A, USER_A, ["admin"]);
    const createRes = await appA.request("/admin/on-call-schedules", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        teamId: team!.id,
        label: "Overlap Query Week",
        startsAt: "2026-12-01T00:00:00Z",
        endsAt: "2026-12-08T00:00:00Z",
        primaryUserId: USER_A,
      }),
    });
    expect(createRes.status).toBe(201);
    const { data: created } = (await createRes.json()) as {
      data: { id: string };
    };

    // Query window's `to` ends an hour before the schedule's own end --
    // under the old containment check this would have been excluded.
    const params = new URLSearchParams({
      teamId: team!.id,
      from: "2026-11-30T00:00:00Z",
      to: "2026-12-07T23:00:00Z",
    });
    const listRes = await appA.request(
      `/admin/on-call-schedules?${params.toString()}`,
    );
    expect(listRes.status).toBe(200);
    const { data: list } = (await listRes.json()) as {
      data: { id: string }[];
    };
    expect(list.some((s) => s.id === created.id)).toBe(true);
  });
});

describe("PATCH with null clears an optional field in the database", () => {
  const patch = (path: string, body: unknown): Promise<Response> =>
    Promise.resolve(
      makeApp(TENANT_A, USER_A, ["admin"]).request(path, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

  it("clears a team's description, a service's description and team, and an on-call window's backup and escalation manager", async () => {
    const [team] = await db
      .insert(teams)
      .values({
        tenantId: TENANT_A,
        name: "Clearing Team",
        description: "old",
        createdBy: USER_A,
      })
      .returning({ id: teams.id });
    const [service] = await db
      .insert(services)
      .values({
        tenantId: TENANT_A,
        name: "Clearing Service",
        description: "old",
        teamId: team!.id,
        createdBy: USER_A,
      })
      .returning({ id: services.id });
    const [window] = await db
      .insert(onCallSchedules)
      .values({
        tenantId: TENANT_A,
        teamId: team!.id,
        label: "Clearing Week",
        startsAt: new Date("2099-11-01T00:00:00Z"),
        endsAt: new Date("2099-11-08T00:00:00Z"),
        primaryUserId: USER_A,
        backupUserId: "old-backup",
        escalationManagerUserId: "old-manager",
        createdBy: USER_A,
      })
      .returning({ id: onCallSchedules.id });

    const responses = [
      await patch(`/admin/teams/${team!.id}`, { description: null }),
      await patch(`/admin/services/${service!.id}`, {
        description: null,
        teamId: null,
      }),
      await patch(`/admin/on-call-schedules/${window!.id}`, {
        backupUserId: null,
        escalationManagerUserId: null,
      }),
    ];
    expect(responses.map((r) => r.status)).toEqual([200, 200, 200]);

    const [teamRow] = await db
      .select()
      .from(teams)
      .where(eq(teams.id, team!.id));
    expect(teamRow?.description).toBeNull();
    const [serviceRow] = await db
      .select()
      .from(services)
      .where(eq(services.id, service!.id));
    expect(serviceRow).toMatchObject({ description: null, teamId: null });
    const [windowRow] = await db
      .select()
      .from(onCallSchedules)
      .where(eq(onCallSchedules.id, window!.id));
    expect(windowRow).toMatchObject({
      primaryUserId: USER_A,
      backupUserId: null,
      escalationManagerUserId: null,
    });
  });
});
