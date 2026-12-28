import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { AuthContext } from "@platform/auth";
import type * as EntityEngine from "@platform/entity-engine";

// ── Mocks ─────────────────────────────────────────────────────────────────────

const mockCreateEntity = vi.fn();
const authRoles = vi.hoisted(() => ({ current: ["admin"] as string[] }));
const mockListUserIdsWithRole = vi.fn();
// Number of open withTenantContext callbacks, to assert Zitadel-backed work runs outside one.
const txDepth = vi.hoisted(() => ({ current: 0 }));
const mockEnsureUserRefsKnown = vi.fn().mockResolvedValue(undefined);

vi.mock("@platform/auth", () => ({
  requireAuth:
    () =>
    async (c: Context<{ Variables: { auth: AuthContext } }>, next: Next) => {
      c.set("auth", {
        tenantId: "t-aaa",
        userId: "u-bbb",
        roles: authRoles.current,
        email: "test@example.com",
        orgId: "org-ccc",
      });
      await next();
    },
  requireRole: () => async (_c: Context, next: Next) => {
    await next();
  },
}));

vi.mock("../../lib/zitadel-management.js", () => ({
  listUserIdsWithRole: (...args: unknown[]) => mockListUserIdsWithRole(...args),
}));

// ensureUserRefsKnown's own branching logic (org-membership lookup,
// tenant_users upsert, short-circuits) is covered in ensure-user-refs.test.ts -
// here we only need to confirm create.ts wires it in with the right args.
vi.mock("../../lib/ensure-user-refs.js", () => ({
  ensureUserRefsKnown: (...args: unknown[]) => mockEnsureUserRefsKnown(...args),
}));

const mockPostRemarkComment = vi.fn().mockResolvedValue(undefined);
// bindUploadedFiles is tested against the real database in
// tests/isolation/bind-uploaded-files.isolation.test.ts; here we only confirm the route calls it.
const mockBindUploadedFiles = vi.hoisted(() => vi.fn());
vi.mock("../../lib/bind-uploaded-files.js", () => ({
  bindUploadedFiles: (...args: unknown[]) => mockBindUploadedFiles(...args),
}));

vi.mock("../../lib/post-remark-comment.js", () => ({
  postRemarkComment: (...args: unknown[]) => mockPostRemarkComment(...args),
}));

const mockUpdateWhere = vi.fn().mockResolvedValue(undefined);
const mockUpdateSet = vi.fn(() => ({ where: mockUpdateWhere }));
const mockUpdate = vi.fn(() => ({ set: mockUpdateSet }));

// Controls what any tx.select()...limit(1) chain resolves to — used both for
// the pre-existing dbUser (actorName) lookup and the new teams lookup
// (docs/specs/team-assign-oncall-fallback.md R1). Default [] matches prior
// behavior (dbUser lookup finding nothing); tests that need a real team row
// set this before the request.
let mockSelectLimitResult: unknown[] = [];

const mockTx = {
  select: () => mockTx,
  from: () => mockTx,
  where: () => mockTx,
  limit: () => Promise.resolve(mockSelectLimitResult),
  update: mockUpdate,
};

vi.mock("@platform/db", () => ({
  db: {},
  tenantUsers: {},
  teams: { id: "id", tenantId: "tenant_id", deletedAt: "deleted_at" },
  files: {
    id: "id",
    tenantId: "tenant_id",
    uploadedBy: "uploaded_by",
    entityId: "entity_id",
  },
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
    createEntity: (...args: unknown[]) => mockCreateEntity(...args),
  };
});

const { createEntityHandler } = await import("./create.js");

// ── Test app ──────────────────────────────────────────────────────────────────

function makeApp() {
  const app = new Hono<{ Variables: { auth: AuthContext } }>();
  app.post("/", ...createEntityHandler);
  return app;
}

// ── Fixtures ──────────────────────────────────────────────────────────────────

const TYPE_ID = "00000000-0000-0000-0000-000000000001";

const fakeInstance = {
  id: "inst-1",
  entityTypeId: TYPE_ID,
  tenantId: "t-aaa",
  workflowId: null,
  currentState: "initial",
  fields: { subject: "hello" },
  createdBy: null,
  assignedTo: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  deletedAt: null,
};

