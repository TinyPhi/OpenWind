import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { AuthContext } from "@platform/auth";

const { mockSelectRows, mockUpdateEntity, mockAuditEntries } = vi.hoisted(
  () => ({
    mockSelectRows: [] as unknown[],
    mockUpdateEntity: vi.fn(async () => ({})),
    mockAuditEntries: [] as unknown[],
  }),
);

let authContext: AuthContext = {
  userId: "admin-1",
  tenantId: "00000000-0000-4000-8000-000000000001",
  orgId: "org-1",
  roles: ["admin"],
  email: "admin@example.com",
  displayName: "Admin",
  authMethod: "jwt",
};

vi.mock("@platform/auth", () => ({
  requireAuth:
    () =>
    async (
      c: { set: (k: string, v: unknown) => void },
      next: () => Promise<void>,
    ) => {
      c.set("auth", authContext);
      await next();
    },
  requireRole:
    (role: string) =>
    async (
      c: {
        get: (k: string) => AuthContext;
        json: (b: unknown, s: number) => Response;
      },
      next: () => Promise<void>,
    ) => {
      if (!c.get("auth").roles.includes(role)) {
        return c.json({ error: "FORBIDDEN" }, 403);
      }
      await next();
      return;
    },
}));

vi.mock("@platform/audit", () => ({
  writeAuditEntry: async (_tx: unknown, entry: unknown) => {
    mockAuditEntries.push(entry);
  },
}));

vi.mock("@platform/entity-engine", () => ({
  updateEntity: (...args: unknown[]) => mockUpdateEntity(...args),
}));

vi.mock("@platform/db", () => {
  const selectChain = () => {
    const result = mockSelectRows.shift() ?? [];
    const chain: Record<string, unknown> = {
      from: () => chain,
      leftJoin: () => chain,
      where: () => chain,
      orderBy: () => chain,
      limit: () => chain,
      offset: () => Promise.resolve(result),
      then: (
        onFulfilled: (v: unknown) => unknown,
        onRejected?: (e: unknown) => unknown,
      ) => Promise.resolve(result).then(onFulfilled, onRejected),
    };
    return chain;
  };
  const tx = {
    select: () => selectChain(),
    update: () => ({
      set: () => ({
        where: () => Promise.resolve([]),
      }),
    }),
  };
  return {
    withTenantContext: async (_t: string, fn: (t: unknown) => unknown) =>
      fn(tx),
    unmatchedPeople: {
      id: "id",
      tenantId: "tenantId",
      email: "email",
      kind: "kind",
      sourceServiceId: "sourceServiceId",
      workItemId: "workItemId",
      firstSeenAt: "firstSeenAt",
      resolvedAt: "resolvedAt",
      resolvedUserId: "resolvedUserId",
      resolvedBy: "resolvedBy",
    },
    registeredServices: {
      tenantId: "tenantId",
      id: "id",
      name: "name",
    },
    entityInstances: {
      id: "id",
      tenantId: "tenantId",
      assignedTo: "assignedTo",
      closedAt: "closedAt",
      deletedAt: "deletedAt",
    },
    tenantUsers: {
      tenantId: "tenantId",
      userId: "userId",
    },
  };
});

import { unmatchedPeopleRouter } from "./index.js";

function createTestApp() {
  const app = new Hono();
  app.route("/unmatched-people", unmatchedPeopleRouter);
  return app;
}

describe("unmatched-people routes (T10)", () => {
  beforeEach(() => {
    mockSelectRows.length = 0;
    mockUpdateEntity.mockClear();
    mockAuditEntries.length = 0;
    authContext = {
      userId: "admin-1",
      tenantId: "00000000-0000-4000-8000-000000000001",
      orgId: "org-1",
      roles: ["admin"],
      email: "admin@example.com",
      displayName: "Admin",
      authMethod: "jwt",
    };
  });

  it("rejects API keys and non-admins with 403", async () => {
    const app = createTestApp();
    authContext.authMethod = "api_key";
    const apiRes = await app.request("/unmatched-people");
    expect(apiRes.status).toBe(403);

    authContext.authMethod = "jwt";
    authContext.roles = ["agent"];
    const agentRes = await app.request("/unmatched-people");
    expect(agentRes.status).toBe(403);
  });

  it("lists unresolved entries for a tenant admin", async () => {
    const app = createTestApp();
    mockSelectRows.push([
      {
        id: "00000000-0000-4000-8000-000000000010",
        email: "missing@example.com",
        kind: "assignee",
      },
    ]);
    const res = await app.request("/unmatched-people");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: unknown[] };
    expect(body.data).toHaveLength(1);
  });

  it("returns 404 when resolving an entry belonging to another tenant or missing", async () => {
    const app = createTestApp();
    mockSelectRows.push([]); // entry not found in tenant
    const res = await app.request(
      "/unmatched-people/00000000-0000-4000-8000-000000000099/resolve",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: "user-1" }),
      },
    );
    expect(res.status).toBe(404);
  });

  it("resolves matching entries, assigns waiting open work items, and audits", async () => {
    const app = createTestApp();
    const rowId = "00000000-0000-4000-8000-000000000010";
    const workItemId = "00000000-0000-4000-8000-000000000020";

    mockSelectRows.push(
      [{ id: rowId, email: "missing@example.com" }],
      [{ userId: "user-1" }],
      [{ id: rowId, kind: "assignee", workItemId }],
      [{ id: workItemId }],
    );

    const res = await app.request(`/unmatched-people/${rowId}/resolve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: "user-1" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: {
        resolvedCount: number;
        assignedWorkItemCount: number;
        hasMoreAssignments: boolean;
      };
    };
    expect(body.data).toEqual({
      resolvedCount: 1,
      assignedWorkItemCount: 1,
      hasMoreAssignments: false,
    });
    expect(mockUpdateEntity).toHaveBeenCalledWith(
      expect.anything(),
      "00000000-0000-4000-8000-000000000001",
      workItemId,
      {
        assignedTo: "user-1",
        actorId: "admin-1",
        actorType: "user",
      },
    );
    expect(mockAuditEntries).toHaveLength(1);
  });
});
