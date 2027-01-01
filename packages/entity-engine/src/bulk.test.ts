import { describe, it, expect, vi, beforeEach } from "vitest";
import { inArray } from "drizzle-orm";
import { entityInstances } from "@platform/db";
import {
  registerEntityAuditHook,
  _resetEntityAuditHook,
} from "./audit-hook.js";
import { ValidationError } from "./errors.js";

// ── Mock @platform/db ─────────────────────────────────────────────────────────

const mockInsertReturning = vi.fn();
const mockInsertValues = vi.fn(() => ({ returning: mockInsertReturning }));
const mockUpdateReturning = vi.fn();
const mockUpdateSet = vi.fn(() => ({
  where: vi.fn(() => ({ returning: mockUpdateReturning })),
}));
const mockSelectResult = vi.fn();

function makeSelectBuilder(result: () => unknown[]) {
  const q: Record<string, unknown> = {};
  q["from"] = () => q;
  q["where"] = () => q;
  q["orderBy"] = () => q;
  q["limit"] = () => q;
  q["for"] = () => q;
  q["then"] = (resolve: (v: unknown[]) => void) =>
    Promise.resolve(result()).then(resolve);
  return q;
}

const dbMock = {
  select: vi.fn(() => makeSelectBuilder(mockSelectResult)),
  insert: vi.fn(() => ({
    values: mockInsertValues,
  })),
  update: vi.fn(() => ({
    set: mockUpdateSet,
  })),
  // Clearing an existing due date cancels its pending scheduled outbox event
  // through rescheduleDueDate's raw SQL update.
  execute: vi.fn(),
};

vi.mock("@platform/db", () => ({
  entityInstances: {
    id: "id",
    tenantId: "tenant_id",
    entityTypeId: "entity_type_id",
    currentState: "current_state",
    deletedAt: { deleted_at: "deleted_at" },
    $inferSelect: {},
    $inferInsert: {},
  },
  entityTypes: { id: "id" },
  entityFields: {
    entityTypeId: "entity_type_id",
    tenantId: "tenant_id",
    sortOrder: "sort_order",
  },
  entityRelations: {},
  outboxEvents: {},
  workflowEvents: {},
  workflowStates: {
    id: "id",
    workflowId: "workflow_id",
    tenantId: "tenant_id",
    name: "name",
    isTerminal: "is_terminal",
  },
  workflowTransitions: {
    workflowId: "workflow_id",
    tenantId: "tenant_id",
    fromState: "from_state",
    toState: "to_state",
    outcome: "outcome",
  },
  workflows: {
    id: "id",
    tenantId: "tenant_id",
    entityTypeId: "entity_type_id",
    isActive: "is_active",
  },
  teams: { id: "id", tenantId: "tenant_id", deletedAt: "deleted_at" },
}));

vi.mock("drizzle-orm", () => ({
  eq: vi.fn((col, val) => ({ col, val, op: "eq" })),
  and: vi.fn((...args) => ({ args, op: "and" })),
  or: vi.fn((...args) => ({ args, op: "or" })),
  isNull: vi.fn((col) => ({ col, op: "isNull" })),
  inArray: vi.fn((col, vals) => ({ col, vals, op: "inArray" })),
  sql: vi.fn(),
  asc: vi.fn((col) => ({ col, op: "asc" })),
  gt: vi.fn((col, val) => ({ col, val, op: "gt" })),
  desc: vi.fn((col) => ({ col, op: "desc" })),
}));

const mockGetValidationSchema = vi.fn();
const mockApplyFormulaFields = vi.fn(
  async (_fields: unknown[], values: Record<string, unknown>) => values,
);
const mockValidateEntityRefs = vi.fn(async () => []);
const mockValidateUserRefs = vi.fn(async () => []);

vi.mock("./validation/index.js", () => ({
  getValidationSchema: (...args: unknown[]) => mockGetValidationSchema(...args),
  invalidateSchemaCache: vi.fn(),
  transformZodErrors: vi.fn((err) => err.errors ?? []),
  applyFormulaFields: (...args: unknown[]) => mockApplyFormulaFields(...args),
  buildZodSchema: vi.fn(),
  evaluateFormula: vi.fn(),
  isReservedFieldName: vi.fn((name: string) => name.startsWith("__")),
  validateReservedFieldNames: vi.fn(
    (fields: Record<string, unknown> | undefined | null) => {
      if (!fields || typeof fields !== "object") return;
      const reservedKeys = Object.keys(fields).filter((k) =>
        k.startsWith("__"),
      );
      if (reservedKeys.length > 0) {
        throw new ValidationError(
          reservedKeys.map((key) => ({
            field: key,
            code: "RESERVED_FIELD",
            message: `Field '${key}' is reserved for internal engine use and cannot be set directly`,
          })),
        );
      }
    },
  ),
  validateEntityRefs: (...args: unknown[]) => mockValidateEntityRefs(...args),
  validateUserRefs: (...args: unknown[]) => mockValidateUserRefs(...args),
}));

