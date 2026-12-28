import { describe, it, expect, vi, beforeEach } from "vitest";
import { eq } from "drizzle-orm";

// ── DB mock helpers ───────────────────────────────────────────────────────────
// Same mocking style as engine.test.ts: @platform/db and drizzle-orm are
// module-mocked (not a real connection), matching this package's existing
// convention rather than introducing a new real-DB harness for one suite.

let selectCallCount = 0;
let selectQueue: (() => unknown[])[] = [];

function makeSelectBuilder(results: () => unknown[]) {
  const q: Record<string, unknown> = {};
  q["from"] = () => q;
  q["where"] = () => q;
  q["orderBy"] = () => q;
  q["groupBy"] = () => q;
  q["limit"] = () => q;
  q["for"] = () => q;
  q["offset"] = () => Promise.resolve(results());
  q["then"] = (resolve: (v: unknown[]) => void) =>
    Promise.resolve(results()).then(resolve);
  return q;
}

type UpdateCall = {
  table: unknown;
  setVals: Record<string, unknown>;
  whereArgs: unknown;
};
let updateCalls: UpdateCall[] = [];

const mockUpdate = vi.fn((table: unknown) => ({
  set: vi.fn((setVals: Record<string, unknown>) => ({
    where: vi.fn((whereArgs: unknown) => {
      updateCalls.push({ table, setVals, whereArgs });
      let returnRow: unknown;
      if (table === "workflow_states_mock") returnRow = updatedStateRow;
      else if (table === "workflows_mock")
        returnRow = { ...workflowRow, ...setVals };
      return {
        returning: vi
          .fn()
          .mockResolvedValue(returnRow === undefined ? [] : [returnRow]),
      };
    }),
  })),
}));

type InsertCall = { table: unknown; values: Record<string, unknown> };
let insertCalls: InsertCall[] = [];
let insertReturnRow: unknown = undefined;

const mockInsert = vi.fn((table: unknown) => ({
  values: vi.fn((values: Record<string, unknown>) => {
    insertCalls.push({ table, values });
    return {
      returning: vi
        .fn()
        .mockResolvedValue(
          insertReturnRow === undefined ? [] : [insertReturnRow],
        ),
      onConflictDoNothing: vi.fn(() => ({
        returning: vi
          .fn()
          .mockResolvedValue(
            insertReturnRow === undefined ? [] : [insertReturnRow],
          ),
      })),
    };
  }),
}));

const dbMock = {
  select: vi.fn(() => {
    const result = selectQueue[selectCallCount] ?? (() => []);
    selectCallCount++;
    return makeSelectBuilder(result);
  }),
  update: mockUpdate,
  insert: mockInsert,
};

vi.mock("@platform/db", () => ({
  workflows: "workflows_mock",
  workflowStates: "workflow_states_mock",
  workflowTransitions: "workflow_transitions_mock",
  entityInstances: "entity_instances_mock",
  // The real check reads the postgres-js error in .cause; kept equivalent here.
  isOpenSourceRefViolation: (err: unknown) =>
    err instanceof Error &&
    (err.cause as { constraint_name?: unknown } | undefined)
      ?.constraint_name === "entity_instances_open_source_ref_uidx",
}));

vi.mock("drizzle-orm", () => ({
  eq: vi.fn((col, val) => ({ col, val, op: "eq" })),
  and: vi.fn((...args) => ({ args, op: "and" })),
  or: vi.fn((...args) => ({ args, op: "or" })),
  isNull: vi.fn((col) => ({ col, op: "isNull" })),
  inArray: vi.fn((col, vals) => ({ col, vals, op: "inArray" })),
  asc: vi.fn((col) => ({ col, op: "asc" })),
  count: vi.fn(() => ({ op: "count" })),
  sql: vi.fn((..._args: unknown[]) => ({ op: "sql" })),
}));

vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("./authorization.js", () => ({
  isWorkflowAdmin: vi.fn(() => true),
  isWorkflowAdminListEditor: vi.fn(() => true),
}));

const {
  updateWorkflowState,
  listWorkflows,
  listWorkflowsSummary,
  getWorkflowByEntityTypeId,
  addWorkflowState,
  updateWorkflow,
  assertStatesNotOccupied,
} = await import("./workflow-crud.js");

