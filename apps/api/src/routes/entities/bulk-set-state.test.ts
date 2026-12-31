import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { AuthContext } from "@platform/auth";
import type * as EntityEngine from "@platform/entity-engine";
import type { StateChangeClassifier } from "@platform/entity-engine";

const mockBulkSetState = vi.fn();

vi.mock("@platform/auth", () => ({
  requireAuth:
    () =>
    async (c: Context<{ Variables: { auth: AuthContext } }>, next: Next) => {
      c.set("auth", {
        tenantId: "t-1",
        userId: "u-1",
        roles: ["admin"],
        email: "admin@example.com",
      });
      await next();
    },
  requireRole: () => async (_c: Context, next: Next) => {
    await next();
  },
}));

vi.mock("@platform/db", () => ({
  withTenantContext: (_tenantId: string, fn: (tx: unknown) => unknown) =>
    fn({ __tx: true }),
}));

vi.mock("@platform/entity-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof EntityEngine>();
  return {
    ...actual,
    bulkSetState: (...args: unknown[]) => mockBulkSetState(...args),
  };
});

const { bulkSetStateHandler } = await import("./bulk-set-state.js");

function makeApp(): Hono {
  const app = new Hono();
  app.post("/entities/bulk/state", ...bulkSetStateHandler);
  return app;
}

describe("POST /entities/bulk/state", () => {
  beforeEach(() => vi.clearAllMocks());

  it("passes classifyStateChangeByTransitions to bulkSetState for R5 outcome classing", async () => {
    mockBulkSetState.mockResolvedValue({ updatedIds: [], errors: [] });
    const id = "11111111-1111-4111-8111-111111111111";

    const res = await makeApp().request("/entities/bulk/state", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ items: [{ id, state: "approved" }] }),
    });

    expect(res.status).toBe(200);
    expect(mockBulkSetState).toHaveBeenCalledTimes(1);
    const classifier = mockBulkSetState.mock.calls[0]?.[4] as
      | StateChangeClassifier
      | undefined;
    expect(typeof classifier).toBe("function");
    expect(classifier?.([{ outcome: "approved" }], false)).toEqual({
      deciding: true,
      outcome: "approved",
    });
    expect(
      classifier?.([{ outcome: "approved" }, { outcome: "rejected" }], true),
    ).toEqual({
      deciding: true,
      outcome: null,
    });
    expect(classifier?.([{ outcome: "completed" }], true)).toEqual({
      deciding: false,
      outcome: null,
    });
    expect(classifier?.([], true)).toEqual({
      deciding: false,
      outcome: null,
    });
  });
});
