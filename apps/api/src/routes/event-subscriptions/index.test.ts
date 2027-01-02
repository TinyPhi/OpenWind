import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { AuthContext } from "@platform/auth";
import { EncryptionNotConfiguredError } from "@platform/secrets";
import { handleError } from "../../middleware/error-handler.js";

const mockAuth: AuthContext = {
  userId: "admin-user-1",
  tenantId: "00000000-0000-4000-8000-000000000001",
  roles: ["admin"],
  email: "admin@example.com",
};

vi.mock("@platform/auth", () => ({
  requireAuth:
    () =>
    async (
      c: { set: (k: string, v: unknown) => void },
      next: () => Promise<void>,
    ) => {
      c.set("auth", mockAuth);
      await next();
    },
  requireRole:
    (...roles: string[]) =>
    async (
      c: {
        get: (k: string) => AuthContext;
        json: (b: unknown, s: number) => Response;
      },
      next: () => Promise<void>,
    ) => {
      const auth = c.get("auth");
      if (!roles.some((r) => auth.roles.includes(r))) {
        return c.json({ error: "FORBIDDEN", message: "Forbidden" }, 403);
      }
      await next();
    },
}));

const mockService = {
  createAdminSubscription: vi.fn(),
  listAdminSubscriptions: vi.fn(),
  getAdminSubscription: vi.fn(),
  updateAdminSubscription: vi.fn(),
  approveSubscription: vi.fn(),
  disableSubscription: vi.fn(),
  enableSubscription: vi.fn(),
  rotateSubscriptionSecret: vi.fn(),
  deleteSubscription: vi.fn(),
  enqueueTestDelivery: vi.fn(),
  listSubscriptionDeliveries: vi.fn(),
};

vi.mock("../../services/event-subscriptions/service.js", async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    "../../services/event-subscriptions/service.js",
  );
  return {
    ...actual,
    ...mockService,
  };
});

const { eventSubscriptionsRouter } = await import("./index.js");
const { EventSubscriptionError } =
  await import("../../services/event-subscriptions/service.js");

function createTestApp() {
  const app = new Hono();
  app.onError(handleError);
  app.route("/event-subscriptions", eventSubscriptionsRouter);
  return app;
}

