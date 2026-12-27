import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { AuthContext } from "@platform/auth";

let currentAuth: AuthContext = {
  userId: "user-admin",
  tenantId: "11111111-1111-4111-8111-111111111111",
  roles: ["admin"],
  email: "admin@example.com",
  displayName: "Admin",
};

const mockListServicePermitted = vi.fn();

vi.mock("@platform/auth", () => ({
  requireAuth:
    () =>
    async (
      c: { set: (k: string, v: unknown) => void },
      next: () => Promise<void>,
    ) => {
      c.set("auth", currentAuth);
      await next();
    },
  requireRole:
    (role: string) =>
    async (
      c: {
        get: (k: string) => AuthContext;
        json: (b: unknown, s: number) => Response;
      },
      next: () => Promise<void>,
    ) => {
      if (!c.get("auth").roles.includes(role)) {
        return c.json({ error: "FORBIDDEN" }, 403);
      }
      await next();
    },
}));

vi.mock("@platform/db", () => ({
  withTenantContext: (
    _tenantId: string,
    fn: (tx: unknown) => Promise<unknown>,
  ) => fn({}),
}));

vi.mock("@platform/workflow-engine", () => ({
  listServicePermittedTransitions: (...args: unknown[]) =>
    mockListServicePermitted(...args),
}));

import { listServicePermittedTransitionsHandler } from "./list-service-permitted.js";

function makeApp() {
  const app = new Hono();
  app.get(
    "/workflows/service-permitted-transitions",
    ...listServicePermittedTransitionsHandler,
  );
  return app;
}

describe("GET /workflows/service-permitted-transitions (#1607 / R6)", () => {
  beforeEach(() => {
    mockListServicePermitted.mockReset();
    currentAuth = {
      userId: "user-admin",
      tenantId: "11111111-1111-4111-8111-111111111111",
      roles: ["admin"],
      email: "admin@example.com",
      displayName: "Admin",
    };
  });

  it("returns the tenant's flagged and cleared transitions for an admin", async () => {
    mockListServicePermitted.mockResolvedValueOnce([
      {
        id: "t-1",
        workflowId: "wf-1",
        workflowName: "Review",
        fromState: "open",
        toState: "legal",
        label: "Send to legal",
        outcome: null,
        deciding: false,
        servicePermitted: true,
        servicePermittedClearedAt: null,
        servicePermittedClearedBy: null,
      },
    ]);

    const app = makeApp();
    const res = await app.request("/workflows/service-permitted-transitions");
    expect(res.status).toBe(200);
    expect(mockListServicePermitted).toHaveBeenCalledWith(
      expect.anything(),
      currentAuth.tenantId,
    );
    const body = (await res.json()) as { data: unknown[] };
    expect(body.data).toHaveLength(1);
  });

  it("refuses non-admin callers with 403", async () => {
    currentAuth = { ...currentAuth, roles: ["agent"] };
    const app = makeApp();
    const res = await app.request("/workflows/service-permitted-transitions");
    expect(res.status).toBe(403);
    expect(mockListServicePermitted).not.toHaveBeenCalled();
  });
});
