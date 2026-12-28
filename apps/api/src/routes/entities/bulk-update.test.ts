import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { AuthContext } from "@platform/auth";

vi.mock("@platform/auth", () => ({
  requireAuth:
    () =>
    async (c: Context<{ Variables: { auth: AuthContext } }>, next: Next) => {
      c.set("auth", {
        tenantId: "t-aaa",
        userId: "u-bbb",
        roles: ["agent"],
      } as unknown as AuthContext); // only what the handler reads
      await next();
    },
  requireRole: () => async (_c: Context, next: Next) => {
    await next();
  },
}));

const mockBulkUpdateEntities = vi.fn();
vi.mock("@platform/entity-engine", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  bulkUpdateEntities: (...args: unknown[]) => mockBulkUpdateEntities(...args),
}));

vi.mock("../../lib/bind-uploaded-files.js", () => ({
  bindUploadedFiles: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@platform/db", () => ({
  withTenantContext: (_tenantId: unknown, fn: (tx: unknown) => unknown) =>
    fn({}),
}));

const { bulkUpdateHandler } = await import("./bulk-update.js");

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  vi.clearAllMocks();
  mockBulkUpdateEntities.mockResolvedValue({ updated: [], errors: [] });
});

describe("PATCH /entities/bulk", () => {
  it("names the caller on every item, and ignores an actor sent in the body", async () => {
    const app = new Hono<{ Variables: { auth: AuthContext } }>();
    app.patch("/", ...bulkUpdateHandler);
    const res = await app.request("/", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        items: [
          { id: A, assignedTo: "u-ccc", actorId: "u-someone-else" },
          { id: B, fields: { title: "new" } },
        ],
      }),
    });

    expect(res.status).toBe(200);
    const [, tenantId, updates] = mockBulkUpdateEntities.mock.calls[0] ?? [];
    expect(tenantId).toBe("t-aaa");
    expect(updates).toEqual([
      {
        id: A,
        input: { assignedTo: "u-ccc", actorId: "u-bbb", actorType: "user" },
      },
      {
        id: B,
        input: {
          fields: { title: "new" },
          actorId: "u-bbb",
          actorType: "user",
        },
      },
    ]);
  });
});
