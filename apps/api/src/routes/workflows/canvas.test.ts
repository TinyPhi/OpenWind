import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { AuthContext } from "@platform/auth";
import type * as WorkflowEngine from "@platform/workflow-engine";

// non-admin ownership fixture: when set, the DB returns a workflow row
// owned by someone else so the isWorkflowAdmin check can fire.
let mockWorkflowRow: {
  id: string;
  createdBy: string;
  assignedTo: string[];
} | null = null;

// ── Mocks ─────────────────────────────────────────────────────────────────────

const mockGetWorkflow = vi.fn();
const mockInsertStates = vi.fn().mockResolvedValue([]);
const mockInsertTransitions = vi.fn().mockResolvedValue([]);
const mockUpdateStates = vi.fn().mockResolvedValue([]);
const mockUpdateTransitions = vi.fn().mockResolvedValue([]);
const mockDeleteTransitions = vi.fn().mockResolvedValue([]);
const mockDeleteStates = vi.fn().mockResolvedValue([]);
const mockWriteAuditEntry = vi.fn();
const mockUpdateSetValues = vi.fn();
let mockInsertedTransitions: Array<{
  id: string;
  fromState: string;
  toState: string;
  allowedRoles: string[];
}> = [];
let mockInsertedStates: Array<{
  id: string;
  name: string;
  label: string;
  color: string | null;
  isTerminal: boolean;
  slaHours: number | null;
  sortOrder: number;
}> = [];

vi.mock("@platform/audit", () => ({
  writeAuditEntry: (...args: unknown[]) => mockWriteAuditEntry(...args),
}));

const mockNotifyServicePermittedCleared = vi.fn().mockResolvedValue({
  notifiedKeys: 0,
  notificationsSent: 0,
});
vi.mock("../../lib/service-permitted-clear-notice.js", () => ({
  notifyServicePermittedCleared: (...args: unknown[]) =>
    mockNotifyServicePermittedCleared(...args),
}));

let mockAuthCtx: AuthContext = {
  tenantId: "t-aaa",
  userId: "u-bbb",
  roles: ["admin"],
  email: "test@example.com",
};

vi.mock("@platform/auth", () => ({
  requireAuth:
    () =>
    async (c: Context<{ Variables: { auth: AuthContext } }>, next: Next) => {
      c.set("auth", mockAuthCtx);
      await next();
    },
  requireRole: () => async (_c: Context, next: Next) => {
    await next();
  },
}));

const chainable = {
  where: () => chainable,
  set: (v: unknown) => {
    mockUpdateSetValues(v);
    return chainable;
  },
  values: () => chainable,
  returning: () => Promise.resolve([]),
};

vi.mock("@platform/db", () => ({
  withTenantContext: (_tenantId: string, fn: (tx: unknown) => unknown) =>
    fn({
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: () => Promise.resolve([]),
            limit: () =>
              Promise.resolve(mockWorkflowRow ? [mockWorkflowRow] : []),
            // The workflow row lock the save takes before reading (integration contract V6).
            for: () => ({ limit: () => Promise.resolve([]) }),
          }),
        }),
      }),
      insert: (table: unknown) => {
        const isStates = String(table).includes("States");
        if (isStates) mockInsertStates();
        else mockInsertTransitions();
        return {
          values: () =>
            Object.assign(Promise.resolve(), {
              returning: () =>
                Promise.resolve(
                  isStates
                    ? mockInsertedStates
                    : mockInsertedTransitions.map((t) => ({
                        label: null,
                        requiresComment: false,
                        requiresFields: [],
                        ...t,
                      })),
                ),
            }),
        };
      },
      update: (table: unknown) => {
        if (String(table).includes("States")) mockUpdateStates();
        else mockUpdateTransitions();
        return chainable;
      },
      delete: (table: unknown) => {
        if (String(table).includes("States")) mockDeleteStates();
        else mockDeleteTransitions();
        return chainable;
      },
    }),
  workflows: {
    id: "workflows.id",
    createdBy: "workflows.createdBy",
    assignedTo: "workflows.assignedTo",
    tenantId: "workflows.tenantId",
  },
  workflowStates: "workflowStates",
  workflowTransitions: "workflowTransitions",
}));

vi.mock("drizzle-orm", () => ({
  and: (...args: unknown[]) => args,
  eq: (a: unknown, b: unknown) => ({ a, b }),
  inArray: (a: unknown, b: unknown) => ({ a, b }),
}));

const mockIsWorkflowAdmin = vi.fn(() => true);
const mockAssertStatesNotOccupied = vi.fn(() => Promise.resolve());

vi.mock("@platform/workflow-engine", async (importOriginal) => {
  const real = await importOriginal<typeof WorkflowEngine>();
  return {
    ...real,
    getWorkflow: (...args: unknown[]) => mockGetWorkflow(...args),
    isWorkflowAdmin: (...args: unknown[]) => mockIsWorkflowAdmin(...args),
    // The tests that remove a state have no rules to name it; the engine's own tests cover the check.
    assertStateNotNamedByRule: () => Promise.resolve(),
    assertStatesNotOccupied: (...args: unknown[]) =>
      mockAssertStatesNotOccupied(...args),
  };
});

vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const mockListProjectRoles = vi.fn();
const mockReadUserRoles = vi.fn();
vi.mock("../../lib/zitadel-management.js", () => ({
  listProjectRoles: (...args: unknown[]) => mockListProjectRoles(...args),
  readUserRoles: (...args: unknown[]) => mockReadUserRoles(...args),
}));

const { canvasSaveHandler } = await import("./canvas.js");

// ── Fixtures ──────────────────────────────────────────────────────────────────

const WF_ID = "00000000-0000-0000-0000-000000000010";

const BASE_WORKFLOW = {
  id: WF_ID,
  name: "Support",
  entityTypeId: "etype-1",
  initialState: "open",
  isActive: true,
  createdAt: new Date().toISOString(),
  states: [
    {
      id: "s-open",
      name: "open",
      label: "Open",
      color: null,
      isTerminal: false,
      slaHours: null,
      sortOrder: 0,
    },
    {
      id: "s-closed",
      name: "closed",
      label: "Closed",
      color: null,
      isTerminal: true,
      slaHours: null,
      sortOrder: 1,
    },
  ],
  transitions: [
    {
      id: "t-1",
      fromState: "open",
      toState: "closed",
      label: "Close",
      allowedRoles: [],
      requiresComment: false,
      requiresFields: [],
      conditions: null,
      workflowId: WF_ID,
    },
  ],
};