function validBody(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    entityTypeId: TYPE_ID,
    fields: { subject: "hello" },
    // assignedTo/dueDate are mandatory (platform-wide invariant, see
    // SYNC-TO-CURRENT-FORMAT.md's "current format" definition) -- default
    // to a valid pair here so tests unrelated to these two fields don't all
    // need to supply them individually.
    assignedTo: "u-target",
    dueDate: "2026-01-01T00:00:00.000Z",
    remark: "default test remark",
    ...overrides,
  });
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("POST /entities", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListUserIdsWithRole.mockResolvedValue(new Set(["u-target"]));
    mockSelectLimitResult = [];
  });

  it("returns 400 when assignedTo is missing (mandatory field)", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        entityTypeId: TYPE_ID,
        fields: { subject: "hello" },
        dueDate: "2026-01-01T00:00:00.000Z",
      }),
    });

    expect(res.status).toBe(400);
    expect(mockCreateEntity).not.toHaveBeenCalled();
  });

  it("returns 400 when dueDate is missing (mandatory field)", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        entityTypeId: TYPE_ID,
        fields: { subject: "hello" },
        assignedTo: "u-target",
        remark: "a remark",
      }),
    });

    expect(res.status).toBe(400);
    expect(mockCreateEntity).not.toHaveBeenCalled();
  });

  it("returns 400 when remark is missing (mandatory field)", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        entityTypeId: TYPE_ID,
        fields: { subject: "hello" },
        assignedTo: "u-target",
        dueDate: "2026-01-01T00:00:00.000Z",
      }),
    });

    expect(res.status).toBe(400);
    expect(mockCreateEntity).not.toHaveBeenCalled();
  });

  it("returns 201 with the created instance on success", async () => {
    mockCreateEntity.mockResolvedValue(fakeInstance);

    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: validBody(),
    });

    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.data.id).toBe("inst-1");
    expect(mockCreateEntity).toHaveBeenCalledWith(
      expect.any(Object),
      "t-aaa",
      expect.objectContaining({ entityTypeId: TYPE_ID }),
    );
  });

  it("returns 400 when entityTypeId is not a valid UUID", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entityTypeId: "not-a-uuid", fields: {} }),
    });

    expect(res.status).toBe(400);
    expect(mockCreateEntity).not.toHaveBeenCalled();
  });

  it("returns 400 when fields is missing from the body", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entityTypeId: TYPE_ID }),
    });

    expect(res.status).toBe(400);
    expect(mockCreateEntity).not.toHaveBeenCalled();
  });

  it("returns 422 when the engine throws a ValidationError", async () => {
    const { ValidationError } = await import("@platform/entity-engine");
    mockCreateEntity.mockRejectedValue(
      new ValidationError([
        { field: "subject", code: "required", message: "Required" },
      ]),
    );

    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: validBody(),
    });

    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.error).toBe("VALIDATION_ERROR");
    expect(json.fields).toHaveLength(1);
  });

  it("returns 404 when the entity type does not exist", async () => {
    const { EntityError } = await import("@platform/entity-engine");
    mockCreateEntity.mockRejectedValue(
      new EntityError("ENTITY_TYPE_NOT_FOUND"),
    );

    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: validBody(),
    });

    expect(res.status).toBe(404);
  });

  it("ignores createdBy from body — always uses auth.userId (#229)", async () => {
    mockCreateEntity.mockResolvedValue(fakeInstance);

    await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: validBody({ createdBy: "attacker-user-id" }),
    });

    expect(mockCreateEntity).toHaveBeenCalledWith(
      expect.any(Object),
      "t-aaa",
      expect.objectContaining({ createdBy: "u-bbb" }),
    );
  });

  it("rejects body with createdBy field as unknown key — Zod strips it silently", async () => {
    mockCreateEntity.mockResolvedValue(fakeInstance);

    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: validBody({ createdBy: "any-value" }),
    });

    // Request still succeeds — createdBy is stripped by Zod, not rejected
    expect(res.status).toBe(201);
    expect(mockCreateEntity).toHaveBeenCalledWith(
      expect.any(Object),
      "t-aaa",
      expect.objectContaining({ createdBy: "u-bbb" }),
    );
  });
});

