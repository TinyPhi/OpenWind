import { describe, it, expect, vi, beforeEach } from "vitest";

const mockExecute = vi.fn();
const mockUpdate = vi.fn();
const mockUpdateSet = vi.fn();
const mockInsert = vi.fn();
const mockAdd = vi.fn();
const mockSetOutboxSweeperRole = vi.fn();
const mockEventSubAdd = vi.fn();
const mockWithTenantContext = vi.fn();
let mockSweepTenants: Array<{ id: string }> = [];
let mockStaleDeliveries: Array<{
  id: string;
  subscriptionId: string;
  deliveryId: string;
}> = [];
const mockFanOutOutboxEvent = vi.fn();

vi.mock("@platform/config", () => ({
  env: { EVENT_SUBSCRIPTIONS_ENABLED: true },
}));

vi.mock("@platform/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => Promise.resolve(mockSweepTenants),
      }),
    }),
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      return fn({
        execute: mockExecute,
        update: () => ({
          set: (vals: unknown) => {
            mockUpdateSet(vals);
            return { where: mockUpdate };
          },
        }),
      });
    },
  },
  outboxEvents: {
    id: "id",
    deliveredAt: "deliveredAt",
    subscriptionsFannedOutAt: "subscriptionsFannedOutAt",
  },
  tenants: { id: "id", status: "status" },
  deadLetterEvents: { id: "id" },
  eventSubscriptionAttempts: {
    id: "id",
    tenantId: "tenantId",
    deliveryRowId: "deliveryRowId",
  },
  eventSubscriptionDeliveries: {
    id: "id",
    subscriptionId: "subscriptionId",
    deliveryId: "deliveryId",
    tenantId: "tenantId",
    status: "status",
    createdAt: "createdAt",
  },
  withTenantContext: (...args: unknown[]) => mockWithTenantContext(...args),
  setOutboxSweeperRole: mockSetOutboxSweeperRole,
}));

vi.mock("drizzle-orm", () => ({
  sql: Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) => ({
      _sql: strings,
      _values: values,
    }),
    { join: (parts: unknown[]) => parts },
  ),
  and: vi.fn((...args: unknown[]) => args),
  asc: vi.fn((col: unknown) => col),
  eq: vi.fn((a: unknown, b: unknown) => [a, b]),
  lt: vi.fn((a: unknown, b: unknown) => [a, b]),
  ne: vi.fn((a: unknown, b: unknown) => [a, b]),
  notExists: vi.fn((subq: unknown) => subq),
  inArray: vi.fn((col: unknown, vals: unknown) => ({ col, vals })),
}));

const mockOutboundAdd = vi.fn();
vi.mock("./queues.js", () => ({
  automationQueue: { add: (...args: unknown[]) => mockAdd(...args) },
  notifyOutboundQueue: {
    add: (...args: unknown[]) => mockOutboundAdd(...args),
  },
  eventSubscriptionQueue: {
    add: (...args: unknown[]) => mockEventSubAdd(...args),
  },
}));

vi.mock("./event-subscription-fanout.js", () => ({
  fanOutOutboxEvent: (...args: unknown[]) => mockFanOutOutboxEvent(...args),
}));

vi.mock("@platform/automation-engine", () => ({
  OUTBOUND_HANDOFF_EVENT: "notification.outbound_requested",
}));

const mockRunWithTraceparent = vi.fn(
  (_traceparent: string | undefined, fn: () => unknown) => fn(),
);
vi.mock("@platform/telemetry", () => ({
  runWithTraceparent: (traceparent: string | undefined, fn: () => unknown) =>
    mockRunWithTraceparent(traceparent, fn),
  spanErrorMessage: (err: unknown) =>
    err instanceof Error ? err.message : String(err),
}));

vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const {
  startOutboxPoller,
  stopOutboxPoller,
  fanOutSubscriptions,
  sweepStaleQueuedDeliveries,
} = await import("./outbox-poller.js");

const fakeRow = {
  id: "00000000-0000-0000-0000-000000000001",
  tenant_id: "t-aaa",
  event_type: "workflow.transitioned",
  version: 1,
  payload: { eventType: "workflow.transitioned" },
};