// ── Fixtures ──────────────────────────────────────────────────────────────────

const TENANT_ID = "tenant-111";
const WORKFLOW_ID = "workflow-333";
const STATE_ID = "state-555";
const CALLER = { userId: "user-999", isGlobalAdmin: true };

const currentStateRow = {
  id: STATE_ID,
  workflowId: WORKFLOW_ID,
  name: "open",
  label: "Open",
  color: "#888",
  isTerminal: false,
  slaHours: null,
  sortOrder: 0,
};

const updatedStateRow = {
  ...currentStateRow,
  name: "in_progress",
  label: "In Progress",
};

// assertWorkflowOwned's select (returns the workflow row) is the first select
// call inside every workflow-crud function.
const ownedWorkflowRow = {
  id: WORKFLOW_ID,
  createdBy: CALLER.userId,
  assignedTo: [CALLER.userId],
};

beforeEach(() => {
  vi.clearAllMocks();
  selectCallCount = 0;
  selectQueue = [];
  updateCalls = [];
  insertCalls = [];
  insertReturnRow = undefined;
});

const workflowRow = {
  id: WORKFLOW_ID,
  tenantId: TENANT_ID,
  entityTypeId: "etype-1",
  name: "Support",
  initialState: "open",
  isActive: true,
  createdBy: CALLER.userId,
  assignedTo: [CALLER.userId],
  maxChildDepth: 1,
  maxChildrenPerParent: null,
  createdAt: new Date("2026-01-01"),
};

describe("listWorkflowsSummary — limit parameter (#261)", () => {
  it("returns mapped workflow rows from the DB", async () => {
    selectQueue = [() => [workflowRow]];

    const results = await listWorkflowsSummary(
      dbMock as never,
      TENANT_ID,
      CALLER,
    );

    expect(results).toHaveLength(1);
    expect(results[0]?.id).toBe(WORKFLOW_ID);
    expect(results[0]?.name).toBe("Support");
  });

  it("returns empty array when no workflows match", async () => {
    selectQueue = [() => []];

    const results = await listWorkflowsSummary(
      dbMock as never,
      TENANT_ID,
      CALLER,
      undefined,
      false,
      10,
    );

    expect(results).toHaveLength(0);
  });
});

describe("updateWorkflow — allowAutoGrantOnMention (ADR-012 Phase C, spec R5)", () => {
  it("writes allowAutoGrantOnMention when provided", async () => {
    selectQueue = [() => [workflowRow]]; // load + ownership check

    await updateWorkflow(dbMock as never, TENANT_ID, WORKFLOW_ID, CALLER, {
      allowAutoGrantOnMention: true,
    });

    const call = updateCalls.find((c) => c.table === "workflows_mock");
    expect(call?.setVals.allowAutoGrantOnMention).toBe(true);
  });

  it("leaves allowAutoGrantOnMention untouched when not provided", async () => {
    selectQueue = [() => [workflowRow]];

    await updateWorkflow(dbMock as never, TENANT_ID, WORKFLOW_ID, CALLER, {
      isActive: false,
    });

    const call = updateCalls.find((c) => c.table === "workflows_mock");
    expect(call?.setVals.allowAutoGrantOnMention).toBeUndefined();
  });
});

