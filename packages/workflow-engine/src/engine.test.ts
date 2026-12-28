import { describe, it, expect, vi, beforeEach } from "vitest";
// ── DB mock helpers ───────────────────────────────────────────────────────────

function makeSelectBuilder(results: () => unknown[], error?: Error) {
  const q: Record<string, unknown> = {};
  q["from"] = () => q;
  q["where"] = () => q;
  q["orderBy"] = () => q;
  q["limit"] = () => q;
  // .for() is now called instead of a separate db.execute() for pessimistic locking
  q["for"] = () => q;
  q["then"] = (
    resolve: (v: unknown[]) => void,
    reject?: (e: unknown) => void,
  ) => {
    if (error) return Promise.reject(error).then(resolve, reject);
    return Promise.resolve(results()).then(resolve);
  };
  return q;
}

const mockInsertValues = vi.fn(() => ({
  returning: vi.fn().mockResolvedValue([fakeEvent]),
}));
const mockUpdate = vi.fn(() => ({
  set: vi.fn(() => ({
    where: vi.fn().mockResolvedValue([]),
  })),
}));

let selectCallCount = 0;
let selectResults: (() => unknown[])[] = [];
// Parallel to selectResults — if set, that select call rejects with the error
// instead of resolving. Used to simulate FOR UPDATE NOWAIT lock failures.
let selectErrors: (Error | null)[] = [];

const mockExecute = vi.fn().mockResolvedValue([]);

const dbMock = {
  select: vi.fn(() => {
    const result = selectResults[selectCallCount] ?? (() => []);
    const error = selectErrors[selectCallCount] ?? null;
    selectCallCount++;
    return makeSelectBuilder(result, error ?? undefined);
  }),
  insert: vi.fn((table: unknown) => {
    if (table === "outbox_events_mock") {
      return { values: vi.fn().mockResolvedValue([]) };
    }
    return { values: mockInsertValues };
  }),
  update: mockUpdate,
  execute: mockExecute,
};

vi.mock("@platform/db", () => ({
  entityInstances: "entity_instances_mock",
  workflows: "workflows_mock",
  workflowTransitions: "workflow_transitions_mock",
  workflowStates: "workflow_states_mock",
  workflowEvents: "workflow_events_mock",
  outboxEvents: "outbox_events_mock",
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
  isNotNull: vi.fn((col) => ({ col, op: "isNotNull" })),
  isNull: vi.fn((col) => ({ col, op: "isNull" })),
  inArray: vi.fn((col, vals) => ({ col, vals, op: "inArray" })),
  sql: vi.fn((..._args: unknown[]) => ({ op: "sql" })),
}));

// The real entity-engine pulls in @platform/config, which refuses to load without a full environment. The
// shared fill rule is covered in entity-engine's own tests and the isolation suite; here it is the plain
// "null, undefined or empty string is missing" rule these cases were written against.
const mockLockStateForEntry = vi.fn().mockResolvedValue(true);

vi.mock("@platform/entity-engine", () => ({
  // Hoisted mock: read the outer function at call time.
  lockStateForEntry: (...args: unknown[]) => mockLockStateForEntry(...args),
  loadFillContext: vi.fn(async () => ({
    types: new Map<string, string>(),
    labels: new Map<string, string>(),
    context: { entityId: "", skipAvScan: false, files: new Map() },
  })),
  fillStatus: vi.fn((_type: string, value: unknown) =>
    value === null || value === undefined || value === ""
      ? "missing"
      : "filled",
  ),
}));

vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

// ── Test fixtures ─────────────────────────────────────────────────────────────

const TENANT_ID = "tenant-111";
const INSTANCE_ID = "instance-222";
const WORKFLOW_ID = "workflow-333";
const TRANSITION_ID = "transition-444";