function makeApp() {
  const app = new Hono();
  app.put("/:id/canvas", ...canvasSaveHandler);
  return app;
}

/** The audit entries written so far, optionally only those with this action. */
function auditEntries(action?: string): Array<Record<string, unknown>> {
  const entries = mockWriteAuditEntry.mock.calls.map(
    (c) => c[1] as Record<string, unknown>,
  );
  return action ? entries.filter((e) => e["action"] === action) : entries;
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("PUT /workflows/:id/canvas", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetWorkflow.mockResolvedValue(BASE_WORKFLOW);
    mockIsWorkflowAdmin.mockReturnValue(true);
    mockWorkflowRow = null;
    mockInsertedTransitions = [];
    mockInsertedStates = [];
    mockWriteAuditEntry.mockResolvedValue(undefined);
    mockAuthCtx = {
      tenantId: "t-aaa",
      userId: "u-bbb",
      roles: ["admin"],
      email: "test@example.com",
    };
  });

  it("returns 200 with updated workflow on clean save", async () => {
    const app = makeApp();
    const res = await app.request(`/${WF_ID}/canvas`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        states: BASE_WORKFLOW.states,
        transitions: [
          {
            id: "t-1",
            fromState: "open",
            toState: "closed",
            label: "Close",
            allowedRoles: [],
            requiresComment: false,
            requiresFields: [],
          },
        ],
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: unknown };
    expect(body).toHaveProperty("data");
  });

  it("returns 400 on invalid body", async () => {
    const app = makeApp();
    const res = await app.request(`/${WF_ID}/canvas`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ states: "bad" }),
    });
    expect(res.status).toBe(400);
  });

  it("returns 200 when adding a new state (temp id)", async () => {
    const app = makeApp();
    const res = await app.request(`/${WF_ID}/canvas`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        states: [
          ...BASE_WORKFLOW.states,
          {
            id: "__new_1",
            name: "pending",
            label: "Pending",
            color: null,
            isTerminal: false,
            slaHours: null,
            sortOrder: 2,
          },
        ],
        transitions: [],
      }),
    });
    expect(res.status).toBe(200);
  });

  it("returns 404 when workflow not found", async () => {
    mockGetWorkflow.mockRejectedValueOnce(
      Object.assign(new Error("not found"), {
        name: "WorkflowError",
        code: "WORKFLOW_NOT_FOUND",
      }),
    );
    const app = makeApp();
    const res = await app.request(`/${WF_ID}/canvas`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ states: [], transitions: [] }),
    });
    expect(res.status).toBe(404);
  });

  it("returns 404 (not 403) when non-global-admin is not the workflow admin (#260)", async () => {
    mockAuthCtx = {
      tenantId: "t-aaa",
      userId: "u-not-owner",
      roles: ["agent"],
      email: "agent@example.com",
    };
    mockWorkflowRow = {
      id: WF_ID,
      createdBy: "u-someone-else",
      assignedTo: [],
    };
    mockIsWorkflowAdmin.mockReturnValue(false);

    const app = makeApp();
    const res = await app.request(`/${WF_ID}/canvas`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ states: BASE_WORKFLOW.states, transitions: [] }),
    });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect((body as { error: string }).error).toBe("NOT_FOUND");
  });

  describe("actor rules (#1008)", () => {
    const withRule = {
      ...BASE_WORKFLOW,
      transitions: [
        {
          ...BASE_WORKFLOW.transitions[0],
          conditions: { op: "actor_not_creator" },
        },
      ],
    };
    const dropAll = () =>
      makeApp().request(`/${WF_ID}/canvas`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ states: BASE_WORKFLOW.states, transitions: [] }),
      });

    it("refuses a non-admin whose save would delete a transition that carries an actor rule", async () => {
      mockGetWorkflow.mockResolvedValue(withRule);
      mockAuthCtx = { ...mockAuthCtx, userId: "u-owner", roles: ["agent"] };
      const res = await dropAll();
      expect(res.status).toBe(403);
      expect(mockWriteAuditEntry).not.toHaveBeenCalled();
    });

    it("refuses a non-admin moving a ruled transition to other steps", async () => {
      mockGetWorkflow.mockResolvedValue(withRule);
      mockAuthCtx = { ...mockAuthCtx, userId: "u-owner", roles: ["agent"] };
      const res = await makeApp().request(`/${WF_ID}/canvas`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          states: BASE_WORKFLOW.states,
          transitions: [
            {
              ...BASE_WORKFLOW.transitions[0],
              fromState: "closed",
              toState: "open",
            },
          ],
        }),
      });
      expect(res.status).toBe(403);
    });

    it("lets a person admin delete it", async () => {
      mockGetWorkflow.mockResolvedValue(withRule);
      expect((await dropAll()).status).toBe(200);
    });

    it("refuses a non-admin whose save changes allowedRoles on a ruled transition (#1132)", async () => {
      mockGetWorkflow.mockResolvedValue(withRule);
      mockAuthCtx = { ...mockAuthCtx, userId: "u-owner", roles: ["agent"] };
      const res = await makeApp().request(`/${WF_ID}/canvas`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          states: BASE_WORKFLOW.states,
          transitions: [
            {
              ...BASE_WORKFLOW.transitions[0],
              allowedRoles: ["agent"],
            },
          ],
        }),
      });
      expect(res.status).toBe(403);
    });

    it("refuses a non-admin whose save adds an alternate transition alongside a ruled transition (#1132)", async () => {
      mockGetWorkflow.mockResolvedValue(withRule);
      mockAuthCtx = { ...mockAuthCtx, userId: "u-owner", roles: ["agent"] };
      const res = await makeApp().request(`/${WF_ID}/canvas`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          states: BASE_WORKFLOW.states,
          transitions: [
            BASE_WORKFLOW.transitions[0],
            {
              id: "__new_1",
              fromState: BASE_WORKFLOW.transitions[0].fromState,
              toState: BASE_WORKFLOW.transitions[0].toState,
              label: "Bypass edge",
              allowedRoles: ["agent"],
              requiresComment: false,
              requiresFields: [],
            },
          ],
        }),
      });
      expect(res.status).toBe(403);
    });

    it("lets a person admin change allowedRoles on a ruled transition (#1132)", async () => {
      mockGetWorkflow.mockResolvedValue(withRule);
      mockAuthCtx = { ...mockAuthCtx, userId: "u-admin", roles: ["admin"] };
      const res = await makeApp().request(`/${WF_ID}/canvas`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          states: BASE_WORKFLOW.states,
          transitions: [
            {
              ...BASE_WORKFLOW.transitions[0],
              allowedRoles: ["agent"],
            },
          ],
        }),
      });
      expect(res.status).toBe(200);
    });

    it("lets a person admin add an alternate transition alongside a ruled transition (#1132)", async () => {
      mockGetWorkflow.mockResolvedValue(withRule);
      mockAuthCtx = { ...mockAuthCtx, userId: "u-admin", roles: ["admin"] };
      mockInsertedTransitions = [
        {
          id: "t-new",
          fromState: BASE_WORKFLOW.transitions[0].fromState,
          toState: BASE_WORKFLOW.transitions[0].toState,
          allowedRoles: ["agent"],
        },
      ];
      const res = await makeApp().request(`/${WF_ID}/canvas`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          states: BASE_WORKFLOW.states,
          transitions: [
            BASE_WORKFLOW.transitions[0],
            {
              id: "__new_1",
              fromState: BASE_WORKFLOW.transitions[0].fromState,
              toState: BASE_WORKFLOW.transitions[0].toState,
              label: "Admin alternate edge",
              allowedRoles: ["agent"],
              requiresComment: false,
              requiresFields: [],
            },
          ],
        }),
      });
      expect(res.status).toBe(200);
    });

    it("lets a non-admin save a workflow with pre-existing duplicate edges without 403 (#1132)", async () => {
      const withDuplicateEdge = {
        ...BASE_WORKFLOW,
        transitions: [
          {
            ...BASE_WORKFLOW.transitions[0],
            conditions: { op: "actor_not_creator" },
          },
          {
            id: "t-existing-parallel",
            fromState: BASE_WORKFLOW.transitions[0].fromState,
            toState: BASE_WORKFLOW.transitions[0].toState,
            label: "Pre-existing parallel",
            allowedRoles: ["agent"],
            requiresComment: false,
            requiresFields: [],
            conditions: null,
          },
        ],
      };
      mockGetWorkflow.mockResolvedValue(withDuplicateEdge);
      mockAuthCtx = { ...mockAuthCtx, userId: "u-owner", roles: ["agent"] };
      const res = await makeApp().request(`/${WF_ID}/canvas`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          states: BASE_WORKFLOW.states,
          transitions: withDuplicateEdge.transitions,
        }),
      });
      expect(res.status).toBe(200);
    });

    describe("a workflow that carries an actor rule is admin-only to rewire (#1132)", () => {
      const agent = { userId: "u-owner", roles: ["agent"] };
      const unruled = {
        id: "t-2",
        fromState: "closed",
        toState: "open",
        label: "Reopen",
        allowedRoles: ["admin"],
        requiresComment: false,
        requiresFields: [],
        conditions: null,
        workflowId: WF_ID,
      };
      const newState = (id: string, name: string, sortOrder: number) => ({
        id,
        name,
        label: name,
        color: null,
        isTerminal: false,
        slaHours: null,
        sortOrder,
      });
      const newTransition = (
        id: string,
        fromState: string,
        toState: string,
      ) => ({
        id,
        fromState,
        toState,
        label: `${fromState} to ${toState}`,
        allowedRoles: ["agent"],
        requiresComment: false,
        requiresFields: [],
      });
      const put = (states: unknown[], transitions: unknown[]) =>
        makeApp().request(`/${WF_ID}/canvas`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ states, transitions }),
        });
      const ruledWithSibling = {
        ...withRule,
        transitions: [withRule.transitions[0], unruled],
      };

      it("refuses the two-hop detour in one save: a new step and two new unruled transitions", async () => {
        mockGetWorkflow.mockResolvedValue(withRule);
        mockAuthCtx = { ...mockAuthCtx, ...agent };
        const res = await put(
          [...BASE_WORKFLOW.states, newState("__new_s", "fast_track", 2)],
          [
            withRule.transitions[0],
            newTransition("__new_1", "open", "fast_track"),
            newTransition("__new_2", "fast_track", "closed"),
          ],
        );
        expect(res.status).toBe(403);
        expect(mockWriteAuditEntry).not.toHaveBeenCalled();
      });

      it("refuses a skip edge from the ruled step to a new later step", async () => {
        mockGetWorkflow.mockResolvedValue(withRule);
        mockAuthCtx = { ...mockAuthCtx, ...agent };
        const res = await put(
          [...BASE_WORKFLOW.states, newState("__new_s", "paid", 2)],
          [withRule.transitions[0], newTransition("__new_1", "open", "paid")],
        );
        expect(res.status).toBe(403);
      });

      it("refuses widening allowedRoles on an unruled sibling of a ruled edge", async () => {
        mockGetWorkflow.mockResolvedValue(ruledWithSibling);
        mockAuthCtx = { ...mockAuthCtx, ...agent };
        const res = await put(BASE_WORKFLOW.states, [
          withRule.transitions[0],
          { ...unruled, allowedRoles: ["agent"] },
        ]);
        expect(res.status).toBe(403);
      });

      it("refuses re-pointing an existing unruled transition onto the ruled edge", async () => {
        mockGetWorkflow.mockResolvedValue(ruledWithSibling);
        mockAuthCtx = { ...mockAuthCtx, ...agent };
        const res = await put(BASE_WORKFLOW.states, [
          withRule.transitions[0],
          { ...unruled, fromState: "open", toState: "closed" },
        ]);
        expect(res.status).toBe(403);
      });

      it("refuses an API key holding admin adding or re-roling on a ruled workflow", async () => {
        mockGetWorkflow.mockResolvedValue(ruledWithSibling);
        mockAuthCtx = { ...mockAuthCtx, userId: "apikey:k1", roles: ["admin"] };
        const added = await put(BASE_WORKFLOW.states, [
          ...ruledWithSibling.transitions,
          newTransition("__new_1", "open", "closed"),
        ]);
        const reroled = await put(BASE_WORKFLOW.states, [
          withRule.transitions[0],
          { ...unruled, allowedRoles: ["agent"] },
        ]);
        expect(added.status).toBe(403);
        expect(reroled.status).toBe(403);
      });

      it("ignores an unknown non-new id the way the write path does, so a stale client gets no SoD 403", async () => {
        mockGetWorkflow.mockResolvedValue(withRule);
        mockAuthCtx = { ...mockAuthCtx, ...agent };
        const res = await put(BASE_WORKFLOW.states, [
          withRule.transitions[0],
          { ...newTransition("stale-id", "open", "closed") },
        ]);
        expect(res.status).toBe(200);
      });

      it("lets a non-admin add a transition on a workflow with no actor rule", async () => {
        mockGetWorkflow.mockResolvedValue(BASE_WORKFLOW);
        mockAuthCtx = { ...mockAuthCtx, ...agent };
        mockInsertedTransitions = [
          {
            id: "t-new",
            fromState: "closed",
            toState: "open",
            allowedRoles: ["agent"],
          },
        ];
        const res = await put(BASE_WORKFLOW.states, [
          BASE_WORKFLOW.transitions[0],
          newTransition("__new_1", "closed", "open"),
        ]);
        expect(res.status).toBe(200);
      });

      it("lets a non-admin delete an unruled transition on a ruled workflow", async () => {
        mockGetWorkflow.mockResolvedValue(ruledWithSibling);
        mockAuthCtx = { ...mockAuthCtx, ...agent };
        const res = await put(BASE_WORKFLOW.states, [withRule.transitions[0]]);
        expect(res.status).toBe(200);
      });
    });
  });

  describe("transition role audit (#640)", () => {
    const save = (transitions: unknown[]) =>
      makeApp().request(`/${WF_ID}/canvas`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ states: BASE_WORKFLOW.states, transitions }),
      });

    const existing = (allowedRoles: string[]) => ({
      id: "t-1",
      fromState: "open",
      toState: "closed",
      label: "Close",
      allowedRoles,
      requiresComment: false,
      requiresFields: [],
    });

    it("writes exactly one entry listing both a changed and an added transition", async () => {
      mockInsertedTransitions = [
        {
          id: "t-new",
          fromState: "closed",
          toState: "open",
          allowedRoles: ["agent"],
        },
      ];

      const res = await save([
        existing(["admin"]),
        {
          id: "__new_1",
          fromState: "closed",
          toState: "open",
          label: "Reopen",
          allowedRoles: ["agent"],
          requiresComment: false,
          requiresFields: [],
        },
      ]);

      expect(res.status).toBe(200);
      expect(auditEntries("workflow.transition_roles_updated")).toHaveLength(1);
      const entry = auditEntries(
        "workflow.transition_roles_updated",
      )[0] as unknown as {
        action: string;
        resourceType: string;
        resourceId: string;
        beforeSnapshot: Record<string, string[] | null>;
        afterSnapshot: Record<string, string[]>;
        metadata: {
          transitions: Array<{ transitionId: string; created: boolean }>;
        };
      };
      expect(entry.action).toBe("workflow.transition_roles_updated");
      expect(entry.resourceType).toBe("workflow");
      expect(entry.resourceId).toBe(WF_ID);
      expect(entry.beforeSnapshot).toEqual({ "t-new": null, "t-1": [] });
      expect(entry.afterSnapshot).toEqual({
        "t-new": ["agent"],
        "t-1": ["admin"],
      });
      expect(entry.metadata.transitions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ transitionId: "t-new", created: true }),
          expect.objectContaining({ transitionId: "t-1", created: false }),
        ]),
      );
    });

    it("audits a transition removed by the save, with its prior role gate", async () => {
      const res = await save([]);

      expect(res.status).toBe(200);
      expect(auditEntries("workflow.transition_roles_updated")).toHaveLength(1);
      const entry = auditEntries(
        "workflow.transition_roles_updated",
      )[0] as unknown as {
        action: string;
        afterSnapshot: Record<string, string[] | null>;
        metadata: {
          transitions: Array<{ transitionId: string; deleted: boolean }>;
        };
      };
      expect(entry.action).toBe("workflow.transition_roles_updated");
      expect(entry.afterSnapshot).toEqual({ "t-1": null });
      expect(entry.metadata.transitions).toEqual([
        expect.objectContaining({ transitionId: "t-1", deleted: true }),
      ]);
    });

    it("writes no entry when no transition roles changed", async () => {
      const res = await save([existing([])]);

      expect(res.status).toBe(200);
      expect(mockWriteAuditEntry).not.toHaveBeenCalled();
    });

    it("fails the request when the audit write rejects", async () => {
      mockWriteAuditEntry.mockRejectedValue(new Error("audit down"));

      const res = await save([existing(["admin"])]);

      expect(res.status).toBe(500);
    });
  });

  describe("definition edit audit (#1248)", () => {
    const saveWith = (states: unknown[], transitions: unknown[]) =>
      makeApp().request(`/${WF_ID}/canvas`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ states, transitions }),
      });
    const sameTransition = BASE_WORKFLOW.transitions[0];

    it("writes nothing for a save that changes no definition", async () => {
      const res = await saveWith(BASE_WORKFLOW.states, [sameTransition]);

      expect(res.status).toBe(200);
      expect(auditEntries()).toEqual([]);
    });

    it("audits a state added, with the new definition", async () => {
      mockInsertedStates = [
        {
          id: "s-new",
          name: "waiting",
          label: "Waiting",
          color: null,
          isTerminal: false,
          slaHours: 8,
          sortOrder: 2,
        },
      ];
      const res = await saveWith(
        [
          ...BASE_WORKFLOW.states,
          {
            id: "__new_s",
            name: "waiting",
            label: "Waiting",
            isTerminal: false,
            slaHours: 8,
            sortOrder: 2,
          },
        ],
        [sameTransition],
      );

      expect(res.status).toBe(200);
      expect(auditEntries("workflow.state_added")).toEqual([
        expect.objectContaining({
          tenantId: "t-aaa",
          actorId: "u-bbb",
          resourceType: "workflow",
          resourceId: WF_ID,
          beforeSnapshot: null,
          afterSnapshot: {
            "s-new": {
              name: "waiting",
              label: "Waiting",
              color: null,
              isTerminal: false,
              slaHours: 8,
              sortOrder: 2,
            },
          },
        }),
      ]);
    });

    it("audits a state removed, with the definition it had", async () => {
      const res = await saveWith([BASE_WORKFLOW.states[0]], []);

      expect(res.status).toBe(200);
      expect(auditEntries("workflow.state_removed")).toEqual([
        expect.objectContaining({
          resourceId: WF_ID,
          afterSnapshot: null,
          beforeSnapshot: {
            "s-closed": expect.objectContaining({
              name: "closed",
              label: "Closed",
              isTerminal: true,
            }),
          },
        }),
      ]);
      // the transition that ended in it goes with it
      expect(auditEntries("workflow.transition_removed")).toHaveLength(1);
    });

    it("audits a label change and an SLA change as separate entries, with old and new values", async () => {
      const res = await saveWith(
        [
          { ...BASE_WORKFLOW.states[0], label: "Opened", slaHours: 4 },
          BASE_WORKFLOW.states[1],
        ],
        [sameTransition],
      );

      expect(res.status).toBe(200);
      expect(auditEntries("workflow.state_updated")).toEqual([
        expect.objectContaining({
          beforeSnapshot: { "s-open": { label: "Open" } },
          afterSnapshot: { "s-open": { label: "Opened" } },
          metadata: {
            states: [{ stateId: "s-open", name: "open", renamed: false }],
          },
        }),
      ]);
      expect(auditEntries("workflow.sla_hours_updated")).toEqual([
        expect.objectContaining({
          beforeSnapshot: { "s-open": { slaHours: null } },
          afterSnapshot: { "s-open": { slaHours: 4 } },
        }),
      ]);
    });

    it("audits only the SLA when only the SLA changed", async () => {
      await saveWith(
        [{ ...BASE_WORKFLOW.states[0], slaHours: 2 }, BASE_WORKFLOW.states[1]],
        [sameTransition],
      );

      expect(auditEntries("workflow.state_updated")).toEqual([]);
      expect(auditEntries("workflow.sla_hours_updated")).toHaveLength(1);
    });

    it("audits a transition added, with its definition", async () => {
      mockInsertedTransitions = [
        {
          id: "t-new",
          fromState: "closed",
          toState: "open",
          allowedRoles: [],
        },
      ];
      await saveWith(BASE_WORKFLOW.states, [
        sameTransition,
        {
          id: "__new_1",
          fromState: "closed",
          toState: "open",
          label: "Reopen",
          allowedRoles: [],
          requiresComment: false,
          requiresFields: [],
        },
      ]);

      expect(auditEntries("workflow.transition_added")).toEqual([
        expect.objectContaining({
          beforeSnapshot: null,
          afterSnapshot: {
            "t-new": {
              fromState: "closed",
              toState: "open",
              label: null,
              requiresComment: false,
              requiresFields: [],
            },
          },
        }),
      ]);
    });

    it("fails the request when a definition audit write fails, so the save rolls back", async () => {
      mockWriteAuditEntry.mockRejectedValue(new Error("audit down"));

      const res = await saveWith(
        [{ ...BASE_WORKFLOW.states[0], slaHours: 2 }, BASE_WORKFLOW.states[1]],
        [sameTransition],
      );

      expect(res.status).toBe(500);
    });
  });
});

