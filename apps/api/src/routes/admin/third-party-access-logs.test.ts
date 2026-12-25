import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { AuthContext } from "@platform/auth";

vi.mock("@platform/auth", () => ({
  requireAuth:
    () =>
    async (c: Context<{ Variables: { auth: AuthContext } }>, next: Next) => {
      c.set("auth", {
        tenantId: "t-1",
        userId: "u-admin",
        roles: ["admin"],
        email: "admin@example.com",
      });
      await next();
    },
  requireRole: () => async (_c: Context, next: Next) => {
    await next();
  },
}));

const mockQueryAuditLog = vi.fn();
vi.mock("@platform/audit", () => ({
  queryAuditLog: (...args: unknown[]) => mockQueryAuditLog(...args),
  classifyOutcome: (action: string) =>
    action.endsWith("_denied") ? "denied" : "allowed",
  classifyRequestKind: () => "read",
}));

const mockSelectResults: Array<unknown[]> = [];
vi.mock("@platform/db", () => {
  const tx = {
    select: () => ({
      from: () => ({
        where: async () => mockSelectResults.shift() ?? [],
      }),
    }),
  };
  return {
    apiKeys: {
      id: "id",
      tenantId: "tenant_id",
      applicationName: "application_name",
      serviceId: "service_id",
    },
    registeredServices: {
      id: "id",
      tenantId: "tenant_id",
      name: "name",
    },
    withTenantContext: (_tenantId: string, fn: (t: unknown) => unknown) =>
      fn(tx),
  };
});

import { getThirdPartyAccessLogsHandler } from "./third-party-access-logs.js";

const KEY_ID = "11111111-1111-4111-8111-111111111111";
const SVC_ID = "22222222-2222-4222-8222-222222222222";

function makeApp() {
  const app = new Hono<{ Variables: { auth: AuthContext } }>();
  app.get("/third-party-access-logs", ...getThirdPartyAccessLogsHandler);
  return app;
}

describe("GET /admin/third-party-access-logs — service actors (S4, #1473 PR 3)", () => {
  beforeEach(() => {
    mockQueryAuditLog.mockReset();
    mockSelectResults.length = 0;
  });

  it("queries both api_key and service actor types and resolves registered service names", async () => {
    mockQueryAuditLog.mockResolvedValue({
      entries: [
        {
          id: "log-1",
          createdAt: new Date("2026-12-24T10:00:00.000Z"),
          actorId: KEY_ID,
          actorType: "api_key",
          actingPersonId: "u-person",
          resourceType: "ticket",
          resourceId: "ticket-1",
          action: "ticket.viewed",
        },
        {
          id: "log-2",
          createdAt: new Date("2026-12-24T10:01:00.000Z"),
          actorId: `service:${SVC_ID}`,
          actorType: "service",
          actingPersonId: null,
          resourceType: "ticket",
          resourceId: "ticket-2",
          action: "ticket.viewed",
        },
      ],
      nextCursor: null,
    });
    mockSelectResults.push(
      [{ id: KEY_ID, applicationName: "Partner App" }],
      [{ id: SVC_ID, name: "AssetFlow Service" }],
    );

    const res = await makeApp().request("/third-party-access-logs");
    expect(res.status).toBe(200);
    expect(mockQueryAuditLog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        tenantId: "t-1",
        actorType: ["api_key", "service"],
      }),
    );
    const json = (await res.json()) as {
      data: Array<{ applicationName: string | null; applicationKeyId: string }>;
    };
    expect(json.data).toHaveLength(2);
    expect(json.data[0]?.applicationName).toBe("Partner App");
    expect(json.data[1]?.applicationName).toBe("AssetFlow Service");
  });

  it("reports the key id from metadata as applicationKeyId for a service row (#1473)", async () => {
    mockQueryAuditLog.mockResolvedValue({
      entries: [
        {
          id: "log-3",
          createdAt: new Date("2026-12-25T10:00:00.000Z"),
          actorId: `service:${SVC_ID}`,
          actorType: "service",
          actingPersonId: null,
          resourceType: "tenant",
          resourceId: "t-1",
          action: "workflow.listed",
          metadata: { apiKeyId: KEY_ID },
        },
      ],
      nextCursor: null,
    });
    mockSelectResults.push([{ id: SVC_ID, name: "AssetFlow Service" }]);

    const res = await makeApp().request("/third-party-access-logs");
    const json = (await res.json()) as {
      data: Array<{ applicationName: string | null; applicationKeyId: string }>;
    };
    expect(json.data[0]).toMatchObject({
      applicationName: "AssetFlow Service",
      applicationKeyId: KEY_ID,
    });
  });

  it("widens a key-id filter to the service those keys belong to (#1473)", async () => {
    mockQueryAuditLog.mockResolvedValue({ entries: [], nextCursor: null });
    mockSelectResults.push([{ serviceId: SVC_ID }]);

    const res = await makeApp().request(
      `/third-party-access-logs?application=${KEY_ID}`,
    );
    expect(res.status).toBe(200);
    expect(mockQueryAuditLog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ actorId: [KEY_ID, `service:${SVC_ID}`] }),
    );
  });

  it("keeps a key-id filter as sent when no key belongs to a service", async () => {
    mockQueryAuditLog.mockResolvedValue({ entries: [], nextCursor: null });
    mockSelectResults.push([]);

    await makeApp().request(`/third-party-access-logs?application=${KEY_ID}`);
    expect(mockQueryAuditLog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ actorId: [KEY_ID] }),
    );
  });
});