const fakeInstance = {
  id: INSTANCE_ID,
  entityTypeId: "type-aaa",
  tenantId: TENANT_ID,
  workflowId: WORKFLOW_ID,
  currentState: "open",
  fields: { subject: "Bug report", priority: "high" },
  createdBy: null,
  assignedTo: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

const fakeWorkflow = {
  id: WORKFLOW_ID,
  tenantId: null,
  entityTypeId: "type-aaa",
  name: "Ticket Workflow",
  initialState: "open",
  createdAt: new Date(),
};

const fakeTransition = {
  id: TRANSITION_ID,
  workflowId: WORKFLOW_ID,
  fromState: "open",
  toState: "in_progress",
  label: "Start Working",
  allowedRoles: [],
  conditions: null,
  requiresComment: false,
  requiresFields: [],
};

const fakeEvent = {
  id: "event-555",
  instanceId: INSTANCE_ID,
  workflowId: WORKFLOW_ID,
  fromState: "open",
  toState: "in_progress",
  triggeredBy: "user",
  actorId: "user-aaa",
  comment: null,
  idempotencyKey: null,
  metadata: {},
  createdAt: new Date(),
};

// ── Import engine after mocks ─────────────────────────────────────────────────

const { executeTransition, getAvailableTransitions, getWorkflowEventLog } =
  await import("./engine.js");

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("executeTransition", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    selectCallCount = 0;
    selectErrors = [];
    mockExecute.mockResolvedValue([]);
    mockInsertValues.mockReturnValue({
      returning: vi.fn().mockResolvedValue([fakeEvent]),
    });
    dbMock.insert.mockImplementation((table) => {
      if (table === "outbox_events_mock")
        return { values: vi.fn().mockResolvedValue([]) };
      if (table === "workflow_events_mock") return { values: mockInsertValues };
      return { values: vi.fn().mockResolvedValue([]) };
    });
  });

  it("executes a valid transition and returns a workflow event", async () => {
    // Selects: instance, workflow, transition, workflowState
    selectResults = [
      () => [fakeInstance],
      () => [fakeWorkflow],
      () => [fakeTransition],
      () => [], // no SLA state
    ];

    const event = await executeTransition(dbMock as never, TENANT_ID, {
      instanceId: INSTANCE_ID,
      transitionId: TRANSITION_ID,
      actorId: "user-aaa",
      triggeredBy: "user",
    });

    expect(event.fromState).toBe("open");
    expect(event.toState).toBe("in_progress");
    expect(event.triggeredBy).toBe("user");
  });

  it("throws INSTANCE_NOT_FOUND when instance does not exist", async () => {
    selectResults = [() => []];

    await expect(
      executeTransition(dbMock as never, TENANT_ID, {
        instanceId: "nonexistent",
        transitionId: TRANSITION_ID,
      }),
    ).rejects.toMatchObject({ code: "INSTANCE_NOT_FOUND" });
  });

  it("throws INSTANCE_NOT_FOUND when instance has no workflow attached", async () => {
    selectResults = [() => [{ ...fakeInstance, workflowId: null }]];

    await expect(
      executeTransition(dbMock as never, TENANT_ID, {
        instanceId: INSTANCE_ID,
        transitionId: TRANSITION_ID,
      }),
    ).rejects.toMatchObject({ code: "INSTANCE_NOT_FOUND" });
  });

  it("throws TRANSITION_NOT_AVAILABLE when transition is not found", async () => {
    selectResults = [() => [fakeInstance], () => [fakeWorkflow], () => []];

    await expect(
      executeTransition(dbMock as never, TENANT_ID, {
        instanceId: INSTANCE_ID,
        transitionId: "nonexistent-transition",
      }),
    ).rejects.toMatchObject({ code: "TRANSITION_NOT_AVAILABLE" });
  });

  it("throws TRANSITION_NOT_AVAILABLE when fromState does not match current state", async () => {
    const wrongTransition = { ...fakeTransition, fromState: "closed" };
    selectResults = [
      () => [fakeInstance],
      () => [fakeWorkflow],
      () => [wrongTransition],
    ];

    await expect(
      executeTransition(dbMock as never, TENANT_ID, {
        instanceId: INSTANCE_ID,
        transitionId: TRANSITION_ID,
      }),
    ).rejects.toMatchObject({ code: "TRANSITION_NOT_AVAILABLE" });
  });

  it("throws TRANSITION_FORBIDDEN when actor lacks required role", async () => {
    const restrictedTransition = {
      ...fakeTransition,
      allowedRoles: ["manager", "admin"],
    };
    selectResults = [
      () => [fakeInstance],
      () => [fakeWorkflow],
      () => [restrictedTransition],
    ];

    await expect(
      executeTransition(dbMock as never, TENANT_ID, {
        instanceId: INSTANCE_ID,
        transitionId: TRANSITION_ID,
        actorRoles: ["agent"],
      }),
    ).rejects.toMatchObject({ code: "TRANSITION_FORBIDDEN" });
  });

  describe("servicePermitted (integration contract D9)", () => {
    it("throws TRANSITION_FORBIDDEN for a service actor on a transition that is not service-permitted", async () => {
      selectResults = [
        () => [fakeInstance],
        () => [fakeWorkflow],
        () => [{ ...fakeTransition, servicePermitted: false }],
      ];
      mockInsertValues.mockClear();

      await expect(
        executeTransition(dbMock as never, TENANT_ID, {
          instanceId: INSTANCE_ID,
          transitionId: TRANSITION_ID,
          actorId: "service:svc-1",
          actorRoles: ["user"],
        }),
      ).rejects.toMatchObject({ code: "TRANSITION_FORBIDDEN" });
      expect(mockInsertValues).not.toHaveBeenCalled();
    });

    it("lets a service actor make a transition that is service-permitted", async () => {
      selectResults = [
        () => [fakeInstance],
        () => [fakeWorkflow],
        () => [{ ...fakeTransition, servicePermitted: true }],
        () => [{ isTerminal: false }],
        () => [],
      ];

      const event = await executeTransition(dbMock as never, TENANT_ID, {
        instanceId: INSTANCE_ID,
        transitionId: TRANSITION_ID,
        actorId: "service:svc-1",
        actorRoles: ["user"],
      });
      expect(event.toState).toBe("in_progress");
    });

    it("throws TRANSITION_FORBIDDEN for a service actor on a flagged transition into a final step", async () => {
      selectResults = [
        () => [fakeInstance],
        () => [fakeWorkflow],
        () => [{ ...fakeTransition, servicePermitted: true }],
        () => [{ isTerminal: true }],
      ];
      mockInsertValues.mockClear();

      await expect(
        executeTransition(dbMock as never, TENANT_ID, {
          instanceId: INSTANCE_ID,
          transitionId: TRANSITION_ID,
          actorId: "service:svc-1",
          actorRoles: ["user"],
        }),
      ).rejects.toMatchObject({
        code: "TRANSITION_FORBIDDEN",
        meta: { reason: "SERVICE_NOT_PERMITTED_TERMINAL" },
      });
      expect(mockInsertValues).not.toHaveBeenCalled();
    });

    it("lets a person make a transition that is not service-permitted", async () => {
      selectResults = [
        () => [fakeInstance],
        () => [fakeWorkflow],
        () => [{ ...fakeTransition, servicePermitted: false }],
        () => [],
      ];

      const event = await executeTransition(dbMock as never, TENANT_ID, {
        instanceId: INSTANCE_ID,
        transitionId: TRANSITION_ID,
        actorId: "user-aaa",
      });
      expect(event.toState).toBe("in_progress");
    });
  });

  it("allows transition when actor has one of the allowed roles", async () => {
    const restrictedTransition = {
      ...fakeTransition,
      allowedRoles: ["manager", "admin"],
    };
    selectResults = [
      () => [fakeInstance],
      () => [fakeWorkflow],
      () => [restrictedTransition],
      () => [],
    ];

    const event = await executeTransition(dbMock as never, TENANT_ID, {
      instanceId: INSTANCE_ID,
      transitionId: TRANSITION_ID,
      actorRoles: ["manager"],
    });
    expect(event.toState).toBe("in_progress");
  });

  it("throws CONDITION_NOT_MET when condition evaluates false", async () => {
    const conditionalTransition = {
      ...fakeTransition,
      conditions: { op: "eq", field: "priority", value: "low" },
    };
    selectResults = [
      () => [fakeInstance], // fields.priority = "high"
      () => [fakeWorkflow],
      () => [conditionalTransition],
    ];

    await expect(
      executeTransition(dbMock as never, TENANT_ID, {
        instanceId: INSTANCE_ID,
        transitionId: TRANSITION_ID,
      }),
    ).rejects.toMatchObject({ code: "CONDITION_NOT_MET" });
  });

  it("throws REQUIRED_FIELDS_MISSING when a required field is empty", async () => {
    const requiresFieldsTransition = {
      ...fakeTransition,
      requiresFields: ["resolution"],
    };
    selectResults = [
      () => [fakeInstance], // fields has no "resolution"
      () => [fakeWorkflow],
      () => [requiresFieldsTransition],
    ];

    await expect(
      executeTransition(dbMock as never, TENANT_ID, {
        instanceId: INSTANCE_ID,
        transitionId: TRANSITION_ID,
      }),
    ).rejects.toMatchObject({ code: "REQUIRED_FIELDS_MISSING" });
  });

  it("throws REQUIRED_FIELDS_MISSING when comment is required but not provided", async () => {
    const requiresCommentTransition = {
      ...fakeTransition,
      requiresComment: true,
    };
    selectResults = [
      () => [fakeInstance],
      () => [fakeWorkflow],
      () => [requiresCommentTransition],
    ];

    await expect(
      executeTransition(dbMock as never, TENANT_ID, {
        instanceId: INSTANCE_ID,
        transitionId: TRANSITION_ID,
      }),
    ).rejects.toMatchObject({ code: "REQUIRED_FIELDS_MISSING" });
  });

  it("succeeds when comment is required and provided", async () => {
    const requiresCommentTransition = {
      ...fakeTransition,
      requiresComment: true,
    };
    selectResults = [
      () => [fakeInstance],
      () => [fakeWorkflow],
      () => [requiresCommentTransition],
      () => [],
    ];

    const event = await executeTransition(dbMock as never, TENANT_ID, {
      instanceId: INSTANCE_ID,
      transitionId: TRANSITION_ID,
      comment: "Picking this up now",
    });
    expect(event.toState).toBe("in_progress");
  });

  it("throws TRANSITION_LOCKED when Postgres 55P03 is raised by FOR UPDATE NOWAIT", async () => {
    // The read+lock is now a single SELECT ... FOR UPDATE NOWAIT query.
    // Simulating a lock-not-available error means the first select call rejects.
    const lockError = Object.assign(new Error("lock_not_available"), {
      code: "55P03",
    });
    selectResults = [() => []]; // result doesn't matter — error fires first
    selectErrors = [lockError];

    await expect(
      executeTransition(dbMock as never, TENANT_ID, {
        instanceId: INSTANCE_ID,
        transitionId: TRANSITION_ID,
      }),
    ).rejects.toMatchObject({
      name: "WorkflowError",
      code: "TRANSITION_LOCKED",
    });

    // No state update or event insert should have occurred
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockInsertValues).not.toHaveBeenCalled();
  });

  // Integration contract V3 (migration 0192): leaving a final step can reopen a source pair that
  // already has another open work item, and the partial unique index refuses the state write.
  it("refuses the move, writing nothing, when the target step was just deleted (#1694)", async () => {
    selectResults = [
      () => [fakeInstance],
      () => [fakeWorkflow],
      () => [fakeTransition],
      () => [],
      () => [],
    ];
    mockLockStateForEntry.mockResolvedValueOnce(false);
    mockUpdate.mockClear();

    await expect(
      executeTransition(dbMock as never, TENANT_ID, {
        instanceId: INSTANCE_ID,
        transitionId: TRANSITION_ID,
      }),
    ).rejects.toMatchObject({ code: "TRANSITION_NOT_AVAILABLE" });
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockInsertValues).not.toHaveBeenCalled();
  });

  it("throws SOURCE_REF_OPEN when the state write hits the open-source-ref index, and writes no event", async () => {
    selectResults = [
      () => [fakeInstance],
      () => [fakeWorkflow],
      () => [fakeTransition],
      () => [],
    ];
    const violation = new Error("Failed query", {
      cause: Object.assign(new Error("duplicate key value"), {
        code: "23505",
        constraint_name: "entity_instances_open_source_ref_uidx",
      }),
    });
    mockUpdate.mockImplementationOnce(() => ({
      set: vi.fn(() => ({ where: vi.fn().mockRejectedValue(violation) })),
    }));

    await expect(
      executeTransition(dbMock as never, TENANT_ID, {
        instanceId: INSTANCE_ID,
        transitionId: TRANSITION_ID,
      }),
    ).rejects.toMatchObject({ name: "WorkflowError", code: "SOURCE_REF_OPEN" });
    expect(mockInsertValues).not.toHaveBeenCalled();
  });

  it("read and lock are a single atomic query — no separate db.execute lock step", async () => {
    // Previously the engine called db.execute() for FOR UPDATE NOWAIT after an
    // unlocked SELECT.  That TOCTOU window is now closed: the read+lock is one query.
    // This test verifies db.execute() is never called during a transition.
    selectResults = [
      () => [fakeInstance],
      () => [fakeWorkflow],
      () => [fakeTransition],
      () => [],
    ];

    await executeTransition(dbMock as never, TENANT_ID, {
      instanceId: INSTANCE_ID,
      transitionId: TRANSITION_ID,
    });

    expect(mockExecute).not.toHaveBeenCalled();
  });

  it("re-throws non-lock Postgres errors unchanged", async () => {
    const dbError = Object.assign(new Error("connection refused"), {
      code: "08006",
    });
    selectResults = [() => []];
    selectErrors = [dbError];

    await expect(
      executeTransition(dbMock as never, TENANT_ID, {
        instanceId: INSTANCE_ID,
        transitionId: TRANSITION_ID,
      }),
    ).rejects.toMatchObject({ code: "08006" });
  });

  it("cancels pending SLA timers for the state being left on successful transition", async () => {
    selectResults = [
      () => [fakeInstance],
      () => [fakeWorkflow],
      () => [fakeTransition],
      () => [], // no SLA on new state
    ];

    await executeTransition(dbMock as never, TENANT_ID, {
      instanceId: INSTANCE_ID,
      transitionId: TRANSITION_ID,
    });

    // db.update should have been called twice:
    // 1. entity instance state update
    // 2. SLA timer cancellation (outbox events)
    expect(mockUpdate).toHaveBeenCalledTimes(2);
  });

  it("returns existing event without re-executing when idempotency key matches", async () => {
    const existingEvent = {
      ...fakeEvent,
      id: "event-existing",
      idempotencyKey: "key-abc",
    };
    // Idempotency check runs BEFORE the write lock — early return, no lock needed
    selectResults = [() => [existingEvent]];

    const event = await executeTransition(dbMock as never, TENANT_ID, {
      instanceId: INSTANCE_ID,
      transitionId: TRANSITION_ID,
      idempotencyKey: "key-abc",
    });

    expect(event.id).toBe("event-existing");
    // update and insert must NOT have been called
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockInsertValues).not.toHaveBeenCalled();
  });

  it("executes normally when idempotency key is new", async () => {
    // Idempotency check runs BEFORE the write lock (miss), then instance/workflow/transition/SLA
    selectResults = [
      () => [], // idempotency check — no prior event with this key
      () => [fakeInstance],
      () => [fakeWorkflow],
      () => [fakeTransition],
      () => [], // no SLA
    ];

    const event = await executeTransition(dbMock as never, TENANT_ID, {
      instanceId: INSTANCE_ID,
      transitionId: TRANSITION_ID,
      idempotencyKey: "key-new",
    });

    expect(event.toState).toBe("in_progress");
    expect(mockInsertValues).toHaveBeenCalled();
  });

  it("executes normally when no idempotency key is supplied", async () => {
    // No idempotency select — selectResults only needs instance/workflow/transition/SLA
    selectResults = [
      () => [fakeInstance],
      () => [fakeWorkflow],
      () => [fakeTransition],
      () => [],
    ];

    const event = await executeTransition(dbMock as never, TENANT_ID, {
      instanceId: INSTANCE_ID,
      transitionId: TRANSITION_ID,
    });

    expect(event.toState).toBe("in_progress");
  });

  it("writes immutable event log entry on successful transition", async () => {
    selectResults = [
      () => [fakeInstance],
      () => [fakeWorkflow],
      () => [fakeTransition],
      () => [],
    ];

    await executeTransition(dbMock as never, TENANT_ID, {
      instanceId: INSTANCE_ID,
      transitionId: TRANSITION_ID,
    });

    // workflowEvents insert was called
    expect(mockInsertValues).toHaveBeenCalled();
  });
});

