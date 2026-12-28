import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { AuthContext } from "@platform/auth";

// ── Hoisted mutable auth fixture ──────────────────────────────────────────────

const { mockAuth } = vi.hoisted(() => ({
  mockAuth: {
    tenantId: "t-aaa",
    userId: "u-bbb",
    roles: ["agent"] as string[],
    email: "test@example.com",
  },
}));

// ── Mocks ─────────────────────────────────────────────────────────────────────

vi.mock("@platform/auth", () => ({
  requireAuth:
    () =>
    async (c: Context<{ Variables: { auth: AuthContext } }>, next: Next) => {
      c.set("auth", mockAuth as AuthContext);
      await next();
    },
  requireRole:
    (..._roles: string[]) =>
    async (_c: Context, next: Next) => {
      await next();
    },
}));

const mockBulkCreateEntities = vi.fn();
vi.mock("@platform/entity-engine", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  bulkCreateEntities: (...args: unknown[]) => mockBulkCreateEntities(...args),
  BULK_MAX_ITEMS: 100,
}));

// bindUploadedFiles is tested against the real database in
// tests/isolation/bind-uploaded-files.isolation.test.ts; here only the wiring is checked.
const mockBindUploadedFiles = vi.fn();
vi.mock("../../lib/bind-uploaded-files.js", () => ({
  bindUploadedFiles: (...args: unknown[]) => mockBindUploadedFiles(...args),
}));

vi.mock("@platform/db", () => ({
  withTenantContext: (_tenantId: unknown, fn: (tx: unknown) => unknown) =>
    fn({}),
}));

vi.mock("../../lib/handle-entity-error.js", () => ({
  handleEntityError: (_c: unknown, err: unknown) => {
    throw err;
  },
}));

const { bulkCreateHandler } = await import("./bulk-create.js");

// ── Test app ──────────────────────────────────────────────────────────────────

function makeApp() {
  const app = new Hono<{ Variables: { auth: AuthContext } }>();
  app.post("/", ...bulkCreateHandler);
  return app;
}

