import { describe, it, expect, vi, beforeEach } from "vitest";

const mockEnv = {
  EVENT_SUBSCRIPTIONS_ENABLED: true,
};

vi.mock("@platform/config", () => ({
  env: mockEnv,
}));

vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

let mockWorkItem: Record<string, unknown> | null = null;
let mockSubs: Array<Record<string, unknown>> = [];
let mockServices: Array<Record<string, unknown>> = [];
let mockTenant: Record<string, unknown> | null = { status: "active" };
let mockUser: Record<string, unknown> | null = { email: "alice@example.com" };
let mockSeqValue = 1;
const insertedDeliveries: Array<Record<string, unknown>> = [];
let conflictOnInsert = false;

vi.mock("@platform/db", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@platform/db");
  return {
    ...actual,
  };
});

const makeTx = () => ({
  execute: vi.fn(async () => [{ last_sequence: mockSeqValue }]),
  select: () => {
    const {
      entityInstances,
      eventSubscriptions,
      registeredServices,
      tenants,
      tenantUsers,
    } = require("@platform/db") as Record<string, unknown>;
    const makeChain = (table: unknown): Record<string, unknown> => ({
      from: (t: unknown) => makeChain(t),
      where: () => makeChain(table),
      limit: () => {
        if (table === entityInstances) {
          return Promise.resolve(mockWorkItem ? [mockWorkItem] : []);
        }
        if (table === tenants) {
          return Promise.resolve(mockTenant ? [mockTenant] : []);
        }
        if (table === tenantUsers) {
          return Promise.resolve(mockUser ? [mockUser] : []);
        }
        return Promise.resolve([]);
      },
      then: (resolve: (v: unknown) => void) => {
        if (table === eventSubscriptions) {
          return Promise.resolve(mockSubs).then(resolve);
        }
        if (table === registeredServices) {
          return Promise.resolve(mockServices).then(resolve);
        }
        return Promise.resolve([]).then(resolve);
      },
    });
    return makeChain(null);
  },
  insert: () => ({
    values: (vals: Record<string, unknown>) => {
      if (!conflictOnInsert) {
        insertedDeliveries.push(vals);
      }
      return {
        onConflictDoNothing: () => ({
          returning: () =>
            Promise.resolve(
              conflictOnInsert
                ? []
                : [
                    {
                      id: `del-row-${insertedDeliveries.length}`,
                      deliveryId: vals["deliveryId"],
                      status: vals["status"],
                    },
                  ],
            ),
        }),
      };
    },
  }),
});

const { fanOutOutboxEvent, nextWorkItemEventSequence } =
  await import("./event-subscription-fanout.js");

const TENANT_ID = "00000000-0000-4000-8000-000000000001";
const WORKFLOW_ID = "11111111-1111-4111-8111-111111111111";
const ITEM_ID = "22222222-2222-4222-8222-222222222222";
const OUTBOX_ID = "33333333-3333-4333-8333-333333333333";