vi.mock("./lookup-resolver.js", () => ({
  resolveLookupFields: vi.fn(
    async (
      _db: unknown,
      _t: unknown,
      _id: unknown,
      _f: unknown,
      values: Record<string, unknown>,
    ) => values,
  ),
  resolveLookupFieldsBatch: vi.fn(
    async (
      _db: unknown,
      _t: unknown,
      instances: Array<{ id: string; fields: Record<string, unknown> }>,
    ) => new Map(instances.map((i) => [i.id, i.fields])),
  ),
}));

vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@platform/redis", () => ({
  getRedis: vi.fn(() => ({ status: "close" })),
}));

// ── Import after mocks ────────────────────────────────────────────────────────

const { bulkCreateEntities, bulkUpdateEntities, bulkSetState } =
  await import("./engine.js");

// ── Fixtures ──────────────────────────────────────────────────────────────────

const TENANT = "tenant-aaa";
const TYPE_ID = "type-bbb";

const fakeEntityType = {
  id: TYPE_ID,
  tenantId: null,
  name: "ticket",
  plural: "tickets",
  icon: null,
  moduleId: null,
  allowCustomFields: true,
  createdAt: new Date(),
};

function makeRow(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    entityTypeId: TYPE_ID,
    tenantId: TENANT,
    workflowId: null,
    currentState: "initial",
    fields: { subject: "hello" },
    createdBy: null,
    assignedTo: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    searchVector: null,
    ...overrides,
  };
}

function passingSchema(extra: Record<string, unknown> = {}) {
  return {
    safeParse: vi.fn((input: unknown) => ({
      success: true,
      data: { ...(input as Record<string, unknown>), ...extra },
    })),
  };
}

function failingSchema(
  errors = [{ field: "subject", code: "required", message: "required" }],
) {
  return {
    safeParse: vi.fn(() => ({ success: false, error: { errors } })),
  };
}

// ── bulkCreateEntities ────────────────────────────────────────────────────────