describe("event-subscriptions admin routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuth.roles = ["admin"];
  });

  it("rejects non-admin callers with 403", async () => {
    mockAuth.roles = ["agent"];
    const app = createTestApp();
    const res = await app.request("/event-subscriptions");
    expect(res.status).toBe(403);
  });

  it("creates a subscription and returns the secret once (201)", async () => {
    mockService.createAdminSubscription.mockResolvedValue({
      subscription: {
        id: "11111111-1111-4111-8111-111111111111",
        tenantId: mockAuth.tenantId,
        registeredServiceId: null,
        url: "https://hooks.example.com/events",
        eventTypes: ["work_item.created"],
        workflowIds: null,
        deletedWorkflowIds: [],
        contractVersion: 1,
        status: "active",
        statusReason: null,
        statusChangedAt: null,
        statusChangedBy: null,
        approvedBy: mockAuth.userId,
        approvedAt: "2026-12-31T00:00:00.000Z",
        createdBy: mockAuth.userId,
        createdAt: "2026-12-31T00:00:00.000Z",
        updatedAt: "2026-12-31T00:00:00.000Z",
      },
      secret: "raw-signing-secret",
    });

    const app = createTestApp();
    const res = await app.request("/event-subscriptions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: "https://hooks.example.com/events",
        eventTypes: ["work_item.created"],
      }),
    });

    expect(res.status).toBe(201);
    const body = (await res.json()) as { data: { secret: string } };
    expect(body.data.secret).toBe("raw-signing-secret");
  });

  it("answers 409 on create when the server cannot encrypt the signing secret (#1796)", async () => {
    mockService.createAdminSubscription.mockRejectedValue(
      new EncryptionNotConfiguredError(),
    );
    const app = createTestApp();
    const res = await app.request("/event-subscriptions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: "https://hooks.example.com/events",
        eventTypes: ["work_item.created"],
      }),
    });

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: "ENCRYPTION_NOT_CONFIGURED",
    });
  });

  it("maps SUBSCRIPTION_URL_BLOCKED to 422 without leaking details", async () => {
    mockService.createAdminSubscription.mockRejectedValue(
      new EventSubscriptionError(
        "SUBSCRIPTION_URL_BLOCKED",
        "Subscription URL is not allowed",
      ),
    );
    const app = createTestApp();
    const res = await app.request("/event-subscriptions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: "https://127.0.0.1/events",
        eventTypes: ["work_item.created"],
      }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string; message: string };
    expect(body.error).toBe("SUBSCRIPTION_URL_BLOCKED");
    expect(body.message).not.toContain("127.0.0.1");
  });

  it("maps TEST_RATE_LIMITED to 429 on /test", async () => {
    mockService.enqueueTestDelivery.mockRejectedValue(
      new EventSubscriptionError(
        "TEST_RATE_LIMITED",
        "Test delivery rate limit exceeded (max 5 per hour)",
      ),
    );
    const app = createTestApp();
    const res = await app.request(
      "/event-subscriptions/11111111-1111-4111-8111-111111111111/test",
      { method: "POST" },
    );
    expect(res.status).toBe(429);
  });

  it("lists deliveries without returning data or raw error text", async () => {
    mockService.listSubscriptionDeliveries.mockResolvedValue([
      {
        id: "del-row-1",
        deliveryId: "del-1",
        eventType: "work_item.created",
        workItemId: null,
        sequence: 1,
        occurredAt: "2026-12-31T00:00:00.000Z",
        status: "failed",
        deliveredAt: null,
        createdAt: "2026-12-31T00:00:00.000Z",
        attempts: [
          {
            attemptNumber: 1,
            status: "failed",
            httpStatus: 502,
            latencyMs: 120,
            errorCategory: "http_status",
            nextRetryAt: "2026-12-31T00:00:45.000Z",
            createdAt: "2026-12-31T00:00:00.000Z",
          },
        ],
      },
    ]);
    const app = createTestApp();
    const res = await app.request(
      "/event-subscriptions/11111111-1111-4111-8111-111111111111/deliveries",
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: Array<Record<string, unknown>>;
    };
    expect(body.data[0]).not.toHaveProperty("data");
  });

  it("passes expectedUrl/expectedUpdatedAt on /approve and maps SUBSCRIPTION_APPROVAL_STALE to 409 (G-3)", async () => {
    mockService.approveSubscription.mockRejectedValue(
      new EventSubscriptionError(
        "SUBSCRIPTION_APPROVAL_STALE",
        "Subscription URL changed before approval",
      ),
    );
    const app = createTestApp();
    const res = await app.request(
      "/event-subscriptions/11111111-1111-4111-8111-111111111111/approve",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedUrl: "https://hooks.example.com/old",
          expectedUpdatedAt: "2027-01-01T10:00:00.000Z",
        }),
      },
    );
    expect(res.status).toBe(409);
    expect(mockService.approveSubscription).toHaveBeenCalledWith(
      mockAuth.tenantId,
      "11111111-1111-4111-8111-111111111111",
      mockAuth.userId,
      {
        expectedUrl: "https://hooks.example.com/old",
        expectedUpdatedAt: "2027-01-01T10:00:00.000Z",
      },
    );
  });

  it.each([
    ["no body", undefined],
    ["an empty body", "{}"],
    [
      "only the URL",
      JSON.stringify({ expectedUrl: "https://hooks.example.com/old" }),
    ],
  ])("rejects /approve with %s (#1817)", async (_what, body) => {
    mockService.approveSubscription.mockClear();
    const res = await createTestApp().request(
      "/event-subscriptions/11111111-1111-4111-8111-111111111111/approve",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body }),
      },
    );
    expect(res.status).toBe(400);
    expect(mockService.approveSubscription).not.toHaveBeenCalled();
  });

  it("maps SUBSCRIPTION_PENDING_APPROVAL to 409 on /enable (G-4)", async () => {
    mockService.enableSubscription.mockRejectedValue(
      new EventSubscriptionError(
        "SUBSCRIPTION_PENDING_APPROVAL",
        "Pending subscriptions must be approved before enabling",
      ),
    );
    const app = createTestApp();
    const res = await app.request(
      "/event-subscriptions/11111111-1111-4111-8111-111111111111/enable",
      { method: "POST" },
    );
    expect(res.status).toBe(409);
  });
});