// ADR-030 Decision 3: a transition may only name a role the identity provider's project defines.
describe("PUT /workflows/:id/canvas role check", () => {
  const sameTransition = {
    id: "t-1",
    fromState: "open",
    toState: "closed",
    label: "Close",
    allowedRoles: [] as string[],
    requiresComment: false,
    requiresFields: [] as string[],
  };
  const addTransition = (roles: string[]) => ({
    ...sameTransition,
    id: "__new_1",
    fromState: "closed",
    toState: "open",
    label: "Reopen",
    allowedRoles: roles,
  });
  const save = (transitions: unknown[]) =>
    makeApp().request(`/${WF_ID}/canvas`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ states: BASE_WORKFLOW.states, transitions }),
    });
  const roleCheckOf = async (
    res: Response,
  ): Promise<{
    verified: boolean;
    warnings: Array<{ code: string; role: string }>;
  }> =>
    (
      (await res.json()) as {
        meta: {
          roleCheck: ReturnType<typeof roleCheckOf> extends Promise<infer R>
            ? R
            : never;
        };
      }
    ).meta.roleCheck;

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetWorkflow.mockResolvedValue(BASE_WORKFLOW);
    mockIsWorkflowAdmin.mockReturnValue(true);
    mockWorkflowRow = null;
    mockInsertedStates = [];
    mockInsertedTransitions = [
      {
        id: "t-new",
        fromState: "closed",
        toState: "open",
        allowedRoles: ["legal"],
      },
    ];
    mockWriteAuditEntry.mockResolvedValue(undefined);
    mockAuthCtx = {
      tenantId: "t-aaa",
      userId: "u-bbb",
      roles: ["admin"],
      email: "test@example.com",
      orgId: "org-1",
    };
    mockListProjectRoles.mockResolvedValue(["admin", "agent", "user", "legal"]);
    mockReadUserRoles.mockResolvedValue({
      rolesByUserId: new Map([
        ["u-1", ["admin"]],
        ["u-2", ["legal"]],
      ]),
      complete: true,
    });
  });

  it("refuses a save that adds a role the project does not define, and writes nothing", async () => {
    const res = await save([sameTransition, addTransition(["legla"])]);

    expect(res.status).toBe(422);
    const body = (await res.json()) as {
      error: string;
      message: string;
      meta: { roles: string[] };
    };
    expect(body.error).toBe("UNKNOWN_PROJECT_ROLE");
    expect(body.meta.roles).toEqual(["legla"]);
    expect(body.message).toContain("legla");
    expect(mockInsertTransitions).not.toHaveBeenCalled();
    expect(mockDeleteTransitions).not.toHaveBeenCalled();
    expect(mockWriteAuditEntry).not.toHaveBeenCalled();
  });

  it("refuses a role added to an existing transition when the project does not define it", async () => {
    const res = await save([{ ...sameTransition, allowedRoles: ["ghost"] }]);

    expect(res.status).toBe(422);
    expect(mockUpdateTransitions).not.toHaveBeenCalled();
  });

  it("accepts a role the project defines and someone holds, with no warning", async () => {
    const res = await save([sameTransition, addTransition(["legal"])]);

    expect(res.status).toBe(200);
    expect(await roleCheckOf(res)).toEqual({ verified: true, warnings: [] });
  });

  it("accepts a defined role that nobody in the organisation holds yet, with a warning", async () => {
    mockListProjectRoles.mockResolvedValue([
      "admin",
      "agent",
      "user",
      "legal",
      "auditor",
    ]);

    const res = await save([sameTransition, addTransition(["auditor"])]);

    expect(res.status).toBe(200);
    expect(await roleCheckOf(res)).toEqual({
      verified: true,
      warnings: [{ code: "ROLE_HELD_BY_NOBODY", role: "auditor" }],
    });
  });

  it("saves and reports the roles as unverified when the project's roles cannot be read", async () => {
    mockListProjectRoles.mockResolvedValue([]);

    const res = await save([sameTransition, addTransition(["anything"])]);

    expect(res.status).toBe(200);
    expect(await roleCheckOf(res)).toEqual({ verified: false, warnings: [] });
  });

  it("saves when the identity provider throws while the roles are read", async () => {
    mockListProjectRoles.mockRejectedValue(new Error("idp down"));

    const res = await save([sameTransition, addTransition(["legal"])]);

    expect(res.status).toBe(200);
    expect((await roleCheckOf(res)).verified).toBe(false);
  });

  it("does not check a role the transition already carried, so an unrelated edit still saves", async () => {
    mockGetWorkflow.mockResolvedValue({
      ...BASE_WORKFLOW,
      transitions: [
        { ...BASE_WORKFLOW.transitions[0], allowedRoles: ["ghost"] },
      ],
    });

    const res = await save([
      { ...sameTransition, allowedRoles: ["ghost"], label: "Close it" },
    ]);

    expect(res.status).toBe(200);
  });

  it("ignores a transition the save does not write, so an unknown id cannot fail the save", async () => {
    const res = await save([
      sameTransition,
      { ...addTransition(["ghost"]), id: "t-not-in-this-workflow" },
    ]);

    expect(res.status).toBe(200);
  });

  it("does not read the identity provider when no transition names a role", async () => {
    const res = await save([sameTransition]);

    expect(res.status).toBe(200);
    expect(mockListProjectRoles).not.toHaveBeenCalled();
  });
});