const VALID_ITEM = {
  entityTypeId: "11111111-1111-1111-1111-111111111111",
  fields: { title: "test" },
};

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("POST /entities/bulk — createdBy injection (#229)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBulkCreateEntities.mockResolvedValue({
      created: [
        { id: "e-1", entityTypeId: VALID_ITEM.entityTypeId },
        { id: "e-2", entityTypeId: VALID_ITEM.entityTypeId },
      ],
      errors: [],
    });
    mockBindUploadedFiles.mockResolvedValue(undefined);
  });

  it("returns 201 with bulk result", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: [VALID_ITEM] }),
    });
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.data).toBeDefined();
  });

  it("injects auth userId as createdBy — ignores any createdBy in request body", async () => {
    await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        items: [
          {
            ...VALID_ITEM,
            createdBy: "attacker-id",
          },
        ],
      }),
    });

    expect(mockBulkCreateEntities).toHaveBeenCalledOnce();
    const calledItems = mockBulkCreateEntities.mock.calls[0][2];
    expect(calledItems[0].createdBy).toBe("u-bbb");
    expect(calledItems[0].createdBy).not.toBe("attacker-id");
  });

  it("sets createdBy from auth on every item in the batch", async () => {
    await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        items: [VALID_ITEM, VALID_ITEM, VALID_ITEM],
      }),
    });

    const calledItems = mockBulkCreateEntities.mock.calls[0][2];
    expect(calledItems).toHaveLength(3);
    for (const item of calledItems) {
      expect(item.createdBy).toBe("u-bbb");
    }
  });

  it("passes tenantId from auth to bulkCreateEntities", async () => {
    await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: [VALID_ITEM] }),
    });

    expect(mockBulkCreateEntities).toHaveBeenCalledWith(
      expect.anything(),
      "t-aaa",
      expect.any(Array),
    );
  });

  // docs/specs/mandatory-ticket-fields.md R4: bulk create carries the mandatory values the
  // engine checks (and, before this, never wrote the remark at all).
  it("passes due date, remark, severity and team through to the engine", async () => {
    const item = {
      ...VALID_ITEM,
      teamId: "22222222-2222-4222-8222-222222222222",
      dueDate: "2030-01-01T10:00:00.000Z",
      remark: "Imported from the legacy desk",
      severity: "high",
    };
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: [item] }),
    });
    expect(res.status).toBe(201);
    expect(mockBulkCreateEntities).toHaveBeenCalledWith(
      expect.anything(),
      "t-aaa",
      [expect.objectContaining({ ...item, createdBy: "u-bbb" })],
    );
  });

  it("rejects an unknown severity", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: [{ ...VALID_ITEM, severity: "urgent" }] }),
    });
    expect(res.status).toBe(400);
  });

  it("binds each created record's own uploads, skipping an item the engine rejected", async () => {
    const itemFor = (title: string, doc: string) => ({
      entityTypeId: VALID_ITEM.entityTypeId,
      fields: { title, contract: doc },
    });
    // Item 1 fails validation, so the two created rows belong to items 0 and 2.
    mockBulkCreateEntities.mockResolvedValue({
      created: [
        { id: "e-a", entityTypeId: VALID_ITEM.entityTypeId },
        { id: "e-c", entityTypeId: VALID_ITEM.entityTypeId },
      ],
      errors: [{ index: 1, fields: [] }],
    });
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        items: [
          itemFor("a", "file-a"),
          itemFor("b", "file-b"),
          itemFor("c", "file-c"),
        ],
      }),
    });
    expect(res.status).toBe(201);
    expect(mockBindUploadedFiles).toHaveBeenCalledTimes(2);
    expect(mockBindUploadedFiles).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      expect.objectContaining({
        tenantId: "t-aaa",
        userId: "u-bbb",
        entityId: "e-a",
        fields: { title: "a", contract: "file-a" },
      }),
    );
    expect(mockBindUploadedFiles).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      expect.objectContaining({
        entityId: "e-c",
        fields: { title: "c", contract: "file-c" },
      }),
    );
  });

  it("binds nothing when no item was created", async () => {
    mockBulkCreateEntities.mockResolvedValue({
      created: [],
      errors: [{ index: 0, fields: [] }],
    });
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: [VALID_ITEM] }),
    });
    expect(res.status).toBe(201);
    expect(mockBindUploadedFiles).not.toHaveBeenCalled();
  });

  it("returns 400 for an empty items array", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: [] }),
    });
    expect(res.status).toBe(400);
    expect(mockBulkCreateEntities).not.toHaveBeenCalled();
  });
});

describe("POST /entities/bulk — source fields (integration contract, Option C)", () => {
  const sourceLinked = {
    id: "inst-1",
    entityTypeId: VALID_ITEM.entityTypeId,
    sourceSystem: "assetflow",
    externalRef: "AF-3",
    sourceUrl: "https://assetflow.example.com/af-3",
  };

  async function createAs(roles: string[]) {
    const previous = mockAuth.roles;
    mockAuth.roles = roles;
    try {
      mockBulkCreateEntities.mockResolvedValue({
        created: [sourceLinked],
        errors: [],
      });
      const res = await makeApp().request("/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: [VALID_ITEM] }),
      });
      expect(res.status).toBe(201);
      return (
        (await res.json()) as {
          data: { created: Record<string, unknown>[] };
        }
      ).data.created;
    } finally {
      mockAuth.roles = previous;
    }
  }

  it("omits externalRef and sourceUrl for an agent", async () => {
    const [row] = await createAs(["agent"]);
    expect(row?.id).toBe("inst-1");
    expect(row).not.toHaveProperty("externalRef");
    expect(row).not.toHaveProperty("sourceUrl");
  });

  it("returns externalRef and sourceUrl to an admin", async () => {
    const [row] = await createAs(["admin"]);
    expect(row?.externalRef).toBe("AF-3");
    expect(row?.sourceUrl).toBe("https://assetflow.example.com/af-3");
  });
});