describe("updateWorkflowState — rename cascade", () => {
  it("cascades a rename into transitions, initialState, and entity_instances.currentState", async () => {
    selectQueue = [
      () => [ownedWorkflowRow], // assertWorkflowOwned
      () => [currentStateRow], // load current state
      () => [], // duplicate-name check — no conflict
    ];

    const result = await updateWorkflowState(
      dbMock as never,
      TENANT_ID,
      WORKFLOW_ID,
      STATE_ID,
      CALLER,
      { name: "in_progress", label: "In Progress" },
    );

    expect(result.name).toBe("in_progress");

    // One cascade update per: workflow_transitions.fromState,
    // workflow_transitions.toState, workflows.initialState,
    // entity_instances.currentState — plus the workflow_states row update
    // itself = 5 update() calls total.
    expect(updateCalls).toHaveLength(5);

    const entityInstanceUpdate = updateCalls.find(
      (c) => c.table === "entity_instances_mock",
    );
    expect(entityInstanceUpdate).toBeDefined();
    expect(entityInstanceUpdate?.setVals).toEqual({
      currentState: "in_progress",
    });

    const transitionUpdates = updateCalls.filter(
      (c) => c.table === "workflow_transitions_mock",
    );
    expect(transitionUpdates).toHaveLength(2);
    expect(transitionUpdates[0]?.setVals).toEqual({ fromState: "in_progress" });
    expect(transitionUpdates[1]?.setVals).toEqual({ toState: "in_progress" });

    const workflowUpdate = updateCalls.find(
      (c) => c.table === "workflows_mock",
    );
    expect(workflowUpdate?.setVals).toEqual({ initialState: "in_progress" });
  });

  it("does not touch transitions/initialState/entity_instances when label changes without a rename", async () => {
    selectQueue = [
      () => [ownedWorkflowRow], // assertWorkflowOwned
      () => [currentStateRow], // load current state
    ];

    await updateWorkflowState(
      dbMock as never,
      TENANT_ID,
      WORKFLOW_ID,
      STATE_ID,
      CALLER,
      { label: "Renamed Label Only" },
    );

    // Only the workflow_states row itself is updated — no cascade.
    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0]?.table).toBe("workflow_states_mock");
  });

  it("throws WORKFLOW_STATE_NAME_TAKEN when another step already uses the requested name", async () => {
    selectQueue = [
      () => [ownedWorkflowRow], // assertWorkflowOwned
      () => [currentStateRow], // load current state
      () => [], // #1694: workflow row lock
      () => [], // #1694: step lock
      () => [{ id: "some-other-state" }], // duplicate-name check — conflict
    ];

    await expect(
      updateWorkflowState(
        dbMock as never,
        TENANT_ID,
        WORKFLOW_ID,
        STATE_ID,
        CALLER,
        { name: "resolved" },
      ),
    ).rejects.toMatchObject({ code: "WORKFLOW_STATE_NAME_TAKEN" });

    // No writes should happen once the duplicate check fails.
    expect(updateCalls).toHaveLength(0);
  });

  it("refuses renaming a final step onto a name a service-permitted transition already leads into", async () => {
    selectQueue = [
      () => [ownedWorkflowRow], // assertWorkflowOwned
      () => [{ ...currentStateRow, name: "done", isTerminal: true }], // load current state
      () => [], // #1694: workflow row lock
      () => [], // #1694: step lock
      () => [], // duplicate-name check — no conflict
      () => [], // no automation rule names the step
      () => [], // workflow row lock
      () => [
        {
          id: "t-flagged",
          fromState: "open",
          toState: "closed",
          label: "Close",
          servicePermitted: true,
        },
      ], // flagged transitions into the new name
    ];

    await expect(
      updateWorkflowState(
        dbMock as never,
        TENANT_ID,
        WORKFLOW_ID,
        STATE_ID,
        CALLER,
        { name: "closed" },
      ),
    ).rejects.toMatchObject({ code: "SERVICE_PERMITTED_TERMINAL" });
    expect(updateCalls).toHaveLength(0);
  });
});