describe("getAvailableTransitions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    selectCallCount = 0;
    selectErrors = [];
  });

  it("returns transitions available for current state and actor roles", async () => {
    const t1 = {
      ...fakeTransition,
      id: "t1",
      allowedRoles: [],
      conditions: null,
    };
    const t2 = {
      ...fakeTransition,
      id: "t2",
      fromState: "open",
      toState: "escalated",
      allowedRoles: ["manager"],
      conditions: null,
    };
    selectResults = [() => [fakeInstance], () => [t1, t2]];

    const result = await getAvailableTransitions(
      dbMock as never,
      TENANT_ID,
      INSTANCE_ID,
      ["agent"],
    );
    // t1 is open to all roles; t2 requires manager
    expect(result.map((t) => t.id)).toContain("t1");
    expect(result.map((t) => t.id)).not.toContain("t2");
  });

  it("returns empty array when instance not found", async () => {
    selectResults = [() => []];
    const result = await getAvailableTransitions(
      dbMock as never,
      TENANT_ID,
      "missing",
      [],
    );
    expect(result).toEqual([]);
  });

  it("filters out transitions whose conditions are not met", async () => {
    const t = {
      ...fakeTransition,
      allowedRoles: [],
      conditions: { op: "eq", field: "priority", value: "low" }, // instance has priority=high
    };
    selectResults = [() => [fakeInstance], () => [t]];

    const result = await getAvailableTransitions(
      dbMock as never,
      TENANT_ID,
      INSTANCE_ID,
      [],
    );
    expect(result).toHaveLength(0);
  });
});