// ── servicePermitted (integration contract T20, D9 / V6) ───────────────────────

describe("PUT /workflows/:id/canvas — servicePermitted (T20)", () => {
  const MID_WORKFLOW = {
    ...BASE_WORKFLOW,
    states: [
      ...BASE_WORKFLOW.states,
      {
        id: "s-mid",
        name: "waiting",
        label: "Waiting",
        color: null,
        isTerminal: false,
        slaHours: null,
        sortOrder: 2,
      },
    ],
    transitions: [
      { ...BASE_WORKFLOW.transitions[0], servicePermitted: false },
      {
        id: "t-2",
        fromState: "open",
        toState: "waiting",
        label: "Wait",
        allowedRoles: [],
        requiresComment: false,
        requiresFields: [],
        conditions: null,
        workflowId: WF_ID,
        servicePermitted: false,
      },
    ],
  };
  const payloadTransitions = [
    {
      id: "t-1",
      fromState: "open",
      toState: "closed",
      label: "Close",
      allowedRoles: [],
      requiresComment: false,
      requiresFields: [],
    },
    {
      id: "t-2",
      fromState: "open",
      toState: "waiting",
      label: "Wait",
      allowedRoles: [],
      requiresComment: false,
      requiresFields: [],
    },
  ];

  function save(body: unknown): Promise<Response> {
    return makeApp().request(`/${WF_ID}/canvas`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockIsWorkflowAdmin.mockReturnValue(true);
    mockWorkflowRow = null;
    mockInsertedTransitions = [];
    mockInsertedStates = [];
    mockWriteAuditEntry.mockResolvedValue(undefined);
    mockAuthCtx = {
      tenantId: "t-aaa",
      userId: "u-bbb",
      roles: ["admin"],
      email: "test@example.com",
    };
  });

  it("returns 422 naming the transition when a save marks a transition into a final step as service-permitted, and writes nothing", async () => {
    mockGetWorkflow.mockResolvedValue(MID_WORKFLOW);
    const res = await save({
      states: MID_WORKFLOW.states,
      transitions: [
        { ...payloadTransitions[0], servicePermitted: true },
        payloadTransitions[1],
      ],
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as {
      error: string;
      meta: { transitions: Array<{ id: string }> };
    };
    expect(body.error).toBe("SERVICE_PERMITTED_TERMINAL");
    expect(body.meta.transitions.map((t) => t.id)).toEqual(["t-1"]);
    expect(mockUpdateTransitions).not.toHaveBeenCalled();
    expect(mockUpdateStates).not.toHaveBeenCalled();
    expect(mockDeleteTransitions).not.toHaveBeenCalled();
    expect(mockWriteAuditEntry).not.toHaveBeenCalled();
  });

  it("returns 422 when a save makes a step final while a service-permitted transition still leads into it", async () => {
    mockGetWorkflow.mockResolvedValue({
      ...MID_WORKFLOW,
      transitions: [
        MID_WORKFLOW.transitions[0],
        { ...MID_WORKFLOW.transitions[1], servicePermitted: true },
      ],
    });
    const res = await save({
      states: MID_WORKFLOW.states.map((st) =>
        st.id === "s-mid" ? { ...st, isTerminal: true } : st,
      ),
      // the flag is left out, so the stored true is what the check sees
      transitions: payloadTransitions,
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as {
      meta: { transitions: Array<{ id: string }> };
    };
    expect(body.meta.transitions.map((t) => t.id)).toEqual(["t-2"]);
    expect(mockUpdateStates).not.toHaveBeenCalled();
  });

  it("keeps a stored flag when the save leaves servicePermitted out", async () => {
    mockGetWorkflow.mockResolvedValue({
      ...MID_WORKFLOW,
      transitions: [
        MID_WORKFLOW.transitions[0],
        { ...MID_WORKFLOW.transitions[1], servicePermitted: true },
      ],
    });
    const res = await save({
      states: MID_WORKFLOW.states,
      transitions: payloadTransitions,
    });
    expect(res.status).toBe(200);
    const transitionSets = mockUpdateSetValues.mock.calls
      .map((c) => c[0] as Record<string, unknown>)
      .filter((v) => "servicePermitted" in v);
    expect(transitionSets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ toState: "waiting", servicePermitted: true }),
        expect.objectContaining({ toState: "closed", servicePermitted: false }),
      ]),
    );
    expect(
      auditEntries("workflow.transition_service_permitted_updated"),
    ).toHaveLength(0);
  });

  it("audits a flag set on an existing transition with its old and new value", async () => {
    mockGetWorkflow.mockResolvedValue(MID_WORKFLOW);
    const res = await save({
      states: MID_WORKFLOW.states,
      transitions: [
        payloadTransitions[0],
        { ...payloadTransitions[1], servicePermitted: true },
      ],
    });
    expect(res.status).toBe(200);
    const entries = auditEntries(
      "workflow.transition_service_permitted_updated",
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      resourceType: "workflow",
      resourceId: WF_ID,
      beforeSnapshot: { "t-2": { servicePermitted: false } },
      afterSnapshot: { "t-2": { servicePermitted: true } },
    });
  });
});