describe("listWorkflows / listWorkflowsSummary — tenant-wide visibility", () => {
  const NON_ADMIN_CALLER = { userId: "user-222", isGlobalAdmin: false };

  it("listWorkflows: does not apply the ownership filter when entityTypeId is provided", async () => {
    selectQueue = [() => []]; // rows.length === 0 short-circuits before the states/transitions/count selects
    await listWorkflows(
      dbMock as never,
      TENANT_ID,
      NON_ADMIN_CALLER,
      "entity-type-1",
    );

    const ownershipCheck = vi
      .mocked(eq)
      .mock.calls.find(([, val]) => val === NON_ADMIN_CALLER.userId);
    expect(ownershipCheck).toBeUndefined();
  });

  it("listWorkflows: also does not apply the ownership filter for a bare call (no entityTypeId) — a signed-off widening beyond the original spec's §C/R1 (see spec amendment note), needed by the records page's tenant-wide workflow-discovery feature for general users", async () => {
    selectQueue = [() => []];
    await listWorkflows(dbMock as never, TENANT_ID, NON_ADMIN_CALLER);

    const ownershipCheck = vi
      .mocked(eq)
      .mock.calls.find(([, val]) => val === NON_ADMIN_CALLER.userId);
    expect(ownershipCheck).toBeUndefined();
  });

  it("listWorkflows: returns an empty array, not an error, when no workflow governs the entity type", async () => {
    selectQueue = [() => []];
    const result = await listWorkflows(
      dbMock as never,
      TENANT_ID,
      NON_ADMIN_CALLER,
      "entity-type-ungoverned",
    );
    expect(result).toEqual([]);
  });

  it("listWorkflowsSummary: does not apply the ownership filter when entityTypeId is provided", async () => {
    selectQueue = [() => []];
    await listWorkflowsSummary(
      dbMock as never,
      TENANT_ID,
      NON_ADMIN_CALLER,
      "entity-type-1",
    );

    const ownershipCheck = vi
      .mocked(eq)
      .mock.calls.find(([, val]) => val === NON_ADMIN_CALLER.userId);
    expect(ownershipCheck).toBeUndefined();
  });

  it("listWorkflowsSummary: also does not apply the ownership filter for a bare call (no entityTypeId) — same signed-off widening as listWorkflows above", async () => {
    selectQueue = [() => []];
    await listWorkflowsSummary(dbMock as never, TENANT_ID, NON_ADMIN_CALLER);

    const ownershipCheck = vi
      .mocked(eq)
      .mock.calls.find(([, val]) => val === NON_ADMIN_CALLER.userId);
    expect(ownershipCheck).toBeUndefined();
  });

  it("getWorkflowByEntityTypeId takes no caller/ownership input — regression guard that it stays untouched by this change", async () => {
    selectQueue = [
      () => [{ id: WORKFLOW_ID, createdBy: "someone-else", assignedTo: [] }],
    ];
    const result = await getWorkflowByEntityTypeId(
      dbMock as never,
      TENANT_ID,
      "entity-type-1",
    );
    // No caller/userId argument exists on this function's signature (TS-enforced);
    // this asserts the runtime behavior matches: it returns whatever row matches
    // tenant+entityType, with no ownership check applied at all — same as before.
    expect(result?.id).toBe(WORKFLOW_ID);
  });
});