describe("bulkCreateEntities", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApplyFormulaFields.mockImplementation(
      async (_f: unknown[], v: Record<string, unknown>) => v,
    );
  });

  it("inserts all valid items in one batch and returns created instances", async () => {
    mockGetValidationSchema.mockResolvedValue(passingSchema());
    mockSelectResult.mockReturnValue([fakeEntityType]);
    const row1 = makeRow("inst-1");
    const row2 = makeRow("inst-2");
    mockInsertReturning.mockResolvedValue([row1, row2]);

    const inputs = [
      { entityTypeId: TYPE_ID, fields: { subject: "A" } },
      { entityTypeId: TYPE_ID, fields: { subject: "B" } },
    ];

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await bulkCreateEntities(dbMock as any, TENANT, inputs);

    expect(result.created).toHaveLength(2);
    expect(result.errors).toHaveLength(0);
    // 1 batch insert into entityInstances + 1 batch insert into outboxEvents
    // (entity.created for both rows, #126)
    expect(dbMock.insert).toHaveBeenCalledTimes(2);
  });

  it("collects validation errors per item without blocking valid items", async () => {
    mockGetValidationSchema
      .mockResolvedValueOnce(failingSchema())
      .mockResolvedValueOnce(passingSchema());
    mockSelectResult.mockReturnValue([fakeEntityType]);
    mockInsertReturning.mockResolvedValue([makeRow("inst-1")]);

    const inputs = [
      { entityTypeId: TYPE_ID, fields: { subject: "" } },
      { entityTypeId: TYPE_ID, fields: { subject: "B" } },
    ];

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await bulkCreateEntities(dbMock as any, TENANT, inputs);

    expect(result.created).toHaveLength(1);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]?.index).toBe(0);
  });

  it("skips items containing reserved fields and records VALIDATION_ERROR while processing valid items", async () => {
    mockGetValidationSchema.mockResolvedValue(passingSchema());
    mockSelectResult.mockReturnValue([fakeEntityType]);
    mockInsertReturning.mockResolvedValue([makeRow("inst-2")]);

    const inputs = [
      {
        entityTypeId: TYPE_ID,
        fields: { subject: "A", __accessUsers: { user1: { level: "read" } } },
      },
      { entityTypeId: TYPE_ID, fields: { subject: "B" } },
    ];

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await bulkCreateEntities(dbMock as any, TENANT, inputs);

    expect(result.created).toHaveLength(1);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]?.index).toBe(0);
    expect(result.errors[0]?.fields[0]?.code).toBe("RESERVED_FIELD");
    expect(result.errors[0]?.fields[0]?.field).toBe("__accessUsers");
  });

  it("reports a past dueDate against its own item without failing the batch", async () => {
    mockGetValidationSchema.mockResolvedValue(passingSchema());
    mockSelectResult.mockReturnValue([fakeEntityType]);
    mockInsertReturning.mockResolvedValue([makeRow("inst-2")]);

    const inputs = [
      {
        entityTypeId: TYPE_ID,
        fields: { subject: "A" },
        dueDate: "2000-01-01T00:00:00.000Z",
      },
      { entityTypeId: TYPE_ID, fields: { subject: "B" } },
    ];

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await bulkCreateEntities(dbMock as any, TENANT, inputs);

    expect(result.created).toHaveLength(1);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]?.index).toBe(0);
    expect(result.errors[0]?.fields[0]).toMatchObject({
      field: "dueDate",
      message: "dueDate must not be in the past",
    });
  });

  it("returns empty created and collects all errors when every item fails", async () => {
    mockGetValidationSchema.mockResolvedValue(failingSchema());

    const inputs = [
      { entityTypeId: TYPE_ID, fields: {} },
      { entityTypeId: TYPE_ID, fields: {} },
    ];

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await bulkCreateEntities(dbMock as any, TENANT, inputs);

    expect(result.created).toHaveLength(0);
    expect(result.errors).toHaveLength(2);
    expect(dbMock.insert).not.toHaveBeenCalled();
  });

  it("returns empty result for empty input", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await bulkCreateEntities(dbMock as any, TENANT, []);
    expect(result.created).toHaveLength(0);
    expect(result.errors).toHaveLength(0);
  });

  it("rejects items whose entity_ref or user_ref fields point to another tenant", async () => {
    mockGetValidationSchema.mockResolvedValue(passingSchema());
    mockSelectResult.mockReturnValue([fakeEntityType]);
    mockValidateEntityRefs.mockResolvedValueOnce([
      {
        field: "related_id",
        code: "INVALID_REFERENCE",
        message: "Cross-tenant reference",
      },
    ]);
    mockValidateUserRefs.mockResolvedValue([]);
    mockInsertReturning.mockResolvedValue([makeRow("inst-2")]);

    const inputs = [
      {
        entityTypeId: TYPE_ID,
        fields: { subject: "bad-ref", related_id: "other-tenant-id" },
      },
      { entityTypeId: TYPE_ID, fields: { subject: "B" } },
    ];

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await bulkCreateEntities(dbMock as any, TENANT, inputs);

    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]?.index).toBe(0);
    expect(result.created).toHaveLength(1);
    // 1 batch insert into entityInstances + 1 batch insert into outboxEvents
    // (entity.created for the one valid row, #126)
    expect(dbMock.insert).toHaveBeenCalledTimes(2);
  });
});

// ── bulkUpdateEntities ────────────────────────────────────────────────────────

