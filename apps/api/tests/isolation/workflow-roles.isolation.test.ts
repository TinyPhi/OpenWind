/**
 * Tenant isolation tests for GET /admin/workflow-roles (ADR-030 Decision 4) and the per-module role summary
 * the install response carries (Decision 5).
 *
 * Real Postgres. The identity provider is the only mock: the project's roles are shared by every
 * organisation, while the holders of a role are read per organisation, and the route must only ever ask
 * about the caller's own organisation (taken from the token, never from the request).
 */

import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import {
  db,
  entityTypes,
  modules,
  workflows,
  workflowTransitions,
} from "@platform/db";
import type { AuthContext } from "@platform/auth";

const TENANT_A = "aaaaaaaa-5555-4000-a000-000000000051";
const TENANT_B = "bbbbbbbb-5555-4000-b000-000000000052";
const ORG_A = "org-a-5555";
const ORG_B = "org-b-5555";
const MODULE_SLUG = `roles-isolation-${Date.now()}`;

const idp = vi.hoisted(() => ({
  listProjectRoles: vi.fn(),
  readUserRoles: vi.fn(),
}));

vi.mock("../../src/lib/zitadel-management.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listProjectRoles: idp.listProjectRoles,
  readUserRoles: idp.readUserRoles,
}));

const { workflowRolesRouter } =
  await import("../../src/routes/admin/workflow-roles.js");
const { summarizeModuleRoles } =
  await import("../../src/lib/workflow-roles-report.js");

let moduleId: string;
let entityTypeA: string;
let entityTypeB: string;
let workflowA: string;
let workflowB: string;

function makeApp(tenantId: string, roles: string[], orgId?: string) {
  const app = new Hono<{ Variables: { auth: AuthContext } }>();
  app.use(
    "*",
    async (c: Context<{ Variables: { auth: AuthContext } }>, next: Next) => {
      c.set("auth", {
        tenantId,
        ...(orgId !== undefined ? { orgId } : {}),
        userId: "u-test",
        roles,
        email: "test@example.com",
      });
      await next();
    },
  );
  app.route("/admin/workflow-roles", workflowRolesRouter);
  return app;
}

interface Report {
  verified: boolean;
  workflows: Array<{
    workflowName: string;
    roles: Array<{ name: string; holders: number | null; status: string }>;
  }>;
}

beforeAll(async () => {
  const [mod] = await db
    .insert(modules)
    .values({ slug: MODULE_SLUG, name: "Roles isolation", version: "1.0.0" })
    .returning();
  if (!mod) throw new Error("module insert failed");
  moduleId = mod.id;

  const insertType = async (tenantId: string, name: string) => {
    const [row] = await db
      .insert(entityTypes)
      .values({
        tenantId,
        name,
        plural: `${name}s`,
        allowCustomFields: false,
        moduleId,
      })
      .returning();
    if (!row) throw new Error("entity type insert failed");
    return row.id;
  };
  entityTypeA = await insertType(TENANT_A, `roles_iso_a_${Date.now()}`);
  entityTypeB = await insertType(TENANT_B, `roles_iso_b_${Date.now()}`);

  const insertWorkflow = async (
    tenantId: string,
    entityTypeId: string,
    name: string,
    roles: string[][],
  ) => {
    const [wf] = await db
      .insert(workflows)
      .values({ tenantId, entityTypeId, name, initialState: "open" })
      .returning();
    if (!wf) throw new Error("workflow insert failed");
    await db.insert(workflowTransitions).values(
      roles.map((allowedRoles, i) => ({
        tenantId,
        workflowId: wf.id,
        fromState: `s${i}`,
        toState: `s${i + 1}`,
        allowedRoles,
      })),
    );
    return wf.id;
  };
  workflowA = await insertWorkflow(TENANT_A, entityTypeA, "Roles Isolation A", [
    ["legal", "ghost"],
    ["legal"],
  ]);
  workflowB = await insertWorkflow(TENANT_B, entityTypeB, "Roles Isolation B", [
    ["tenant_b_secret"],
  ]);
});

afterAll(async () => {
  await db
    .delete(workflowTransitions)
    .where(inArray(workflowTransitions.workflowId, [workflowA, workflowB]));
  await db
    .delete(workflows)
    .where(inArray(workflows.id, [workflowA, workflowB]));
  await db
    .delete(entityTypes)
    .where(inArray(entityTypes.id, [entityTypeA, entityTypeB]));
  await db.delete(modules).where(eq(modules.id, moduleId));
});

