import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { AuthContext } from "@platform/auth";
import type * as EntityEngine from "@platform/entity-engine";
import type * as WorkflowEngine from "@platform/workflow-engine";

// ── Mocks ─────────────────────────────────────────────────────────────────────

const mockUpdateEntity = vi.fn();
// Number of open withTenantContext callbacks, to assert Zitadel-backed work runs outside one.
const txDepth = vi.hoisted(() => ({ current: 0 }));
const mockEnsureUserRefsKnown = vi.fn().mockResolvedValue(undefined);

// ensureUserRefsKnown's own branching logic is covered in
// ensure-user-refs.test.ts - here we only need to confirm update.ts wires
// it in with the right args.
vi.mock("../../lib/ensure-user-refs.js", () => ({
  ensureUserRefsKnown: (...args: unknown[]) => mockEnsureUserRefsKnown(...args),
}));

// bindUploadedFiles is tested against the real database in
// tests/isolation/bind-uploaded-files.isolation.test.ts; here we only confirm the route calls it.
const mockBindUploadedFiles = vi.fn().mockResolvedValue(undefined);
vi.mock("../../lib/bind-uploaded-files.js", () => ({
  bindUploadedFiles: (...args: unknown[]) => mockBindUploadedFiles(...args),
}));

let currentAuth: AuthContext = {
  tenantId: "t-aaa",
  userId: "u-bbb",
  roles: ["admin"],
  email: "test@example.com",
};

vi.mock("@platform/auth", () => ({
  requireAuth:
    () =>
    async (c: Context<{ Variables: { auth: AuthContext } }>, next: Next) => {
      c.set("auth", currentAuth);
      await next();
    },
  requireRole: () => async (_c: Context, next: Next) => {
    await next();
  },
}));

// Row returned by the non-admin/agent ownership lookup in update.ts (only
// consulted when the auth role isn't admin/agent — most tests here run as
// admin and never touch this).
// Also doubles as the row returned by update.ts's entityTypeId lookup (used
// to call ensureUserRefsKnown) when running as admin/agent, since that path
// never consults the ownership fields — see the dedicated describe block
// below for why this dual use is safe.
let ownershipRow: {
  createdBy?: string | null;
  workflowId?: string | null;
  entityTypeId?: string;
} | null = null;

const mockTx = {
  select: () => mockTx,
  from: () => mockTx,
  where: () => mockTx,
  limit: () => Promise.resolve(ownershipRow ? [ownershipRow] : []),
};

const mockDb = {
  select: () => mockDb,
  from: () => mockDb,
  where: () => mockDb,
  limit: () => Promise.resolve([]),
};

vi.mock("@platform/db", () => ({
  db: mockDb,
  tenantUsers: {},
  entityInstances: {},
  withTenantContext: async (
    _tenantId: unknown,
    fn: (tx: unknown) => unknown,
  ) => {
    txDepth.current++;
    try {
      return await fn(mockTx);
    } finally {
      txDepth.current--;
    }
  },
}));

vi.mock("@platform/entity-engine", async (importOriginal) => {
  const real = await importOriginal<typeof EntityEngine>();
  return {
    ...real,
    updateEntity: (...args: unknown[]) => mockUpdateEntity(...args),
  };
});

vi.mock("@platform/workflow-engine", async (importOriginal) => {
  const real = await importOriginal<typeof WorkflowEngine>();
  return {
    ...real,
    getWorkflow: vi.fn(),
    isWorkflowAdmin: vi.fn(() => false),
  };
});

const { updateEntityHandler } = await import("./update.js");
const { getWorkflow } = await import("@platform/workflow-engine");

// ── Test app ──────────────────────────────────────────────────────────────────

function makeApp() {
  const app = new Hono<{ Variables: { auth: AuthContext } }>();
  app.patch("/:id", ...updateEntityHandler);
  return app;
}

// ── Fixtures ──────────────────────────────────────────────────────────────────

const INST_ID = "00000000-0000-0000-0000-000000000002";

