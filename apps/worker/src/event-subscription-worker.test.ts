import { describe, it, expect, vi, beforeEach } from "vitest";
import { UnrecoverableError, type Job } from "bullmq";
import { Webhook } from "standardwebhooks";

const mockEnv = {
  EVENT_SUBSCRIPTIONS_ENABLED: true,
  EVENT_SUBSCRIPTION_SEND_RATE_LIMIT_PER_MIN: 600,
  SSRF_BLOCK_CIDRS: ["203.0.113.0/24"],
};

vi.mock("@platform/config", () => ({
  env: mockEnv,
}));

vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

function secretFor(ciphertext: string): string {
  return `whsec_${Buffer.from(ciphertext.padEnd(32, "-")).toString("base64")}`;
}

const mockMetricAdd = vi.fn();
let capturedProcessor: ((job: Job) => Promise<void>) | null = null;

vi.mock("@platform/telemetry", () => ({
  Worker: class {
    constructor(_name: string, processor: (job: Job) => Promise<void>) {
      capturedProcessor = processor;
    }
    on() {
      return this;
    }
    close() {
      return Promise.resolve();
    }
  },
  Queue: class {
    add() {
      return Promise.resolve();
    }
  },
  outboundDeliveryAttemptsTotal: { add: mockMetricAdd },
}));

vi.mock("./queues.js", () => ({
  connection: {},
  eventSubscriptionQueue: { add: vi.fn() },
}));

const mockValidateActiveTenant = vi.fn();
vi.mock("./tenant-guard.js", () => ({
  validateActiveTenant: (...args: unknown[]) =>
    mockValidateActiveTenant(...args),
}));

const mockCheckRateLimit = vi.fn();
vi.mock("@platform/redis", () => ({
  checkRateLimit: (...args: unknown[]) => mockCheckRateLimit(...args),
}));

const mockAssertEgressAllowed = vi.fn();
vi.mock("@platform/connector-sdk", async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    "@platform/connector-sdk",
  );
  return {
    ...actual,
    assertEgressAllowed: (...args: unknown[]) =>
      mockAssertEgressAllowed(...args),
  };
});

vi.mock("@platform/secrets", () => ({
  decryptCredential: vi.fn((_tenantId: string, ciphertext: string) =>
    Promise.resolve(secretFor(ciphertext)),
  ),
}));

vi.mock("@platform/auth", () => ({
  listUserIdsWithRole: vi.fn().mockResolvedValue(new Set(["admin-1"])),
}));

const sent: { headers: Record<string, string>; body: string } = {
  headers: {},
  body: "",
};
vi.mock("node:https", () => ({
  Agent: vi.fn(),
  request: vi.fn(
    (
      options: { headers: Record<string, string> },
      onResponse: (res: unknown) => void,
    ) => ({
      on: vi.fn(),
      destroy: vi.fn(),
      write: (body: string) => {
        sent.headers = options.headers;
        sent.body = body;
      },
      end: () => onResponse({ statusCode: 200, destroy: vi.fn() }),
    }),
  ),
}));

const updateSetCalls: Array<Record<string, unknown>> = [];
let mockDeliveryRow: Record<string, unknown> | null = null;
let mockSubRow: Record<string, unknown> | null = null;
let mockServiceRow: Record<string, unknown> | null = null;
let mockWorkItemRow: Record<string, unknown> | null = null;
let mockRegisterRow: Record<string, unknown> | null = null;

vi.mock("@platform/db", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@platform/db");
  const makeSelectChain = (table: unknown) => {
    const chain = {
      from: (t: unknown) => makeSelectChain(t),
      where: () => makeSelectChain(table),
      limit: () => {
        if (table === actual["eventSubscriptionDeliveries"]) {
          return Promise.resolve(mockDeliveryRow ? [mockDeliveryRow] : []);
        }
        if (table === actual["eventSubscriptions"]) {
          return Promise.resolve(mockSubRow ? [mockSubRow] : []);
        }
        if (table === actual["registeredServices"]) {
          return Promise.resolve(mockServiceRow ? [mockServiceRow] : []);
        }
        if (table === actual["entityInstances"]) {
          return Promise.resolve(mockWorkItemRow ? [mockWorkItemRow] : []);
        }
        if (table === actual["outboundDataRegisterEntries"]) {
          return Promise.resolve(mockRegisterRow ? [mockRegisterRow] : []);
        }
        return Promise.resolve([]);
      },
    };
    return chain;
  };

  const tx = {
    select: () => makeSelectChain(null),
    insert: () => ({
      values: () => ({
        returning: () => Promise.resolve([{ id: "attempt-1" }]),
        onConflictDoNothing: () => Promise.resolve(),
      }),
    }),
    update: () => ({
      set: (vals: Record<string, unknown>) => {
        updateSetCalls.push(vals);
        return {
          where: () => ({
            returning: () => Promise.resolve([{ id: "row-1" }]),
          }),
        };
      },
    }),
  };

  return {
    ...actual,
    withTenantContext: vi.fn(
      (_tenantId: string, fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    ),
  };
});