describe("addWorkflowState — initialState auto-heal", () => {
  it("heals workflows.initialState to the first state's name when it's the first state and non-terminal", async () => {
    selectQueue = [
      () => [ownedWorkflowRow], // assertWorkflowOwned
      () => [{ value: 0 }], // existing state count — none yet
    ];
    insertReturnRow = {
      id: STATE_ID,
      workflowId: WORKFLOW_ID,
      name: "open",
      label: "Open",
      color: "#888",
      isTerminal: false,
      slaHours: null,
      sortOrder: 0,
    };

    await addWorkflowState(dbMock as never, TENANT_ID, WORKFLOW_ID, CALLER, {
      name: "open",
      label: "Open",
      color: "#888",
    });

    const healUpdate = updateCalls.find((c) => c.table === "workflows_mock");
    expect(healUpdate).toBeDefined();
    expect(healUpdate?.setVals).toEqual({ initialState: "open" });
    // Required fix (PR #339 review): the heal UPDATE must filter by tenantId,
    // not just workflow id.
    expect(JSON.stringify(healUpdate?.whereArgs)).toContain(TENANT_ID);
  });

  it("does not heal when the first state created is terminal", async () => {
    selectQueue = [
      () => [ownedWorkflowRow], // assertWorkflowOwned
      () => [], // workflow row lock (integration contract V6)
      () => [], // no service-permitted transition leads into it
      () => [{ value: 0 }], // existing state count — none yet
    ];
    insertReturnRow = {
      id: STATE_ID,
      workflowId: WORKFLOW_ID,
      name: "closed",
      label: "Closed",
      color: "#888",
      isTerminal: true,
      slaHours: null,
      sortOrder: 0,
    };

    await addWorkflowState(dbMock as never, TENANT_ID, WORKFLOW_ID, CALLER, {
      name: "closed",
      label: "Closed",
      color: "#888",
      isTerminal: true,
    });

    const healUpdate = updateCalls.find((c) => c.table === "workflows_mock");
    expect(healUpdate).toBeUndefined();
  });

  it("refuses to add a final state that a service-permitted transition already leads into (integration contract V6)", async () => {
    // A transition may name a state before it exists: open -> done is flagged first, then "done"
    // is added as a final step.
    selectQueue = [
      () => [ownedWorkflowRow], // assertWorkflowOwned
      () => [], // workflow row lock
      () => [
        {
          id: "t-open-done",
          fromState: "open",
          toState: "done",
          label: "Finish",
          servicePermitted: true,
        },
      ],
    ];
    insertCalls = [];

    await expect(
      addWorkflowState(dbMock as never, TENANT_ID, WORKFLOW_ID, CALLER, {
        name: "done",
        label: "Done",
        color: "#888",
        isTerminal: true,
      }),
    ).rejects.toMatchObject({
      code: "SERVICE_PERMITTED_TERMINAL",
      meta: {
        transitions: [
          {
            id: "t-open-done",
            fromState: "open",
            toState: "done",
            label: "Finish",
          },
        ],
      },
    });
    expect(insertCalls).toHaveLength(0);
  });

  it("does not heal when a state already exists on the workflow", async () => {
    selectQueue = [
      () => [ownedWorkflowRow], // assertWorkflowOwned
      () => [{ value: 1 }], // existing state count — one already
    ];
    insertReturnRow = {
      id: "state-2",
      workflowId: WORKFLOW_ID,
      name: "in_progress",
      label: "In Progress",
      color: "#888",
      isTerminal: false,
      slaHours: null,
      sortOrder: 1,
    };

    await addWorkflowState(dbMock as never, TENANT_ID, WORKFLOW_ID, CALLER, {
      name: "in_progress",
      label: "In Progress",
      color: "#888",
    });

    const healUpdate = updateCalls.find((c) => c.table === "workflows_mock");
    expect(healUpdate).toBeUndefined();
  });
});

describe("updateWorkflow — initialState validation", () => {
  it("accepts a valid non-terminal initialState", async () => {
    selectQueue = [
      () => [ownedWorkflowRow], // load workflow (visibleTo check)
      () => [{ isTerminal: false }], // target state lookup
    ];

    await updateWorkflow(dbMock as never, TENANT_ID, WORKFLOW_ID, CALLER, {
      initialState: "in_progress",
    });

    const workflowUpdate = updateCalls.find(
      (c) => c.table === "workflows_mock",
    );
    expect(workflowUpdate?.setVals).toEqual({
      initialState: "in_progress",
    });
    expect(JSON.stringify(workflowUpdate?.whereArgs)).toContain(TENANT_ID);
  });

  it("throws WORKFLOW_INITIAL_STATE_INVALID for a terminal state name", async () => {
    selectQueue = [
      () => [ownedWorkflowRow], // load workflow
      () => [{ isTerminal: true }], // target state is terminal
    ];

    await expect(
      updateWorkflow(dbMock as never, TENANT_ID, WORKFLOW_ID, CALLER, {
        initialState: "closed",
      }),
    ).rejects.toMatchObject({ code: "WORKFLOW_INITIAL_STATE_INVALID" });

    expect(updateCalls).toHaveLength(0);
  });

  it("throws WORKFLOW_INITIAL_STATE_INVALID when the named state doesn't exist on the workflow", async () => {
    selectQueue = [
      () => [ownedWorkflowRow], // load workflow
      () => [], // target state lookup — no match
    ];

    await expect(
      updateWorkflow(dbMock as never, TENANT_ID, WORKFLOW_ID, CALLER, {
        initialState: "nonexistent",
      }),
    ).rejects.toMatchObject({ code: "WORKFLOW_INITIAL_STATE_INVALID" });

    expect(updateCalls).toHaveLength(0);
  });
});