function makeInstance(fields: Record<string, unknown> = {}) {
  return {
    id: INST_ID,
    entityTypeId: "00000000-0000-0000-0000-000000000001",
    tenantId: "t-aaa",
    workflowId: null,
    currentState: "open",
    fields,
    createdBy: null,
    assignedTo: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
  };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("PATCH /entities/:id", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentAuth = {
      tenantId: "t-aaa",
      userId: "u-bbb",
      roles: ["admin"],
      email: "test@example.com",
    };
    ownershipRow = null;
  });

  it("returns 200 with the updated instance when validation passes", async () => {
    mockUpdateEntity.mockResolvedValue(makeInstance({ subject: "updated" }));

    const res = await makeApp().request(`/${INST_ID}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fields: { subject: "updated" } }),
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.fields.subject).toBe("updated");
    expect(mockUpdateEntity).toHaveBeenCalledWith(
      expect.any(Object),
      "t-aaa",
      INST_ID,
      expect.objectContaining({ fields: { subject: "updated" } }),
    );
  });

  it("accepts an empty object (no-op update) without error", async () => {
    mockUpdateEntity.mockResolvedValue(makeInstance());

    const res = await makeApp().request(`/${INST_ID}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(200);
  });

  it("refuses more than 50 expectedRevs keys before the engine is called, and accepts 50 (#1338)", async () => {
    mockUpdateEntity.mockResolvedValue(makeInstance());
    const revs = (n: number): Record<string, number> =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`t${i}`, 0]));
    const send = (n: number): Promise<Response> =>
      makeApp().request(`/${INST_ID}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedRevs: revs(n) }),
      });

    expect((await send(50)).status).toBe(200);
    mockUpdateEntity.mockClear();
    const res = await send(51);
    expect(res.status).toBe(400);
    expect(mockUpdateEntity).not.toHaveBeenCalled();
  });

  it("returns 422 when the engine throws a ValidationError", async () => {
    const { ValidationError } = await import("@platform/entity-engine");
    mockUpdateEntity.mockRejectedValue(
      new ValidationError([
        { field: "subject", code: "too_big", message: "Too long" },
      ]),
    );

    const res = await makeApp().request(`/${INST_ID}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fields: { subject: "x".repeat(1000) } }),
    });

    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.error).toBe("VALIDATION_ERROR");
  });

  it("returns 404 when the entity does not exist", async () => {
    const { EntityError } = await import("@platform/entity-engine");
    mockUpdateEntity.mockRejectedValue(new EntityError("ENTITY_NOT_FOUND"));

    const res = await makeApp().request(`/${INST_ID}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fields: { subject: "x" } }),
    });

    expect(res.status).toBe(404);
  });

  it("allows setting assignedTo to null (unassign)", async () => {
    mockUpdateEntity.mockResolvedValue(makeInstance());

    const res = await makeApp().request(`/${INST_ID}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ assignedTo: null }),
    });

    expect(res.status).toBe(200);
    expect(mockUpdateEntity).toHaveBeenCalledWith(
      expect.any(Object),
      "t-aaa",
      INST_ID,
      expect.objectContaining({ assignedTo: null }),
    );
  });

  // docs/specs/mandatory-ticket-fields.md R5: a due date can be changed, never removed.
  it("refuses to clear the due date", async () => {
    const res = await makeApp().request(`/${INST_ID}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dueDate: null }),
    });

    expect(res.status).toBe(400);
    expect(mockUpdateEntity).not.toHaveBeenCalled();
  });

  it("returns 404, not 500, when the record's workflow was deleted before the workflow-admin check (#184)", async () => {
    const { WorkflowError } = await import("@platform/workflow-engine");
    currentAuth = {
      tenantId: "t-aaa",
      userId: "u-random",
      roles: ["user"],
      email: "random@example.com",
    };
    ownershipRow = {
      createdBy: null,
      workflowId: "wf-deleted",
    };
    vi.mocked(getWorkflow).mockRejectedValue(
      new WorkflowError("WORKFLOW_NOT_FOUND", { workflowId: "wf-deleted" }),
    );

    const res = await makeApp().request(`/${INST_ID}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fields: { subject: "x" } }),
    });

    expect(res.status).toBe(404);
    expect(mockUpdateEntity).not.toHaveBeenCalled();
  });

  describe("non-admin/agent access — state/dueDate/assignedTo/fields locked to creator (not plain assignee)", () => {
    beforeEach(() => {
      currentAuth = {
        tenantId: "t-aaa",
        userId: "u-random",
        roles: ["user"],
        email: "random@example.com",
      };
    });

    it("returns 404 for a user who is only the assignee, not the creator or a workflow admin", async () => {
      ownershipRow = { createdBy: "someone-else", workflowId: null };

      const res = await makeApp().request(`/${INST_ID}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dueDate: "2026-06-01T00:00:00.000Z" }),
      });

      expect(res.status).toBe(404);
      expect(mockUpdateEntity).not.toHaveBeenCalled();
    });

    it("allows the record's creator to update dueDate/assignedTo/currentState/fields", async () => {
      ownershipRow = { createdBy: "u-random", workflowId: null };
      mockUpdateEntity.mockResolvedValue(makeInstance());

      const res = await makeApp().request(`/${INST_ID}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dueDate: "2026-06-01T00:00:00.000Z" }),
      });

      expect(res.status).toBe(200);
      expect(mockUpdateEntity).toHaveBeenCalledWith(
        expect.any(Object),
        "t-aaa",
        INST_ID,
        expect.objectContaining({ dueDate: "2026-06-01T00:00:00.000Z" }),
      );
    });

    it("allows a workflow admin (createdBy/assignedTo on the workflow) even when not the record's creator", async () => {
      ownershipRow = { createdBy: "someone-else", workflowId: "wf-1" };
      vi.mocked(getWorkflow).mockResolvedValue({} as never);
      const { isWorkflowAdmin } = await import("@platform/workflow-engine");
      vi.mocked(isWorkflowAdmin).mockReturnValueOnce(true);
      mockUpdateEntity.mockResolvedValue(makeInstance());

      const res = await makeApp().request(`/${INST_ID}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dueDate: "2026-06-01T00:00:00.000Z" }),
      });

      expect(res.status).toBe(200);
    });
  });
});

describe("PATCH /entities/:id — wiring ensureUserRefsKnown (first-login-cache gap fix)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentAuth = {
      tenantId: "t-aaa",
      userId: "u-bbb",
      roles: ["admin"],
      email: "test@example.com",
      orgId: "org-ccc",
    };
    ownershipRow = null;
  });

  it("calls ensureUserRefsKnown before updateEntity when fields are provided", async () => {
    // Admin role skips the (unrelated) ownership-check consumer of
    // ownershipRow, leaving update.ts's own entityTypeId lookup as the sole
    // consumer of mockTx.limit() for this request - see the field's comment.
    ownershipRow = { entityTypeId: "type-x" };
    const order: string[] = [];
    let depthAtCall = -1;
    mockEnsureUserRefsKnown.mockImplementation(() => {
      depthAtCall = txDepth.current;
      order.push("ensureUserRefsKnown");
      return Promise.resolve();
    });
    mockUpdateEntity.mockImplementation(() => {
      order.push("updateEntity");
      return Promise.resolve(
        makeInstance({ technical_reviewer: "u-reviewer" }),
      );
    });

    await makeApp().request(`/${INST_ID}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fields: { technical_reviewer: "u-reviewer" } }),
    });

    expect(mockEnsureUserRefsKnown).toHaveBeenCalledWith(
      "t-aaa",
      "type-x",
      { technical_reviewer: "u-reviewer" },
      "org-ccc",
    );
    expect(order).toEqual(["ensureUserRefsKnown", "updateEntity"]);
    expect(depthAtCall).toBe(0);
  });

  it("does not call ensureUserRefsKnown when the update has no fields", async () => {
    ownershipRow = { entityTypeId: "type-x" };
    mockUpdateEntity.mockResolvedValue(makeInstance());

    await makeApp().request(`/${INST_ID}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dueDate: "2026-06-01T00:00:00.000Z" }),
    });

    expect(mockEnsureUserRefsKnown).not.toHaveBeenCalled();
  });
});

describe("PATCH /entities/:id — binding uploaded files (ADR-033 Decision 4)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentAuth = {
      tenantId: "t-aaa",
      userId: "u-bbb",
      roles: ["admin"],
      email: "test@example.com",
    };
    ownershipRow = { entityTypeId: "type-x" };
  });

  it("binds the caller's uploads named in the fields, in the update's own transaction", async () => {
    const fileId = "11111111-1111-4111-8111-111111111111";
    mockUpdateEntity.mockResolvedValue(makeInstance({ evidence: fileId }));

    await makeApp().request(`/${INST_ID}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fields: { evidence: fileId } }),
    });

    expect(mockBindUploadedFiles).toHaveBeenCalledWith(expect.anything(), {
      tenantId: "t-aaa",
      userId: "u-bbb",
      entityId: INST_ID,
      entityTypeId: "00000000-0000-0000-0000-000000000001",
      fields: { evidence: fileId },
    });
  });

  it("binds nothing when the update is refused", async () => {
    const { EntityError } = await import("@platform/entity-engine");
    mockUpdateEntity.mockRejectedValue(
      new EntityError("ENTITY_NOT_FOUND", { instanceId: INST_ID }),
    );

    const res = await makeApp().request(`/${INST_ID}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fields: { evidence: "11111111-1111-4111-8111-111111111111" },
      }),
    });

    expect(res.status).toBe(404);
    expect(mockBindUploadedFiles).not.toHaveBeenCalled();
  });
});
