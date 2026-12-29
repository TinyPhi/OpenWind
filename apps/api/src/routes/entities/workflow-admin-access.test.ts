/**
 * A workflow admin (creator or assignee of the record's workflow, plain "user" role) can open the
 * record with GET /entities/:id, so its children and alerts must open too. The check itself is tested
 * in packages/workflow-engine, and against a real database in
 * tests/isolation/workflow-admin-children-alerts.isolation.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { AuthContext } from "@platform/auth";
import type * as EntityEngine from "@platform/entity-engine";

vi.mock("@platform/auth", () => ({
  requireAuth:
    () =>
    async (c: Context<{ Variables: { auth: AuthContext } }>, next: Next) => {
      c.set("auth", {
        tenantId: "t-aaa",
        userId: "u-workflow-admin",
        roles: ["user"],
      } as unknown as AuthContext); // only what the handlers read
      await next();
    },
  requireRole: () => async (_c: Context, next: Next) => {
    await next();
  },
}));

const record = {
  id: "00000000-0000-4000-8000-000000000001",
  createdBy: "u-other",
  assignedTo: null,
  fields: {},
  workflowId: "00000000-0000-4000-8000-0000000000aa",
};

// Every query of the alert routes resolves to the record row, which is enough to reach the gate and
// the response after it.
vi.mock("@platform/db", () => {
  const tx: Record<string, unknown> = {
    then: (resolve: (rows: unknown[]) => void) => resolve([record]),
  };
  for (const m of [
    "select",
    "from",
    "where",
    "limit",
    "orderBy",
    "insert",
    "values",
    "returning",
  ]) {
    tx[m] = () => tx;
  }
  return {
    entityInstances: {},
    ticketAlerts: {},
    outboxEvents: {},
    withTenantContext: (_t: unknown, fn: (tx: unknown) => unknown) => fn(tx),
  };
});

vi.mock("@platform/entity-engine", async (importOriginal) => ({
  ...(await importOriginal<typeof EntityEngine>()),
  getEntity: () => Promise.resolve(record),
  listChildInstances: () => Promise.resolve({ data: [], nextCursor: null }),
}));

const mockHasEntityAccess = vi.fn();
vi.mock("../../lib/entity-access.js", () => ({
  hasEntityAccess: (...args: unknown[]) => mockHasEntityAccess(...args),
  // A workflow admin has no access of their own to the record.
  hasEntityReadAccess: () => false,
  explicitAccessListUserIds: () => [],
}));

const { listChildrenHandler } = await import("./list-children.js");
const { listAlertsHandler } = await import("./list-alerts.js");
const { createAlertHandler } = await import("./create-alert.js");

const app = new Hono<{ Variables: { auth: AuthContext } }>();
app.get("/:id/children", ...listChildrenHandler);
app.get("/:id/alerts", ...listAlertsHandler);
app.post("/:id/alerts", ...createAlertHandler);

const ROUTES = [
  ["GET children", "children", undefined, 200],
  ["GET alerts", "alerts", undefined, 200],
  [
    "POST alerts",
    "alerts",
    { note: "Call back", fireAt: "2099-01-01T00:00:00.000Z", scope: "me" },
    201,
  ],
] as const;

function call(path: string, body: unknown): Response | Promise<Response> {
  return app.request(
    `/${record.id}/${path}`,
    body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
  );
}

beforeEach(() => vi.clearAllMocks());

describe.each(ROUTES)("%s of a record", (_name, path, body, okStatus) => {
  it("opens for a workflow admin, like the record itself", async () => {
    mockHasEntityAccess.mockResolvedValue(true);
    expect((await call(path, body)).status).toBe(okStatus);
    expect(mockHasEntityAccess).toHaveBeenCalledWith(
      expect.anything(),
      "t-aaa",
      expect.objectContaining({ workflowId: record.workflowId }),
      "u-workflow-admin",
      ["user"],
    );
  });

  it("answers 404 to a person without access to the record", async () => {
    mockHasEntityAccess.mockResolvedValue(false);
    expect((await call(path, body)).status).toBe(404);
  });
});