await import("./event-subscription-worker.js");

function makeJob(overrides: Partial<Job> = {}): Job {
  return {
    id: "job-1",
    token: "tok-1",
    attemptsMade: 0,
    opts: { attempts: 12 },
    data: {
      tenantId: "tenant-1",
      deliveryRowId: "del-row-1",
      subscriptionId: "sub-1",
      deliveryId: "del-1",
    },
    moveToDelayed: vi.fn(),
    ...overrides,
  } as unknown as Job;
}

describe("event-subscription-worker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updateSetCalls.length = 0;
    mockEnv.EVENT_SUBSCRIPTIONS_ENABLED = true;
    mockValidateActiveTenant.mockResolvedValue(true);
    mockCheckRateLimit.mockResolvedValue({ allowed: true });
    mockDeliveryRow = {
      id: "del-row-1",
      tenantId: "tenant-1",
      subscriptionId: "sub-1",
      deliveryId: "del-1",
      eventType: "work_item.created",
      workItemId: null,
      sequence: 1,
      occurredAt: new Date(),
      data: { event: {} },
      status: "queued",
    };
    mockSubRow = {
      id: "sub-1",
      tenantId: "tenant-1",
      registeredServiceId: null,
      url: "https://hooks.example.com/events",
      secretCiphertext: "cipher-1",
      previousSecretCiphertext: null,
      previousSecretExpiresAt: null,
      status: "active",
    };
    mockServiceRow = null;
    mockWorkItemRow = null;
    mockRegisterRow = null;
  });

  it("holds delivery when platform-wide switch EVENT_SUBSCRIPTIONS_ENABLED is false", async () => {
    mockEnv.EVENT_SUBSCRIPTIONS_ENABLED = false;
    await capturedProcessor!(makeJob());
    expect(updateSetCalls).toContainEqual({ status: "held" });
    expect(mockAssertEgressAllowed).not.toHaveBeenCalled();
  });

  it("holds delivery when subscription is disabled (kill switch)", async () => {
    mockSubRow!["status"] = "disabled";
    await capturedProcessor!(makeJob());
    expect(updateSetCalls).toContainEqual({ status: "held" });
    expect(mockAssertEgressAllowed).not.toHaveBeenCalled();
  });

  it("drops delivery and nulls data when service no longer reaches work item (C1)", async () => {
    mockSubRow!["registeredServiceId"] = "svc-1";
    mockDeliveryRow!["workItemId"] = "item-1";
    mockServiceRow = {
      id: "svc-1",
      status: "active",
      sourceSlug: "new-slug",
    };
    mockWorkItemRow = {
      sourceSystem: "old-slug",
      createdBy: "service:svc-1",
    };

    await capturedProcessor!(makeJob());
    expect(updateSetCalls).toContainEqual({ status: "dropped", data: null });
    expect(mockAssertEgressAllowed).not.toHaveBeenCalled();
  });

  it("records blocked outcome and fails attempt when assertEgressAllowed throws", async () => {
    mockAssertEgressAllowed.mockRejectedValue(
      new Error("Connector egress blocked"),
    );

    await expect(capturedProcessor!(makeJob())).rejects.toThrow(
      /Connector egress blocked/,
    );
    expect(mockAssertEgressAllowed).toHaveBeenCalledWith(
      "https://hooks.example.com/events",
      { extraBlockedCidrs: ["203.0.113.0/24"] },
    );
    expect(mockMetricAdd).toHaveBeenCalledWith(1, {
      path: "event_subscription",
      outcome: "blocked",
    });
  });

  it("sends a delivery the published Standard Webhooks library verifies with the current and the previous secret (#1740)", async () => {
    mockAssertEgressAllowed.mockResolvedValue("198.51.100.7");
    mockSubRow!["previousSecretCiphertext"] = "cipher-0";
    mockSubRow!["previousSecretExpiresAt"] = new Date(Date.now() + 60_000);

    await capturedProcessor!(makeJob());

    const { headers, body } = sent;
    expect(headers["webhook-id"]).toBe("del-1");
    for (const ciphertext of ["cipher-1", "cipher-0"]) {
      expect(
        new Webhook(secretFor(ciphertext)).verify(body, headers),
      ).toMatchObject({ deliveryId: "del-1" });
    }
    expect(headers).not.toHaveProperty("X-OpenWind-Signature");
  });

  it("reads active outbound_data_register_entries row when present", async () => {
    mockRegisterRow = {
      id: "reg-1",
      categories: ["work_contact_email"],
      status: "active",
    };
    mockAssertEgressAllowed.mockRejectedValue(
      new Error("Connector egress blocked"),
    );

    await expect(capturedProcessor!(makeJob())).rejects.toThrow(
      /Connector egress blocked/,
    );
    expect(mockAssertEgressAllowed).toHaveBeenCalledTimes(1);
  });

  it("fails closed with UnrecoverableError when eventType has no personal-data mapping (G-1)", async () => {
    mockAssertEgressAllowed.mockResolvedValue({
      ip: "93.184.216.34",
      hostname: "hooks.example.com",
    });
    mockDeliveryRow!["eventType"] = "unmapped.future_event";

    await expect(capturedProcessor!(makeJob())).rejects.toThrow(
      UnrecoverableError,
    );
    expect(updateSetCalls).toContainEqual({ status: "exhausted" });
  });

  it("fails permanently with UnrecoverableError when envelope exceeds max size (G-6)", async () => {
    mockAssertEgressAllowed.mockResolvedValue({
      ip: "93.184.216.34",
      hostname: "hooks.example.com",
    });
    mockDeliveryRow!["data"] = {
      event: { blob: "x".repeat(300 * 1024) },
    };

    await expect(capturedProcessor!(makeJob())).rejects.toThrow(
      UnrecoverableError,
    );
    expect(updateSetCalls).toContainEqual({ status: "exhausted" });
  });

  it("does not pause or notify admins on exhaustion when a recent delivery succeeded (M-3)", async () => {
    mockAssertEgressAllowed.mockResolvedValue({
      ip: "93.184.216.34",
      hostname: "hooks.example.com",
    });
    // makeSelectChain returns mockDeliveryRow for eventSubscriptionDeliveries,
    // so recentSuccess query finds a row and should NOT pause or notify.
    mockDeliveryRow!["data"] = {
      event: { blob: "x".repeat(300 * 1024) },
    };

    await expect(capturedProcessor!(makeJob())).rejects.toThrow(
      UnrecoverableError,
    );
    expect(updateSetCalls).not.toContainEqual(
      expect.objectContaining({ status: "paused" }),
    );
  });

  it("withholds transition comment as null when free_text_note is not covered (M-2)", async () => {
    mockAssertEgressAllowed.mockResolvedValue("198.51.100.7");
    mockDeliveryRow = {
      ...mockDeliveryRow,
      eventType: "work_item.transitioned",
      data: {
        contractVersion: 1,
        sequence: 1,
        occurredAt: "2027-01-01T10:00:00.000Z",
        workItem: {
          id: "wi-1",
          workflowId: "wf-1",
          state: "closed",
          dueDate: null,
        },
        source: null,
        event: {
          fromState: "open",
          toState: "closed",
          comment: "Customer Alice approved",
        },
      },
    };
    mockRegisterRow = {
      id: "reg-1",
      categories: ["evidence_link_url", "evidence_reference"],
      status: "active",
    };

    await expect(capturedProcessor!(makeJob())).resolves.toBeUndefined();
    const body = JSON.parse(sent.body) as {
      data?: { event?: { comment?: unknown } };
    };
    expect(body.data?.event?.comment).toBeNull();
    expect(updateSetCalls).toContainEqual(
      expect.objectContaining({
        status: "delivered",
      }),
    );
  });
});