describe("PUT /workflows/:id/canvas — occupied step deletion guard (#1661)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetWorkflow.mockResolvedValue(BASE_WORKFLOW);
    mockIsWorkflowAdmin.mockReturnValue(true);
    mockWorkflowRow = null;
    mockInsertedStates = [];
    mockInsertedTransitions = [];
    mockWriteAuditEntry.mockResolvedValue(undefined);
    mockAssertStatesNotOccupied.mockResolvedValue(undefined);
    mockAuthCtx = {
      tenantId: "t-aaa",
      userId: "u-bbb",
      roles: ["admin"],
      email: "test@example.com",
    };
  });

  function save(states: unknown[], transitions: unknown[] = []) {
    return makeApp().request(`/${WF_ID}/canvas`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ states, transitions }),
    });
  }

  it("refuses permanently removing an occupied step with 409 and performs no mutation", async () => {
    const { WorkflowError } = await import("@platform/workflow-engine");
    mockAssertStatesNotOccupied.mockRejectedValueOnce(
      new WorkflowError("WORKFLOW_STATE_IN_USE"),
    );

    const res = await save([BASE_WORKFLOW.states[0]]);

    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("WORKFLOW_STATE_IN_USE");
    expect(mockAssertStatesNotOccupied).toHaveBeenCalledWith(
      expect.anything(),
      "t-aaa",
      WF_ID,
      ["closed"],
    );
    expect(mockDeleteTransitions).not.toHaveBeenCalled();
    expect(mockDeleteStates).not.toHaveBeenCalled();
    expect(mockInsertStates).not.toHaveBeenCalled();
    expect(mockUpdateStates).not.toHaveBeenCalled();
    expect(mockWriteAuditEntry).not.toHaveBeenCalled();
  });

  it("excludes a step name from the occupancy check when deleted and re-added in the same save", async () => {
    const res = await save([
      BASE_WORKFLOW.states[0],
      {
        id: "__new_closed",
        name: "closed",
        label: "Closed",
        color: null,
        isTerminal: true,
        slaHours: null,
        sortOrder: 1,
      },
    ]);

    expect(res.status).toBe(200);
    expect(mockAssertStatesNotOccupied).toHaveBeenCalledWith(
      expect.anything(),
      "t-aaa",
      WF_ID,
      [],
    );
  });

  it("excludes a step name from the occupancy check when a duplicate row with the same name is kept", async () => {
    mockGetWorkflow.mockResolvedValue({
      ...BASE_WORKFLOW,
      states: [
        ...BASE_WORKFLOW.states,
        {
          id: "s-closed-dup",
          name: "closed",
          label: "Closed Duplicate",
          color: null,
          isTerminal: true,
          slaHours: null,
          sortOrder: 2,
        },
      ],
    });

    const res = await save([BASE_WORKFLOW.states[0], BASE_WORKFLOW.states[1]]);

    expect(res.status).toBe(200);
    expect(mockAssertStatesNotOccupied).toHaveBeenCalledWith(
      expect.anything(),
      "t-aaa",
      WF_ID,
      [],
    );
  });
});