describe("bulkUpdateEntities", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApplyFormulaFields.mockImplementation(
      async (_f: unknown[], v: Record<string, unknown>) => v,
    );
  });

  it("updates valid items and returns updated instances", async () => {
    const row = makeRow("inst-1");
    mockSelectResult.mockReturnValue([row, fakeEntityType]);
    mockGetValidationSchema.mockResolvedValue(passingSchema());
    mockUpdateReturning.mockResolvedValue([
      makeRow("inst-1", { fields: { subject: "updated" } }),
    ]);

    const updates = [
      { id: "inst-1", input: { fields: { subject: "updated" } } },
    ];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await bulkUpdateEntities(dbMock as any, TENANT, updates);

    expect(result.updated).toHaveLength(1);
    expect(result.errors).toHaveLength(0);
  });

  it("clears the due date when dueDate is null", async () => {
    const existingDueDate = new Date("2026-10-10T09:00:00.000Z");
    const existing = makeRow("inst-1", { dueDate: existingDueDate });
    mockSelectResult.mockReturnValue([existing]);
    mockUpdateReturning.mockResolvedValue([
      makeRow("inst-1", { dueDate: null }),
    ]);

    const updates = [{ id: "inst-1", input: { dueDate: null } }];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await bulkUpdateEntities(dbMock as any, TENANT, updates);

    expect(result.errors).toHaveLength(0);
    expect(result.updated).toHaveLength(1);
    expect(result.updated[0]?.dueDate).toBeNull();
    // Keep this assertion explicit: changing the guard from
    // `input.dueDate !== undefined` to a truthiness check would silently omit
    // the clear from the UPDATE while the mocked returned row stayed null.
    expect(mockUpdateSet).toHaveBeenCalledWith(
      expect.objectContaining({ dueDate: null }),
    );
    expect(dbMock.execute).toHaveBeenCalledTimes(1);
  });

  it("clears the due date when fields are also provided", async () => {
    const existingDueDate = new Date("2026-10-10T09:00:00.000Z");
    const existing = makeRow("inst-1", { dueDate: existingDueDate });
    mockSelectResult.mockReturnValue([existing, fakeEntityType]);
    mockGetValidationSchema.mockResolvedValue(passingSchema());
    mockUpdateReturning.mockResolvedValue([
      makeRow("inst-1", {
        fields: { subject: "updated" },
        dueDate: null,
      }),
    ]);

    const updates = [
      {
        id: "inst-1",
        input: { fields: { subject: "updated" }, dueDate: null },
      },
    ];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await bulkUpdateEntities(dbMock as any, TENANT, updates);

    expect(result.errors).toHaveLength(0);
    expect(result.updated).toHaveLength(1);
    expect(result.updated[0]?.dueDate).toBeNull();
    // Guard the independent fields-present update path against replacing its
    // explicit undefined check with a truthiness check.
    expect(mockUpdateSet).toHaveBeenCalledWith(
      expect.objectContaining({ dueDate: null }),
    );
    expect(dbMock.execute).toHaveBeenCalledTimes(1);
  });

  it("records ENTITY_NOT_FOUND error for unknown ids", async () => {
    mockSelectResult.mockReturnValue([]);

    const updates = [{ id: "ghost-id", input: { fields: { subject: "x" } } }];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await bulkUpdateEntities(dbMock as any, TENANT, updates);

    expect(result.updated).toHaveLength(0);
    expect(result.errors[0]?.code).toBe("ENTITY_NOT_FOUND");
    expect(result.errors[0]?.id).toBe("ghost-id");
  });

  it("records VALIDATION_ERROR for items with invalid fields", async () => {
    mockSelectResult.mockReturnValue([makeRow("inst-1")]);
    mockGetValidationSchema.mockResolvedValue(failingSchema());

    const updates = [{ id: "inst-1", input: { fields: { subject: "" } } }];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await bulkUpdateEntities(dbMock as any, TENANT, updates);

    expect(result.updated).toHaveLength(0);
    expect(result.errors[0]?.code).toBe("VALIDATION_ERROR");
  });

  it("processes items independently — valid items succeed even when others fail", async () => {
    // The existing-rows fetch is now one batched query (#196) — only inst-2
    // exists, so it's the only row the batch returns; ghost-id resolves to
    // ENTITY_NOT_FOUND via the resulting Map having no entry for it, not via
    // a separate per-item query.
    mockSelectResult
      .mockReturnValueOnce([makeRow("inst-2")]) // batched existing-rows fetch
      .mockReturnValueOnce([fakeEntityType]); // inst-2's loadEntityType call
    mockGetValidationSchema.mockResolvedValue(passingSchema());
    mockUpdateReturning.mockResolvedValue([makeRow("inst-2")]);

    const updates = [
      { id: "ghost-id", input: { fields: { subject: "x" } } },
      { id: "inst-2", input: { fields: { subject: "y" } } },
    ];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await bulkUpdateEntities(dbMock as any, TENANT, updates);

    expect(result.updated).toHaveLength(1);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]?.code).toBe("ENTITY_NOT_FOUND");
  });

  it("fetches all existing rows in a single batched query, not one per item (#196)", async () => {
    // The first select() call (issued synchronously before the per-item
    // Promise.all starts) is the batched existing-rows fetch; everything
    // after runs concurrently per item (loadEntityType/loadEntityFields),
    // so only the first call's shape is asserted precisely here — the
    // distinguishing signal of this fix is that it's an inArray query
    // covering both ids in one round trip, not two separate eq(id, ...)
    // round trips (the pre-fix N+1 shape).
    mockSelectResult.mockReturnValue([makeRow("inst-1"), makeRow("inst-2")]);
    mockGetValidationSchema.mockResolvedValue(passingSchema());
    mockUpdateReturning
      .mockResolvedValueOnce([makeRow("inst-1")])
      .mockResolvedValueOnce([makeRow("inst-2")]);

    const updates = [
      { id: "inst-1", input: { fields: { subject: "a" } } },
      { id: "inst-2", input: { fields: { subject: "b" } } },
    ];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await bulkUpdateEntities(dbMock as any, TENANT, updates);

    expect(result.updated).toHaveLength(2);
    expect(result.errors).toHaveLength(0);
    expect(inArray).toHaveBeenCalledWith(
      entityInstances.id,
      expect.arrayContaining(["inst-1", "inst-2"]),
    );
  });

  it("skips items containing reserved fields and records VALIDATION_ERROR while processing valid updates", async () => {
    mockSelectResult.mockReturnValue([makeRow("inst-1"), makeRow("inst-2")]);
    mockGetValidationSchema.mockResolvedValue(passingSchema());
    mockUpdateReturning.mockResolvedValue([makeRow("inst-2")]);

    const updates = [
      {
        id: "inst-1",
        input: {
          fields: { subject: "a", __accessUsers: { user1: { level: "read" } } },
        },
      },
      { id: "inst-2", input: { fields: { subject: "b" } } },
    ];

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await bulkUpdateEntities(dbMock as any, TENANT, updates);

    expect(result.updated).toHaveLength(1);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]?.id).toBe("inst-1");
    expect(result.errors[0]?.code).toBe("VALIDATION_ERROR");
  });
});