describe("outbox poller tick", () => {
  beforeEach(() => vi.clearAllMocks());

  it("queues the job inside the trace stored on the handoff row (#1726)", async () => {
    const traceparent =
      "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
    mockExecute.mockResolvedValue([
      {
        ...fakeRow,
        event_type: "notification.outbound_requested",
        payload: { notificationId: "n-1", traceparent },
      },
    ]);

    startOutboxPoller(50);
    await new Promise((r) => setTimeout(r, 100));
    await stopOutboxPoller();

    expect(mockRunWithTraceparent).toHaveBeenCalledWith(
      traceparent,
      expect.any(Function),
    );
  });

  it("turns an outbound handoff row into a notify-outbound job (#1695)", async () => {
    mockExecute.mockResolvedValue([
      {
        ...fakeRow,
        event_type: "notification.outbound_requested",
        payload: { notificationId: "n-1" },
      },
    ]);

    startOutboxPoller(50);
    await new Promise((r) => setTimeout(r, 100));
    await stopOutboxPoller();

    expect(mockOutboundAdd).toHaveBeenCalledWith(
      "dispatch",
      { notificationId: "n-1", tenantId: "t-aaa" },
      { jobId: "n-1" },
    );
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it("claims the automation triggers and the outbound handoff, and nothing else", async () => {
    mockExecute.mockResolvedValue([]);

    startOutboxPoller(50);
    await new Promise((r) => setTimeout(r, 100));
    await stopOutboxPoller();

    const query = mockExecute.mock.calls[0]?.[0] as {
      _values: [Array<{ _values: string[] }>, number];
    };
    expect(query._values[0].flatMap((part) => part._values)).toEqual([
      "workflow.transitioned",
      "workflow.sla_breached",
      "entity.created",
      "entity.assigned",
      "entity.unassigned",
      "entity.updated",
      "entity.due_date_overdue",
      "notification.outbound_requested",
    ]);
  });

  it("enqueues undelivered rows and marks them delivered", async () => {
    mockExecute.mockResolvedValue([fakeRow]);
    mockUpdate.mockResolvedValue(undefined);
    mockAdd.mockResolvedValue(undefined);

    startOutboxPoller(50);
    await new Promise((r) => setTimeout(r, 100));
    await stopOutboxPoller();

    expect(mockAdd).toHaveBeenCalledWith(
      "workflow.transitioned",
      expect.objectContaining({
        outboxEventId: fakeRow.id,
        tenantId: fakeRow.tenant_id,
      }),
      // jobId deduplicates re-enqueues on transaction retry (M2 fix)
      expect.objectContaining({ jobId: fakeRow.id }),
    );
    expect(mockUpdate).toHaveBeenCalled();
    // This sweep is cross-tenant — it must switch to the BYPASSRLS
    // outbox_sweeper role or every row is silently dropped under RLS (#125
    // hotfix, 0064_outbox_sweeper_role.sql).
    expect(mockSetOutboxSweeperRole).toHaveBeenCalled();
  });

  it("does not call queue.add when no undelivered rows", async () => {
    mockExecute.mockResolvedValue([]);

    startOutboxPoller(50);
    await new Promise((r) => setTimeout(r, 100));
    await stopOutboxPoller();

    expect(mockAdd).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("stops cleanly after stopOutboxPoller", async () => {
    mockExecute.mockResolvedValue([]);

    startOutboxPoller(50);
    await stopOutboxPoller();

    const callCountAfterStop = mockExecute.mock.calls.length;
    await new Promise((r) => setTimeout(r, 100));

    expect(mockExecute.mock.calls.length).toBe(callCountAfterStop);
  });

  it("sweeps stale queued deliveries when initial queue.add fails (M-3)", async () => {
    mockExecute.mockResolvedValue([
      {
        id: "ob-1",
        tenant_id: "t-aaa",
        event_type: "entity.created",
        payload: { instanceId: "wi-1" },
        created_at: new Date(),
        work_item_sequence: 1,
        fanout_attempts: 0,
      },
    ]);
    mockUpdate.mockResolvedValue(undefined);
    mockFanOutOutboxEvent.mockResolvedValue([
      {
        tenantId: "t-aaa",
        deliveryRowId: "del-row-1",
        subscriptionId: "sub-1",
        deliveryId: "del-1",
      },
    ]);
    mockWithTenantContext.mockImplementation(
      async (_tid: string, fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          select: () => ({
            from: () => ({
              where: () => ({
                orderBy: () => ({
                  limit: () => Promise.resolve(mockStaleDeliveries),
                }),
                limit: () => Promise.resolve(mockStaleDeliveries),
              }),
            }),
          }),
        }),
    );

    // 1. Initial fanOutSubscriptions fails when enqueueing to Redis
    mockEventSubAdd.mockRejectedValueOnce(new Error("Redis unavailable"));
    await fanOutSubscriptions();
    expect(mockUpdate).toHaveBeenCalled();

    // 2. Stale sweep picks up the orphaned queued row and re-enqueues idempotently
    mockSweepTenants = [{ id: "t-aaa" }];
    mockStaleDeliveries = [
      { id: "del-row-1", subscriptionId: "sub-1", deliveryId: "del-1" },
    ];
    mockEventSubAdd.mockResolvedValueOnce(undefined);

    const swept = await sweepStaleQueuedDeliveries(60_000);
    expect(swept).toBe(1);
    expect(mockEventSubAdd).toHaveBeenLastCalledWith(
      "event-subscription",
      {
        tenantId: "t-aaa",
        deliveryRowId: "del-row-1",
        subscriptionId: "sub-1",
        deliveryId: "del-1",
      },
      { jobId: "del-row-1" },
    );
  });

  it("persists fanoutAttempts and backoff on failure and dead-letters after 5 attempts (G-9)", async () => {
    mockExecute.mockResolvedValueOnce([
      {
        id: "ob-fail",
        tenant_id: "t-aaa",
        event_type: "entity.created",
        payload: { instanceId: "wi-1" },
        created_at: new Date(),
        work_item_sequence: 1,
        fanout_attempts: 0,
      },
    ]);
    mockFanOutOutboxEvent.mockRejectedValueOnce(new Error("boom"));
    mockUpdate.mockResolvedValue(undefined);

    await fanOutSubscriptions();

    expect(mockUpdateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        fanoutAttempts: 1,
        fanoutNextRetryAt: expect.any(Date),
      }),
    );

    mockUpdateSet.mockClear();
    mockExecute.mockResolvedValueOnce([
      {
        id: "ob-fail",
        tenant_id: "t-aaa",
        event_type: "entity.created",
        payload: { instanceId: "wi-1" },
        created_at: new Date(),
        work_item_sequence: 1,
        fanout_attempts: 4,
      },
    ]);
    mockFanOutOutboxEvent.mockRejectedValueOnce(new Error("boom"));
    mockWithTenantContext.mockImplementation(
      async (_tid: string, fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          insert: () => ({
            values: (vals: unknown) => {
              mockInsert(vals);
              return Promise.resolve([]);
            },
          }),
        }),
    );

    await fanOutSubscriptions();

    expect(mockInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "t-aaa",
        originalEventId: "ob-fail",
        attemptCount: 5,
      }),
    );
    expect(mockUpdateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        subscriptionsFannedOutAt: expect.any(Date),
      }),
    );
  });
});