describe("getWorkflowEventLog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    selectCallCount = 0;
    selectErrors = [];
  });

  it("returns ordered events for a valid instance", async () => {
    selectResults = [() => [{ id: INSTANCE_ID }], () => [fakeEvent]];

    const events = await getWorkflowEventLog(
      dbMock as never,
      TENANT_ID,
      INSTANCE_ID,
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.toState).toBe("in_progress");
  });

  it("never returns the internal mentionIdentifiers map (#769)", async () => {
    selectResults = [
      () => [{ id: INSTANCE_ID }],
      () => [
        {
          ...fakeEvent,
          metadata: {
            type: "comment",
            text: "cc @alice.login",
            mentions: ["u-1"],
            mentionIdentifiers: { "u-1": ["alice.login"] },
          },
        },
      ],
    ];

    const events = await getWorkflowEventLog(
      dbMock as never,
      TENANT_ID,
      INSTANCE_ID,
    );
    expect(events[0]?.metadata).toEqual({
      type: "comment",
      text: "cc @alice.login",
      mentions: ["u-1"],
    });
  });

  it("returns empty array when instance not found", async () => {
    selectResults = [() => []];
    const events = await getWorkflowEventLog(
      dbMock as never,
      TENANT_ID,
      "missing",
    );
    expect(events).toEqual([]);
  });
});