// ── bulkSetState ──────────────────────────────────────────────────────────────

describe("bulkSetState", () => {
  beforeEach(() => vi.clearAllMocks());

  it("batch-updates state and returns updated ids", async () => {
    mockSelectResult.mockReturnValue([{ id: "inst-1" }, { id: "inst-2" }]);
    mockUpdateReturning.mockResolvedValue([{ id: "inst-1" }, { id: "inst-2" }]);

    const items = [
      { id: "inst-1", state: "open" },
      { id: "inst-2", state: "open" },
    ];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await bulkSetState(dbMock as any, TENANT, items);

    expect(result.updatedIds).toHaveLength(2);
    expect(result.errors).toHaveLength(0);
    // one UPDATE for the shared "open" state
    expect(dbMock.update).toHaveBeenCalledTimes(1);
  });

  it("audits each state change as the person who made it, or as system without one", async () => {
    const hook = vi.fn().mockResolvedValue(undefined);
    registerEntityAuditHook(hook);
    mockSelectResult.mockReturnValue([makeRow("inst-1")]);
    mockUpdateReturning.mockResolvedValue([{ id: "inst-1" }]);

    const items = [{ id: "inst-1", state: "open" }];
    await bulkSetState(dbMock as never, TENANT, items, "user-1");
    await bulkSetState(dbMock as never, TENANT, items);
    _resetEntityAuditHook();

    expect(
      hook.mock.calls.map(([p]) => [p.action, p.actorId, p.actorType]),
    ).toEqual([
      ["transitioned", "user-1", "user"],
      ["transitioned", "system", "system"],
    ]);
  });

  it("issues one UPDATE per unique target state", async () => {
    mockSelectResult.mockReturnValue([
      { id: "inst-1" },
      { id: "inst-2" },
      { id: "inst-3" },
    ]);
    mockUpdateReturning
      .mockResolvedValueOnce([{ id: "inst-1" }])
      .mockResolvedValueOnce([{ id: "inst-2" }, { id: "inst-3" }]);

    const items = [
      { id: "inst-1", state: "closed" },
      { id: "inst-2", state: "open" },
      { id: "inst-3", state: "open" },
    ];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await bulkSetState(dbMock as any, TENANT, items);

    expect(result.updatedIds).toHaveLength(3);
    expect(dbMock.update).toHaveBeenCalledTimes(2);
  });

  it("records ENTITY_NOT_FOUND for ids not owned by the tenant", async () => {
    mockSelectResult.mockReturnValue([{ id: "inst-1" }]); // inst-2 not returned

    const items = [
      { id: "inst-1", state: "open" },
      { id: "inst-2", state: "open" },
    ];
    mockUpdateReturning.mockResolvedValue([{ id: "inst-1" }]);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await bulkSetState(dbMock as any, TENANT, items);

    expect(result.updatedIds).toHaveLength(1);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]?.id).toBe("inst-2");
    expect(result.errors[0]?.code).toBe("ENTITY_NOT_FOUND");
  });

  it("returns empty result for empty input without hitting the db", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await bulkSetState(dbMock as any, TENANT, []);
    expect(result.updatedIds).toHaveLength(0);
    expect(result.errors).toHaveLength(0);
    expect(dbMock.select).not.toHaveBeenCalled();
  });

  it("classifies state changes via classifyStateChange and records outcome/deciding (R5)", async () => {
    const wfRow = {
      id: "inst-1",
      entityTypeId: "et-1",
      currentState: "open",
      workflowId: "wf-1",
    };
    mockSelectResult
      .mockReturnValueOnce([wfRow]) // existing instances
      .mockReturnValueOnce([]) // childIds
      .mockReturnValueOnce([
        { workflowId: "wf-1", name: "open", isTerminal: false },
        { workflowId: "wf-1", name: "review", isTerminal: false },
      ]) // workflowStates
      .mockReturnValueOnce([]) // lockedWorkflowIds
      .mockReturnValueOnce([{ id: "state-review" }]) // lockStateForEntry
      .mockReturnValueOnce([
        {
          workflowId: "wf-1",
          fromState: "open",
          toState: "review",
          outcome: "approved",
        },
      ]); // workflowTransitions
    mockUpdateReturning.mockResolvedValue([{ id: "inst-1" }]);

    const classifier = vi.fn().mockReturnValue({
      deciding: true,
      outcome: "approved",
    });

    const result = await bulkSetState(
      dbMock as never,
      TENANT,
      [{ id: "inst-1", state: "review" }],
      "user-1",
      classifier,
    );

    expect(result.updatedIds).toEqual(["inst-1"]);
    expect(classifier).toHaveBeenCalledWith([{ outcome: "approved" }], false);
    expect(mockInsertValues).toHaveBeenCalledWith([
      expect.objectContaining({
        metadata: {
          type: "direct-set",
          deciding: true,
          outcome: "approved",
        },
      }),
    ]);
    expect(mockInsertValues).toHaveBeenCalledWith([
      expect.objectContaining({
        eventType: "workflow.transitioned",
        payload: expect.objectContaining({
          outcome: "approved",
        }),
      }),
    ]);
  });

  it("records deciding: false and no outcome when no transition joins fromState to a terminal state (G-3)", async () => {
    const wfRow = {
      id: "inst-1",
      entityTypeId: "et-1",
      currentState: "open",
      workflowId: "wf-1",
    };
    mockSelectResult
      .mockReturnValueOnce([wfRow]) // existing instances
      .mockReturnValueOnce([]) // childIds
      .mockReturnValueOnce([
        { workflowId: "wf-1", name: "open", isTerminal: false },
        { workflowId: "wf-1", name: "closed", isTerminal: true },
      ]) // workflowStates
      .mockReturnValueOnce([]) // lockedWorkflowIds
      .mockReturnValueOnce([{ id: "state-closed" }]) // lockStateForEntry
      .mockReturnValueOnce([]); // workflowTransitions (no edge open -> closed)
    mockUpdateReturning.mockResolvedValue([{ id: "inst-1" }]);

    const classifier = vi.fn().mockReturnValue({
      deciding: false,
      outcome: null,
    });

    const result = await bulkSetState(
      dbMock as never,
      TENANT,
      [{ id: "inst-1", state: "closed" }],
      "user-1",
      classifier,
    );

    expect(result.updatedIds).toEqual(["inst-1"]);
    expect(classifier).toHaveBeenCalledWith([], true);
    expect(mockInsertValues).toHaveBeenCalledWith([
      expect.objectContaining({
        metadata: {
          type: "direct-set",
          deciding: false,
        },
      }),
    ]);
    const outboxPayload = mockInsertValues.mock.calls.find(
      ([rows]) =>
        Array.isArray(rows) &&
        (rows[0] as { eventType?: string })?.eventType ===
          "workflow.transitioned",
    )?.[0]?.[0]?.payload as Record<string, unknown> | undefined;
    expect(outboxPayload).toBeDefined();
    expect("outcome" in (outboxPayload ?? {})).toBe(false);
  });
});