describe("PUT /workflows/:id/canvas — deciding transitions (#1592 / #1607)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsWorkflowAdmin.mockReturnValue(true);
    mockWorkflowRow = null;
    mockInsertedTransitions = [];
    mockInsertedStates = [];
    mockWriteAuditEntry.mockResolvedValue(undefined);
    mockAuthCtx = {
      tenantId: "t-aaa",
      userId: "u-bbb",
      roles: ["admin"],
      email: "test@example.com",
    };
  });

  it("refuses flagging a non-terminal transition that already carries a deciding outcome (422 SERVICE_PERMITTED_DECIDING)", async () => {
    mockGetWorkflow.mockResolvedValue({
      ...BASE_WORKFLOW,
      states: [
        ...BASE_WORKFLOW.states,
        {
          id: "s-review",
          name: "review",
          label: "Review",
          color: null,
          isTerminal: false,
          slaHours: null,
          sortOrder: 2,
        },
      ],
      transitions: [
        {
          id: "t-deciding",
          fromState: "open",
          toState: "review",
          label: "Approve stage",
          allowedRoles: [],
          requiresComment: false,
          requiresFields: [],
          conditions: null,
          workflowId: WF_ID,
          servicePermitted: false,
          outcome: "approved",
          deciding: true,
        },
      ],
    });

    const res = await makeApp().request(`/${WF_ID}/canvas`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        states: [
          ...BASE_WORKFLOW.states,
          {
            id: "s-review",
            name: "review",
            label: "Review",
            color: null,
            isTerminal: false,
            slaHours: null,
            sortOrder: 2,
          },
        ],
        transitions: [
          {
            id: "t-deciding",
            fromState: "open",
            toState: "review",
            label: "Approve stage",
            allowedRoles: [],
            requiresComment: false,
            requiresFields: [],
            servicePermitted: true,
          },
        ],
      }),
    });

    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("SERVICE_PERMITTED_DECIDING");
    expect(mockUpdateTransitions).not.toHaveBeenCalled();
    expect(mockInsertTransitions).not.toHaveBeenCalled();
  });

  it("returns 422 when canvas save sets an unknown outcome value", async () => {
    mockGetWorkflow.mockResolvedValue(BASE_WORKFLOW);

    const res = await makeApp().request(`/${WF_ID}/canvas`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        states: BASE_WORKFLOW.states,
        transitions: [
          {
            id: "__new_t1",
            fromState: "open",
            toState: "closed",
            label: "Bogus",
            allowedRoles: [],
            requiresComment: false,
            requiresFields: [],
            outcome: "not_a_valid_outcome",
          },
        ],
      }),
    });

    expect(res.status).toBe(400);
    expect(mockInsertTransitions).not.toHaveBeenCalled();
  });

  it("refuses a combined canvas save with deciding outcome and servicePermitted: true (R6)", async () => {
    mockGetWorkflow.mockResolvedValue({
      ...BASE_WORKFLOW,
      states: [
        ...BASE_WORKFLOW.states,
        {
          id: "s-review",
          name: "review",
          label: "Review",
          color: null,
          isTerminal: false,
          slaHours: null,
          sortOrder: 2,
        },
      ],
    });

    const res = await makeApp().request(`/${WF_ID}/canvas`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        states: [
          ...BASE_WORKFLOW.states,
          {
            id: "s-review",
            name: "review",
            label: "Review",
            color: null,
            isTerminal: false,
            slaHours: null,
            sortOrder: 2,
          },
        ],
        transitions: [
          {
            id: "__new_t1",
            fromState: "open",
            toState: "review",
            label: "Approve stage",
            allowedRoles: [],
            requiresComment: false,
            requiresFields: [],
            servicePermitted: true,
            outcome: "approved",
          },
        ],
      }),
    });

    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("SERVICE_PERMITTED_DECIDING");
    expect(mockInsertTransitions).not.toHaveBeenCalled();
    expect(mockNotifyServicePermittedCleared).not.toHaveBeenCalled();
  });

  it("auto-clears servicePermitted and dispatches notice when canvas save sets a deciding outcome (R6)", async () => {
    mockGetWorkflow.mockResolvedValue({
      ...BASE_WORKFLOW,
      states: [
        ...BASE_WORKFLOW.states,
        {
          id: "s-review",
          name: "review",
          label: "Review",
          color: null,
          isTerminal: false,
          slaHours: null,
          sortOrder: 2,
        },
      ],
      transitions: [
        {
          id: "t-flagged",
          fromState: "open",
          toState: "review",
          label: "Send to review",
          allowedRoles: [],
          requiresComment: false,
          requiresFields: [],
          conditions: null,
          workflowId: WF_ID,
          servicePermitted: true,
          outcome: null,
          deciding: false,
        },
      ],
    });

    const res = await makeApp().request(`/${WF_ID}/canvas`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        states: [
          ...BASE_WORKFLOW.states,
          {
            id: "s-review",
            name: "review",
            label: "Review",
            color: null,
            isTerminal: false,
            slaHours: null,
            sortOrder: 2,
          },
        ],
        transitions: [
          {
            id: "t-flagged",
            fromState: "open",
            toState: "review",
            label: "Approve stage",
            allowedRoles: [],
            requiresComment: false,
            requiresFields: [],
            outcome: "approved",
          },
        ],
      }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      meta: { servicePermittedCleared?: boolean };
    };
    expect(body.meta.servicePermittedCleared).toBe(true);
    expect(mockUpdateSetValues).toHaveBeenCalledWith(
      expect.objectContaining({
        servicePermitted: false,
        outcome: "approved",
        servicePermittedClearedBy: "u-bbb",
      }),
    );
    expect(mockNotifyServicePermittedCleared).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "t-aaa",
        workflowId: WF_ID,
        clearedTransitions: [
          expect.objectContaining({
            id: "t-flagged",
            outcome: "approved",
          }),
        ],
      }),
    );
  });

  it("returns 422 SERVICE_PERMITTED_TERMINAL instead of auto-clearing when target becomes terminal with outcome: null", async () => {
    mockGetWorkflow.mockResolvedValue({
      ...BASE_WORKFLOW,
      states: [
        ...BASE_WORKFLOW.states,
        {
          id: "s-review",
          name: "review",
          label: "Review",
          color: null,
          isTerminal: false,
          slaHours: null,
          sortOrder: 2,
        },
      ],
      transitions: [
        {
          id: "t-flagged",
          fromState: "open",
          toState: "review",
          label: "Send to review",
          allowedRoles: [],
          requiresComment: false,
          requiresFields: [],
          conditions: null,
          workflowId: WF_ID,
          servicePermitted: true,
          outcome: null,
          deciding: false,
        },
      ],
    });

    const res = await makeApp().request(`/${WF_ID}/canvas`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        states: [
          ...BASE_WORKFLOW.states,
          {
            id: "s-review",
            name: "review",
            label: "Review",
            color: null,
            isTerminal: true,
            slaHours: null,
            sortOrder: 2,
          },
        ],
        transitions: [
          {
            id: "t-flagged",
            fromState: "open",
            toState: "review",
            label: "Send to review",
            allowedRoles: [],
            requiresComment: false,
            requiresFields: [],
            outcome: null,
          },
        ],
      }),
    });

    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("SERVICE_PERMITTED_TERMINAL");
    expect(mockUpdateTransitions).not.toHaveBeenCalled();
    expect(mockNotifyServicePermittedCleared).not.toHaveBeenCalled();
  });
});