beforeEach(() => {
  vi.clearAllMocks();
  idp.listProjectRoles.mockResolvedValue(["admin", "legal", "tenant_b_secret"]);
  idp.readUserRoles.mockImplementation((orgId: string) =>
    Promise.resolve({
      rolesByUserId:
        orgId === ORG_A
          ? new Map([["u-a1", ["legal"]]])
          : new Map([
              ["u-b1", ["tenant_b_secret"]],
              ["u-b2", ["tenant_b_secret", "legal"]],
            ]),
      complete: true,
    }),
  );
});

describe("GET /admin/workflow-roles", () => {
  it("rejects a non-admin caller with 403", async () => {
    const res = await makeApp(TENANT_A, ["agent"], ORG_A).request(
      "/admin/workflow-roles",
    );

    expect(res.status).toBe(403);
    expect(idp.listProjectRoles).not.toHaveBeenCalled();
  });

  it("shows an admin only their own tenant's workflows and only their own organisation's holders", async () => {
    const res = await makeApp(TENANT_A, ["admin"], ORG_A).request(
      "/admin/workflow-roles",
    );

    expect(res.status).toBe(200);
    const { data } = (await res.json()) as { data: Report };
    expect(data.verified).toBe(true);
    expect(data.workflows.map((w) => w.workflowName)).toEqual([
      "Roles Isolation A",
    ]);
    expect(data.workflows[0]?.roles).toEqual([
      { name: "ghost", holders: 0, status: "not_defined" },
      { name: "legal", holders: 1, status: "held" },
    ]);
    expect(JSON.stringify(data)).not.toContain("tenant_b_secret");
    expect(idp.readUserRoles).toHaveBeenCalledTimes(1);
    expect(idp.readUserRoles).toHaveBeenCalledWith(ORG_A);
  });

  it("counts the other tenant's organisation for the other tenant's admin, never across", async () => {
    const res = await makeApp(TENANT_B, ["admin"], ORG_B).request(
      "/admin/workflow-roles",
    );

    const { data } = (await res.json()) as { data: Report };
    expect(data.workflows.map((w) => w.workflowName)).toEqual([
      "Roles Isolation B",
    ]);
    expect(data.workflows[0]?.roles).toEqual([
      { name: "tenant_b_secret", holders: 2, status: "held" },
    ]);
    expect(idp.readUserRoles).toHaveBeenCalledWith(ORG_B);
    expect(idp.readUserRoles).not.toHaveBeenCalledWith(ORG_A);
  });

  it("ignores an organisation id sent by the caller in the query string", async () => {
    const res = await makeApp(TENANT_A, ["admin"], ORG_A).request(
      `/admin/workflow-roles?orgId=${ORG_B}`,
    );

    expect(res.status).toBe(200);
    expect(idp.readUserRoles).toHaveBeenCalledWith(ORG_A);
    expect(idp.readUserRoles).not.toHaveBeenCalledWith(ORG_B);
  });

  it("reports every role as unverified, with no counts, when the project's roles cannot be read", async () => {
    idp.listProjectRoles.mockResolvedValue([]);

    const res = await makeApp(TENANT_A, ["admin"], ORG_A).request(
      "/admin/workflow-roles",
    );

    const { data } = (await res.json()) as { data: Report };
    expect(data.verified).toBe(false);
    expect(data.workflows[0]?.roles).toEqual([
      { name: "ghost", holders: null, status: "unverified" },
      { name: "legal", holders: null, status: "unverified" },
    ]);
  });

  it("shows no counts for a caller whose token carries no organisation", async () => {
    const res = await makeApp(TENANT_A, ["admin"]).request(
      "/admin/workflow-roles",
    );

    const { data } = (await res.json()) as { data: Report };
    expect(idp.readUserRoles).not.toHaveBeenCalled();
    expect(data.workflows[0]?.roles.every((r) => r.holders === null)).toBe(
      true,
    );
  });
});

describe("summarizeModuleRoles", () => {
  it("lists only the roles the caller's tenant's copy of the module uses that nobody can use", async () => {
    const summary = await summarizeModuleRoles(TENANT_A, ORG_A, MODULE_SLUG);

    expect(summary).toEqual({
      verified: true,
      notDefined: ["ghost"],
      heldByNobody: [],
    });
  });

  it("returns nothing for a module the tenant has no workflows of", async () => {
    const summary = await summarizeModuleRoles(
      TENANT_A,
      ORG_A,
      "no-such-module-5555",
    );

    expect(summary).toEqual({
      verified: true,
      notDefined: [],
      heldByNobody: [],
    });
  });
});