describe("POST /entities — assignedTo validation (R3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSelectLimitResult = [];
  });

  it("succeeds when assignedTo is a real tenant member holding the 'user' role", async () => {
    mockListUserIdsWithRole.mockResolvedValue(new Set(["u-target"]));
    mockCreateEntity.mockResolvedValue(fakeInstance);

    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: validBody({ assignedTo: "u-target" }),
    });

    expect(res.status).toBe(201);
    expect(mockListUserIdsWithRole).toHaveBeenCalledWith("org-ccc", "user");
    expect(mockCreateEntity).toHaveBeenCalled();
  });

  it("returns 422 when assignedTo does not exist / isn't a 'user'-role member", async () => {
    mockListUserIdsWithRole.mockResolvedValue(new Set(["some-other-user"]));

    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: validBody({ assignedTo: "u-nonexistent" }),
    });

    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.error).toBe("VALIDATION_ERROR");
    expect(json.fields.assignedTo).toBeDefined();
    expect(mockCreateEntity).not.toHaveBeenCalled();
  });

  it("returns 422 when assignedTo is an agent/admin account (not in the role='user' set)", async () => {
    // listUserIdsWithRole(orgId, "user") only ever returns role="user" ids —
    // an agent/admin id simply never appears in this set.
    mockListUserIdsWithRole.mockResolvedValue(new Set(["u-some-user"]));

    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: validBody({ assignedTo: "u-agent-account" }),
    });

    expect(res.status).toBe(422);
    expect(mockCreateEntity).not.toHaveBeenCalled();
  });

  it("returns 422 for a cross-tenant assignedTo id (not present in this org's role set)", async () => {
    mockListUserIdsWithRole.mockResolvedValue(new Set(["u-same-tenant"]));

    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: validBody({ assignedTo: "u-other-tenant-user" }),
    });

    expect(res.status).toBe(422);
    expect(mockCreateEntity).not.toHaveBeenCalled();
  });

  it("always calls listUserIdsWithRole — assignedTo can no longer be omitted", async () => {
    mockListUserIdsWithRole.mockResolvedValue(new Set(["u-target"]));
    mockCreateEntity.mockResolvedValue(fakeInstance);

    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: validBody(),
    });

    expect(res.status).toBe(201);
    expect(mockListUserIdsWithRole).toHaveBeenCalledWith("org-ccc", "user");
  });
});

describe("POST /entities — assignedTo/teamId exactly-one-of (docs/specs/team-assign-oncall-fallback.md R1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListUserIdsWithRole.mockResolvedValue(new Set(["u-target"]));
    mockSelectLimitResult = [];
  });

  // Zod schema-level failures (including the superRefine exactly-one-of
  // check) return 400 via lib/validator.ts's zValidator wrapper — same
  // status as every other CreateEntitySchema violation (assignedTo/dueDate/
  // remark missing, above). 422 is reserved for checks that run AFTER
  // schema validation (e.g. teamId not resolving to a real team, below).
  // Owner decision 2026-10-19: an unassigned ticket is allowed.
  it("creates an unassigned ticket when neither assignedTo nor teamId is set", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: validBody({ assignedTo: undefined }),
    });

    expect(res.status).toBe(201);
    expect(mockCreateEntity).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.not.objectContaining({ assignedTo: expect.anything() }),
    );
  });

  it("returns 400 when both assignedTo and teamId are set", async () => {
    mockSelectLimitResult = [{ id: "00000000-0000-0000-0000-000000000001" }];

    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: validBody({
        assignedTo: "u-target",
        teamId: "00000000-0000-0000-0000-000000000001",
      }),
    });

    expect(res.status).toBe(400);
    expect(mockCreateEntity).not.toHaveBeenCalled();
  });

  it("returns 422 when teamId doesn't resolve to a real team in this tenant", async () => {
    mockSelectLimitResult = [];

    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: validBody({
        assignedTo: undefined,
        teamId: "00000000-0000-0000-0000-0000000000ff",
      }),
    });

    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.fields.teamId).toBeDefined();
    expect(mockCreateEntity).not.toHaveBeenCalled();
  });

  // createEntity now stores teamId in fields.team_id itself, so it survives on entity types
  // with no team_id field (docs/specs/mandatory-ticket-fields.md B4).
  it("succeeds with teamId alone, handing it to the engine (not assignedTo)", async () => {
    mockSelectLimitResult = [{ id: "00000000-0000-0000-0000-000000000001" }];
    mockCreateEntity.mockResolvedValue(fakeInstance);

    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: validBody({
        assignedTo: undefined,
        teamId: "00000000-0000-0000-0000-000000000001",
        fields: { subject: "hello" },
      }),
    });

    expect(res.status).toBe(201);
    expect(mockCreateEntity).toHaveBeenCalledWith(
      expect.any(Object),
      "t-aaa",
      expect.objectContaining({
        fields: { subject: "hello" },
        teamId: "00000000-0000-0000-0000-000000000001",
      }),
    );
    expect(mockCreateEntity.mock.calls[0]?.[2]).not.toHaveProperty(
      "assignedTo",
    );
  });
});