describe("updateWorkflow — switching a workflow back on needs a path to a final step (#1249)", () => {
  const offWorkflow = { ...workflowRow, isActive: false };
  const open = { name: "open", isTerminal: false };
  const review = { name: "review", isTerminal: false };
  const done = { name: "done", isTerminal: true };

  it("refuses to re-activate a workflow whose steps never reach a final step", async () => {
    selectQueue = [
      () => [offWorkflow], // load
      () => [open, review, done], // states
      () => [
        { fromState: "open", toState: "review" },
        { fromState: "review", toState: "open" },
      ], // transitions: a loop, and nothing leads to "done"
    ];

    await expect(
      updateWorkflow(dbMock as never, TENANT_ID, WORKFLOW_ID, CALLER, {
        isActive: true,
      }),
    ).rejects.toMatchObject({
      code: "WORKFLOW_NO_TERMINAL_PATH",
      meta: { workflowId: WORKFLOW_ID, initialState: "open" },
    });
    expect(updateCalls).toHaveLength(0);
  });

  it("re-activates when a final step can be reached", async () => {
    selectQueue = [
      () => [offWorkflow],
      () => [open, review, done],
      () => [
        { fromState: "open", toState: "review" },
        { fromState: "review", toState: "done" },
      ],
    ];

    await updateWorkflow(dbMock as never, TENANT_ID, WORKFLOW_ID, CALLER, {
      isActive: true,
    });

    const call = updateCalls.find((c) => c.table === "workflows_mock");
    expect(call?.setVals.isActive).toBe(true);
  });

  it("never checks the graph when a workflow is switched off", async () => {
    selectQueue = [() => [workflowRow]]; // only the load; a graph check would need more selects

    await updateWorkflow(dbMock as never, TENANT_ID, WORKFLOW_ID, CALLER, {
      isActive: false,
    });

    const call = updateCalls.find((c) => c.table === "workflows_mock");
    expect(call?.setVals.isActive).toBe(false);
  });

  it("never checks the graph for a workflow that is already on", async () => {
    selectQueue = [() => [workflowRow]]; // isActive is already true

    await updateWorkflow(dbMock as never, TENANT_ID, WORKFLOW_ID, CALLER, {
      isActive: true,
    });

    expect(updateCalls).toHaveLength(1);
  });

  it("checks from the starting step named in the same update", async () => {
    selectQueue = [
      () => [offWorkflow], // load: initialState "open"
      () => [{ isTerminal: false }], // the new initial state is a real, non-final step
      () => [open, review, done], // states
      () => [{ fromState: "review", toState: "done" }], // only "review" leads to "done"
    ];

    await updateWorkflow(dbMock as never, TENANT_ID, WORKFLOW_ID, CALLER, {
      isActive: true,
      initialState: "review",
    });

    const call = updateCalls.find((c) => c.table === "workflows_mock");
    expect(call?.setVals).toMatchObject({
      isActive: true,
      initialState: "review",
    });
  });
});

describe("assertStatesNotOccupied (#1661)", () => {
  it("skips querying when no state names are given", async () => {
    await expect(
      assertStatesNotOccupied(dbMock as never, TENANT_ID, WORKFLOW_ID, []),
    ).resolves.toBeUndefined();
    expect(dbMock.select).not.toHaveBeenCalled();
  });

  it("resolves when no entity instance sits in any given state", async () => {
    selectQueue = [() => []];
    await expect(
      assertStatesNotOccupied(dbMock as never, TENANT_ID, WORKFLOW_ID, [
        "review",
      ]),
    ).resolves.toBeUndefined();
    expect(dbMock.select).toHaveBeenCalledTimes(1);
  });

  it("throws WORKFLOW_STATE_IN_USE when an entity instance occupies a given state", async () => {
    selectQueue = [() => [{ name: "review", count: 2 }]];
    await expect(
      assertStatesNotOccupied(
        dbMock as never,
        TENANT_ID,
        WORKFLOW_ID,
        ["review", "review"],
        { stateId: STATE_ID },
      ),
    ).rejects.toMatchObject({
      code: "WORKFLOW_STATE_IN_USE",
      meta: { stateId: STATE_ID, occupied: [{ name: "review", count: 2 }] },
    });
  });
});
