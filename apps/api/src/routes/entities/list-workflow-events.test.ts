import { describe, expect, it, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { AuthContext } from "@platform/auth";
import type * as EntityEngine from "@platform/entity-engine";
import type * as WorkflowEngine from "@platform/workflow-engine";

const mockWithTenantContext = vi.fn();
const mockGetWorkflowEventLog = vi.fn();

let callerRoles: string[] = ["user"];

vi.mock("@platform/auth", () => ({
  requireAuth:
    () =>
    async (c: Context<{ Variables: { auth: AuthContext } }>, next: Next) => {
      c.set("auth", {
        tenantId: "t-1",
        userId: "u-1",
        roles: callerRoles,
        email: "",
        displayName: "u-1",
        orgId: "org-1",
      } as AuthContext);
      await next();
    },
}));
vi.mock("@platform/db", () => ({
  db: {},
  tenantSettings: {},
  tenantUsers: {},
  withTenantContext: (...args: unknown[]) => mockWithTenantContext(...args),
}));
vi.mock("drizzle-orm", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  and: () => ({}),
  eq: () => ({}),
  inArray: () => ({}),
}));
vi.mock("@platform/entity-engine", async (importOriginal) => ({
  ...(await importOriginal<typeof EntityEngine>()),
  getEntity: () => ({
    createdBy: "u-1",
    assignedTo: null,
    fields: {},
  }),
}));
vi.mock("@platform/workflow-engine", async (importOriginal) => ({
  ...(await importOriginal<typeof WorkflowEngine>()),
  getWorkflowEventLog: (...args: unknown[]) => mockGetWorkflowEventLog(...args),
}));
vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("../../lib/zitadel-management.js", () => ({
  listOrgUsers: async () => [],
  getUserById: async () => null,
}));
vi.mock("../../lib/resolve-origin-display.js", () => ({
  batchLookupApplicationNames: async () => new Map(),
  batchLookupPerformerNames: async () => new Map(),
  toOriginDisplay: () => null,
}));

const { listWorkflowEventsHandler } = await import("./list-workflow-events.js");

describe("GET /:id/transitions/history performedByEmail visibility (#1833)", () => {
  const sourceUpdateEvent = {
    id: "ev-1",
    actorId: null,
    comment: "reported by Jira",
    metadata: {
      type: "source_update",
      performedByMatched: false,
      performedByEmail: "ext@example.com",
    },
  };

  beforeEach(() => {
    mockWithTenantContext.mockReset();
    mockGetWorkflowEventLog.mockReset();
    mockGetWorkflowEventLog.mockReturnValue([sourceUpdateEvent]);
    mockWithTenantContext
      .mockImplementationOnce((_t: string, fn: (tx: unknown) => unknown) =>
        fn({}),
      )
      .mockResolvedValueOnce(true)
      .mockImplementationOnce((_t: string, fn: (tx: unknown) => unknown) =>
        fn({}),
      );
  });

  it("strips metadata.performedByEmail for non-staff viewers", async () => {
    callerRoles = ["user"];
    const app = new Hono<{ Variables: { auth: AuthContext } }>();
    app.get("/:id/transitions/history", ...listWorkflowEventsHandler);
    const res = await app.request("/r-1/transitions/history");

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { comment: string; metadata: Record<string, unknown> }[];
    };
    expect(body.data[0]?.comment).toBe("reported by Jira");
    expect(body.data[0]?.metadata).toEqual({
      type: "source_update",
      performedByMatched: false,
    });
    expect(body.data[0]?.metadata).not.toHaveProperty("performedByEmail");
  });

  it("retains metadata.performedByEmail for admin and agent viewers", async () => {
    for (const role of ["admin", "agent"]) {
      callerRoles = [role];
      mockWithTenantContext.mockReset();
      mockWithTenantContext
        .mockImplementationOnce((_t: string, fn: (tx: unknown) => unknown) =>
          fn({}),
        )
        .mockResolvedValueOnce(true)
        .mockImplementationOnce((_t: string, fn: (tx: unknown) => unknown) =>
          fn({}),
        );

      const app = new Hono<{ Variables: { auth: AuthContext } }>();
      app.get("/:id/transitions/history", ...listWorkflowEventsHandler);
      const res = await app.request("/r-1/transitions/history");

      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        data: { metadata: Record<string, unknown> }[];
      };
      expect(body.data[0]?.metadata).toMatchObject({
        type: "source_update",
        performedByMatched: false,
        performedByEmail: "ext@example.com",
      });
    }
  });
});