describe("POST /entities — binding file/files custom-field uploads (#289 follow-up)", () => {
  const FILE_ID = "11111111-1111-1111-1111-111111111111";

  beforeEach(() => {
    vi.clearAllMocks();
    mockListUserIdsWithRole.mockResolvedValue(new Set(["u-target"]));
    mockCreateEntity.mockResolvedValue(fakeInstance);
    mockBindUploadedFiles.mockResolvedValue(undefined);
    mockSelectLimitResult = [];
  });

  it("binds the submitted fields to the new record, inside the create transaction", async () => {
    let depthAtCall = -1;
    mockBindUploadedFiles.mockImplementationOnce(() => {
      depthAtCall = txDepth.current;
      return Promise.resolve();
    });

    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: validBody({ fields: { amendment_letter: FILE_ID } }),
    });

    expect(res.status).toBe(201);
    expect(mockBindUploadedFiles).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        entityId: fakeInstance.id,
        entityTypeId: fakeInstance.entityTypeId,
        fields: { amendment_letter: FILE_ID },
      }),
    );
    expect(depthAtCall).toBeGreaterThan(0);
  });

  it("gives an error, not a created record, when the binding fails", async () => {
    mockBindUploadedFiles.mockRejectedValueOnce(new Error("db down"));

    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: validBody({ fields: { amendment_letter: FILE_ID } }),
    });

    expect(res.status).toBe(500);
  });
});

describe("POST /entities — wiring ensureUserRefsKnown (first-login-cache gap fix)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListUserIdsWithRole.mockResolvedValue(new Set(["u-target"]));
    mockCreateEntity.mockResolvedValue(fakeInstance);
    mockSelectLimitResult = [];
  });

  it("calls ensureUserRefsKnown before createEntity, with the entity type/fields/org", async () => {
    const order: string[] = [];
    let depthAtCall = -1;
    mockEnsureUserRefsKnown.mockImplementation(() => {
      depthAtCall = txDepth.current;
      order.push("ensureUserRefsKnown");
      return Promise.resolve();
    });
    mockCreateEntity.mockImplementation(() => {
      order.push("createEntity");
      return Promise.resolve(fakeInstance);
    });

    await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: validBody({ fields: { technical_reviewer: "u-reviewer" } }),
    });

    expect(mockEnsureUserRefsKnown).toHaveBeenCalledWith(
      "t-aaa",
      TYPE_ID,
      { technical_reviewer: "u-reviewer" },
      "org-ccc",
    );
    expect(order).toEqual(["ensureUserRefsKnown", "createEntity"]);
    expect(depthAtCall).toBe(0);
  });
});

describe("POST /entities — remark-as-first-comment warning contract (#1022)", () => {
  const fakeWorkflowInstance = {
    ...fakeInstance,
    workflowId: "wf-1",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockListUserIdsWithRole.mockResolvedValue(new Set(["u-target"]));
    mockCreateEntity.mockResolvedValue(fakeWorkflowInstance);
    mockPostRemarkComment.mockResolvedValue(undefined);
    mockSelectLimitResult = [];
  });

  it("still returns 201 but flags remark_comment_failed when posting the remark comment fails", async () => {
    mockPostRemarkComment.mockRejectedValue(new Error("comment store down"));
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: validBody({ remark: "Initial remark on create" }),
    });

    expect(res.status).toBe(201);
    const body = (await res.json()) as { data: unknown; warnings?: string[] };
    expect(body.warnings).toEqual(["remark_comment_failed"]);
  });

  it("returns no warnings when the remark comment posts successfully", async () => {
    mockPostRemarkComment.mockResolvedValue(undefined);
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: validBody({ remark: "Initial remark on create" }),
    });

    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).not.toHaveProperty("warnings");
  });
});

describe("POST /entities — source fields (integration contract, Option C)", () => {
  const sourceLinked = {
    ...fakeInstance,
    sourceSystem: "assetflow",
    externalRef: "AF-1",
    sourceUrl: "https://assetflow.example.com/af-1",
  };

  async function createAs(roles: string[]) {
    authRoles.current = roles;
    try {
      mockCreateEntity.mockResolvedValue(sourceLinked);
      return await makeApp().request("/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: validBody(),
      });
    } finally {
      authRoles.current = ["admin"];
    }
  }

  it("omits externalRef and sourceUrl for an agent", async () => {
    const res = await createAs(["agent"]);
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.data.id).toBe("inst-1");
    expect(json.data).not.toHaveProperty("externalRef");
    expect(json.data).not.toHaveProperty("sourceUrl");
  });

  it("returns externalRef and sourceUrl to an admin", async () => {
    const res = await createAs(["admin"]);
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.data.externalRef).toBe("AF-1");
    expect(json.data.sourceUrl).toBe("https://assetflow.example.com/af-1");
  });
});
