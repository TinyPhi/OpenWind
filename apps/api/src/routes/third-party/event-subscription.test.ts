import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { AuthContext, ActingPersonContext } from "@platform/auth";
import { handleError } from "../../middleware/error-handler.js";

const mockAuth: AuthContext = {
  userId: "apikey:key-1",
  tenantId: "00000000-0000-4000-8000-000000000001",
  roles: ["entity:ticket:read"],
  email: "",
};

const mockActingPerson: ActingPersonContext = {
  userId: "service:svc-1",
  email: "",
  roles: [],
  isService: true,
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
  requireActingPerson:
    () =>
    async (
      c: { set: (k: string, v: unknown) => void },
      next: () => Promise<void>,
    ) => {
      c.set("actingPerson", mockActingPerson);
      await next();
    },
}));

vi.mock("./require-ticket-scope.js", () => ({
  requireTicketScope: () => async (_c: unknown, next: () => Promise<void>) => {
    await next();
  },
}));

const mockService = {
  upsertServiceSubscription: vi.fn(),
  getServiceSubscription: vi.fn(),
  deleteSubscription: vi.fn(),
  rotateSubscriptionSecret: vi.fn(),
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

const { thirdPartyRouter } = await import("./index.js");
const { EventSubscriptionError } =
  await import("../../services/event-subscriptions/service.js");

function createTestApp() {
  const app = new Hono();
  app.onError(handleError);
  app.route("/api/v1", thirdPartyRouter);
  return app;
}

describe("third-party /api/v1/event-subscription routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockActingPerson.isService = true;
    mockActingPerson.userId = "service:svc-1";
  });

  it("rejects partner keys acting with a person (403)", async () => {
    mockActingPerson.isService = false;
    mockActingPerson.userId = "human-1";

    const app = createTestApp();
    const res = await app.request("/api/v1/event-subscription", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: "https://partner.example.com/events",
        eventTypes: ["work_item.created"],
      }),
    });
    expect(res.status).toBe(403);
  });

  it("creates a service subscription in pending_approval and returns secret once (201)", async () => {
    mockService.upsertServiceSubscription.mockResolvedValue({
      created: true,
      secret: "svc-secret",
      subscription: {
        id: "sub-1",
        tenantId: mockAuth.tenantId,
        registeredServiceId: "svc-1",
        url: "https://service.example.com/events",
        eventTypes: ["work_item.created"],
        workflowIds: null,
        deletedWorkflowIds: [],
        contractVersion: 1,
        status: "pending_approval",
        statusReason: null,
        statusChangedAt: null,
        statusChangedBy: null,
        approvedBy: null,
        approvedAt: null,
        createdBy: "service:svc-1",
        createdAt: "2026-12-31T00:00:00.000Z",
        updatedAt: "2026-12-31T00:00:00.000Z",
      },
    });

    const app = createTestApp();
    const res = await app.request("/api/v1/event-subscription", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: "https://service.example.com/events",
        eventTypes: ["work_item.created"],
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      data: { status: string; secret: string };
    };
    expect(body.data.status).toBe("pending_approval");
    expect(body.data.secret).toBe("svc-secret");
  });

  it("returns 403 SUBSCRIPTION_DISABLED_BY_ADMIN when service tries to delete an admin-disabled subscription", async () => {
    mockService.getServiceSubscription.mockResolvedValue({
      id: "sub-1",
      status: "disabled",
    });
    mockService.deleteSubscription.mockRejectedValue(
      new EventSubscriptionError(
        "SUBSCRIPTION_DISABLED_BY_ADMIN",
        "Subscription was disabled by an administrator",
      ),
    );

    const app = createTestApp();
    const res = await app.request("/api/v1/event-subscription", {
      method: "DELETE",
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("SUBSCRIPTION_DISABLED_BY_ADMIN");
  });
});