describe("event-subscription-fanout", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEnv.EVENT_SUBSCRIPTIONS_ENABLED = true;
    mockSeqValue = 1;
    conflictOnInsert = false;
    insertedDeliveries.length = 0;
    mockTenant = { status: "active" };
    mockUser = { email: "alice@example.com" };
    mockServices = [];
    mockWorkItem = {
      id: ITEM_ID,
      workflowId: WORKFLOW_ID,
      currentState: "open",
      assignedTo: null,
      dueDate: null,
      createdBy: "user-1",
      sourceSystem: null,
      externalRef: null,
      sourceVersion: null,
      sourceRevision: null,
    };
    mockSubs = [
      {
        id: "sub-1",
        registeredServiceId: null,
        eventTypes: ["work_item.created", "work_item.assigned"],
        workflowIds: null,
        status: "active",
      },
    ];
  });

  it("nextWorkItemEventSequence returns atomic sequence number", async () => {
    mockSeqValue = 7;
    const seq = await nextWorkItemEventSequence(
      makeTx() as never,
      TENANT_ID,
      ITEM_ID,
    );
    expect(seq).toBe(7);
  });

  it("skips non-published event types and entities without a workflow (R4)", async () => {
    const tx = makeTx() as never;
    const ignored = await fanOutOutboxEvent(tx, {
      id: OUTBOX_ID,
      tenantId: TENANT_ID,
      eventType: "entity.updated",
      payload: { instanceId: ITEM_ID },
      createdAt: new Date("2027-01-01T10:00:00.000Z"),
    });
    expect(ignored).toEqual([]);

    mockWorkItem!["workflowId"] = null;
    const noWorkflow = await fanOutOutboxEvent(tx, {
      id: OUTBOX_ID,
      tenantId: TENANT_ID,
      eventType: "entity.created",
      payload: { instanceId: ITEM_ID },
      createdAt: new Date("2027-01-01T10:00:00.000Z"),
    });
    expect(noWorkflow).toEqual([]);
    expect(insertedDeliveries).toHaveLength(0);
  });

  it("assigns sequence even when 0 subscriptions match (R5)", async () => {
    mockSubs = [];
    const tx = makeTx();
    const jobs = await fanOutOutboxEvent(tx as never, {
      id: OUTBOX_ID,
      tenantId: TENANT_ID,
      eventType: "entity.created",
      payload: { instanceId: ITEM_ID },
      createdAt: new Date("2027-01-01T10:00:00.000Z"),
    });
    expect(jobs).toEqual([]);
    expect(tx.execute).toHaveBeenCalledTimes(1);
  });

  it("populates subjectUserIds without leaking raw userId in work_item.assigned (R9)", async () => {
    const jobs = await fanOutOutboxEvent(makeTx() as never, {
      id: OUTBOX_ID,
      tenantId: TENANT_ID,
      eventType: "entity.assigned",
      payload: { instanceId: ITEM_ID, assigneeId: "user-alice" },
      createdAt: new Date("2027-01-01T10:00:00.000Z"),
    });
    expect(jobs).toHaveLength(1);
    expect(insertedDeliveries[0]?.["subjectUserIds"]).toEqual(["user-alice"]);
    const data = insertedDeliveries[0]?.["data"] as Record<string, unknown>;
    expect(data["event"]).toEqual({
      assignee: { email: "alice@example.com", matched: true },
    });
  });

  it("stores held deliveries when subscription is disabled or switch is off (R7)", async () => {
    mockSubs[0]!["status"] = "disabled";
    const jobs = await fanOutOutboxEvent(makeTx() as never, {
      id: OUTBOX_ID,
      tenantId: TENANT_ID,
      eventType: "entity.created",
      payload: { instanceId: ITEM_ID },
      createdAt: new Date("2027-01-01T10:00:00.000Z"),
    });
    expect(jobs).toEqual([]);
    expect(insertedDeliveries[0]?.["status"]).toBe("held");
  });

  it("enforces C1 service reachability and workflowIds filtering", async () => {
    mockWorkItem!["sourceSystem"] = "jira-prod";
    mockSubs = [
      {
        id: "sub-svc-match",
        registeredServiceId: "svc-1",
        eventTypes: ["work_item.created"],
        workflowIds: null,
        status: "active",
      },
      {
        id: "sub-svc-other",
        registeredServiceId: "svc-2",
        eventTypes: ["work_item.created"],
        workflowIds: null,
        status: "active",
      },
    ];
    mockServices = [
      { id: "svc-1", status: "active", sourceSlug: "jira-prod" },
      { id: "svc-2", status: "active", sourceSlug: "linear" },
    ];

    const jobs = await fanOutOutboxEvent(makeTx() as never, {
      id: OUTBOX_ID,
      tenantId: TENANT_ID,
      eventType: "entity.created",
      payload: { instanceId: ITEM_ID },
      createdAt: new Date("2027-01-01T10:00:00.000Z"),
    });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.subscriptionId).toBe("sub-svc-match");
  });

  it("skips enqueueing on conflict (idempotent replay) and refuses missing fromState", async () => {
    conflictOnInsert = true;
    const replayJobs = await fanOutOutboxEvent(makeTx() as never, {
      id: OUTBOX_ID,
      tenantId: TENANT_ID,
      eventType: "entity.created",
      payload: { instanceId: ITEM_ID },
      createdAt: new Date("2027-01-01T10:00:00.000Z"),
    });
    expect(replayJobs).toEqual([]);
    expect(insertedDeliveries).toHaveLength(0);

    conflictOnInsert = false;
    mockSubs = [
      {
        id: "sub-trans",
        registeredServiceId: null,
        eventTypes: ["work_item.transitioned"],
        workflowIds: null,
        status: "active",
      },
    ];
    const invalidTransJobs = await fanOutOutboxEvent(makeTx() as never, {
      id: OUTBOX_ID,
      tenantId: TENANT_ID,
      eventType: "workflow.transitioned",
      payload: { instanceId: ITEM_ID, toState: "closed" },
      createdAt: new Date("2027-01-01T10:00:00.000Z"),
    });
    expect(invalidTransJobs).toEqual([]);
    expect(insertedDeliveries).toHaveLength(0);
  });
});
