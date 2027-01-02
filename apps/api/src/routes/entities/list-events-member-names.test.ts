import { describe, expect, it, vi } from "vitest";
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
      });
      await next();
    },
}));
vi.mock("@platform/db", () => ({
  db: {},
  tenantSettings: {},
  withTenantContext: (...args: unknown[]) => mockWithTenantContext(...args),
}));
vi.mock("drizzle-orm", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  eq: () => ({}),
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

const { listEventsHandler } = await import("./list-events.js");

describe("GET /:id/events hides another member's address (#1687)", () => {
  it("masks a stored actor name that is an address when the tenant hides details", async () => {
    mockGetWorkflowEventLog.mockReturnValue([
      { actorId: "user-9876", metadata: { actorName: "jane@example.com" } },
      { actorId: "user-5555", metadata: { actorName: "Ana" } },
    ]);
    // Instance read, access check, event log, then the tenant setting.
    mockWithTenantContext
      .mockImplementationOnce((_t: string, fn: (tx: unknown) => unknown) =>
        fn({}),
      )
      .mockResolvedValueOnce(true)
      .mockImplementationOnce((_t: string, fn: (tx: unknown) => unknown) =>
        fn({}),
      )
      .mockResolvedValueOnce([{ visible: false }]);

    const app = new Hono<{ Variables: { auth: AuthContext } }>();
    app.get("/:id/events", ...listEventsHandler);
    const res = await app.request("/r-1/events");

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { metadata: { actorName: string } }[];
    };
    expect(body.data.map((e) => e.metadata.actorName)).toEqual([
      "Member 9876",
      "Ana",
    ]);
  });

  it("strips metadata.performedByEmail for non-staff viewers (#1833)", async () => {
    callerRoles = ["user"];
    mockGetWorkflowEventLog.mockReturnValue([
      {
        actorId: "service:jira",
        comment: "reported by Jira",
        metadata: {
          type: "source_update",
          performedByMatched: false,
          performedByEmail: "ext@example.com",
        },
      },
    ]);
    mockWithTenantContext
      .mockImplementationOnce((_t: string, fn: (tx: unknown) => unknown) =>
        fn({}),
      )
      .mockResolvedValueOnce(true)
      .mockImplementationOnce((_t: string, fn: (tx: unknown) => unknown) =>
        fn({}),
      );

    const app = new Hono<{ Variables: { auth: AuthContext } }>();
    app.get("/:id/events", ...listEventsHandler);
    const res = await app.request("/r-1/events");

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { metadata: Record<string, unknown> }[];
    };
    expect(body.data[0]?.metadata).toEqual({
      type: "source_update",
      performedByMatched: false,
    });
    expect(body.data[0]?.metadata).not.toHaveProperty("performedByEmail");
  });

  it("retains metadata.performedByEmail for admin and agent viewers (#1833)", async () => {
    for (const role of ["admin", "agent"]) {
      callerRoles = [role];
      mockGetWorkflowEventLog.mockReturnValue([
        {
          actorId: "service:jira",
          comment: "reported by Jira",
          metadata: {
            type: "source_update",
            performedByMatched: false,
            performedByEmail: "ext@example.com",
          },
        },
      ]);
      mockWithTenantContext
        .mockImplementationOnce((_t: string, fn: (tx: unknown) => unknown) =>
          fn({}),
        )
        .mockResolvedValueOnce(true)
        .mockImplementationOnce((_t: string, fn: (tx: unknown) => unknown) =>
          fn({}),
        );

      const app = new Hono<{ Variables: { auth: AuthContext } }>();
      app.get("/:id/events", ...listEventsHandler);
      const res = await app.request("/r-1/events");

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
    callerRoles = ["user"];
  });
});
