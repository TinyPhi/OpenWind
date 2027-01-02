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
let mockWorkflowEvent: Record<string, unknown> | null = null;
const insertedDeliveries: Array<Record<string, unknown>> = [];
const insertedDeadLetters: Array<Record<string, unknown>> = [];

vi.mock("@platform/db", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@platform/db");
  return {
    ...actual,
  };
});

const makeTx = (opts: { conflictOnInsert?: boolean } = {}) => ({
  select: () => {
    const {
      entityInstances,
      eventSubscriptions,
      registeredServices,
      tenants,
      tenantUsers,
      workflowEvents,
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
        if (table === workflowEvents) {
          return Promise.resolve(mockWorkflowEvent ? [mockWorkflowEvent] : []);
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
  insert: (table: unknown) => ({
    values: (vals: Record<string, unknown>) => {
      const { deadLetterEvents } = require("@platform/db") as Record<
        string,
        unknown
      >;
      if (table === deadLetterEvents) {
        insertedDeadLetters.push(vals);
        return Promise.resolve([]);
      }
      if (!opts.conflictOnInsert) {
        insertedDeliveries.push(vals);
      }
      return {
        onConflictDoNothing: () => ({
          returning: () =>
            Promise.resolve(
              opts.conflictOnInsert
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

const { fanOutOutboxEvent } = await import("./event-subscription-fanout.js");

const TENANT_ID = "00000000-0000-4000-8000-000000000001";
const WORKFLOW_ID = "11111111-1111-4111-8111-111111111111";
const ITEM_ID = "22222222-2222-4222-8222-222222222222";
const OUTBOX_ID = "33333333-3333-4333-8333-333333333333";

describe("event-subscription-fanout", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEnv.EVENT_SUBSCRIPTIONS_ENABLED = true;
    mockWorkflowEvent = null;
    insertedDeliveries.length = 0;
    insertedDeadLetters.length = 0;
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

  it("copies workItemSequence from outbox row and skips when workItemSequence is null (M-5)", async () => {
    const nullSeqJobs = await fanOutOutboxEvent(makeTx() as never, {
      id: OUTBOX_ID,
      tenantId: TENANT_ID,
      eventType: "entity.created",
      payload: { instanceId: ITEM_ID },
      createdAt: new Date("2027-01-01T10:00:00.000Z"),
      workItemSequence: null,
    });
    expect(nullSeqJobs).toEqual([]);
    expect(insertedDeliveries).toHaveLength(0);

    const jobs = await fanOutOutboxEvent(makeTx() as never, {
      id: OUTBOX_ID,
      tenantId: TENANT_ID,
      eventType: "entity.created",
      payload: { instanceId: ITEM_ID },
      createdAt: new Date("2027-01-01T10:00:00.000Z"),
      workItemSequence: 7,
    });
    expect(jobs).toHaveLength(1);
    expect(insertedDeliveries[0]?.["sequence"]).toBe(7);
    expect(
      (insertedDeliveries[0]?.["data"] as { sequence: number }).sequence,
    ).toBe(7);
  });

  it("skips non-published event types and entities without a workflow (R4)", async () => {
    const tx = makeTx() as never;
    const ignored = await fanOutOutboxEvent(tx, {
      id: OUTBOX_ID,
      tenantId: TENANT_ID,
      eventType: "entity.updated",
      payload: { instanceId: ITEM_ID },
      createdAt: new Date("2027-01-01T10:00:00.000Z"),
      workItemSequence: 1,
    });
    expect(ignored).toEqual([]);

    mockWorkItem!["workflowId"] = null;
    const noWorkflow = await fanOutOutboxEvent(tx, {
      id: OUTBOX_ID,
      tenantId: TENANT_ID,
      eventType: "entity.created",
      payload: { instanceId: ITEM_ID },
      createdAt: new Date("2027-01-01T10:00:00.000Z"),
      workItemSequence: 1,
    });
    expect(noWorkflow).toEqual([]);
    expect(insertedDeliveries).toHaveLength(0);
  });

  it("returns empty jobs when 0 subscriptions match (R5)", async () => {
    mockSubs = [];
    const jobs = await fanOutOutboxEvent(makeTx() as never, {
      id: OUTBOX_ID,
      tenantId: TENANT_ID,
      eventType: "entity.created",
      payload: { instanceId: ITEM_ID },
      createdAt: new Date("2027-01-01T10:00:00.000Z"),
      workItemSequence: 1,
    });
    expect(jobs).toEqual([]);
    expect(insertedDeliveries).toHaveLength(0);
  });

  it("populates subjectUserIds without leaking raw userId in work_item.assigned (R9)", async () => {
    const jobs = await fanOutOutboxEvent(makeTx() as never, {
      id: OUTBOX_ID,
      tenantId: TENANT_ID,
      eventType: "entity.assigned",
      payload: { instanceId: ITEM_ID, assigneeId: "user-alice" },
      createdAt: new Date("2027-01-01T10:00:00.000Z"),
      workItemSequence: 2,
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
      workItemSequence: 1,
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
      workItemSequence: 1,
    });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.subscriptionId).toBe("sub-svc-match");
  });

  it("skips enqueueing on conflict (idempotent replay) and refuses missing fromState", async () => {
    const replayJobs = await fanOutOutboxEvent(
      makeTx({ conflictOnInsert: true }) as never,
      {
        id: OUTBOX_ID,
        tenantId: TENANT_ID,
        eventType: "entity.created",
        payload: { instanceId: ITEM_ID },
        createdAt: new Date("2027-01-01T10:00:00.000Z"),
        workItemSequence: 1,
      },
    );
    expect(replayJobs).toEqual([]);
    expect(insertedDeliveries).toHaveLength(0);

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
      workItemSequence: 1,
    });
    expect(invalidTransJobs).toEqual([]);
    expect(insertedDeliveries).toHaveLength(0);
    expect(insertedDeadLetters).toHaveLength(1);
    expect(insertedDeadLetters[0]?.["originalEventId"]).toBe(OUTBOX_ID);
  });

  it("handles entity.unassigned for A->B reassignment vs A->nobody unassignment (M-2)", async () => {
    mockWorkItem!["assignedTo"] = "user-b";
    const reassigned = await fanOutOutboxEvent(makeTx() as never, {
      id: OUTBOX_ID,
      tenantId: TENANT_ID,
      eventType: "entity.unassigned",
      payload: { instanceId: ITEM_ID, previousAssigneeId: "user-a" },
      createdAt: new Date("2027-01-01T10:00:00.000Z"),
      workItemSequence: 3,
    });
    expect(reassigned).toEqual([]);
    expect(insertedDeliveries).toHaveLength(0);

    mockWorkItem!["assignedTo"] = null;
    const unassigned = await fanOutOutboxEvent(makeTx() as never, {
      id: OUTBOX_ID,
      tenantId: TENANT_ID,
      eventType: "entity.unassigned",
      payload: { instanceId: ITEM_ID, previousAssigneeId: "user-a" },
      createdAt: new Date("2027-01-01T10:00:00.000Z"),
      workItemSequence: 4,
    });
    expect(unassigned).toHaveLength(1);
    const data = insertedDeliveries[0]?.["data"] as Record<string, unknown>;
    expect(data["event"]).toEqual({ assignee: null });
    expect(insertedDeliveries[0]?.["subjectUserIds"]).toEqual([]);
  });

  it("reads transition comment from workflow_events and SLA dueAt from payload or breachedAt (M-4, G-10)", async () => {
    mockSubs = [
      {
        id: "sub-all",
        registeredServiceId: null,
        eventTypes: ["work_item.transitioned", "work_item.sla_breached"],
        workflowIds: null,
        status: "active",
      },
    ];
    mockWorkflowEvent = {
      comment: "Waiting on customer Alice",
      actorId: "user-author",
    };
    const transJobs = await fanOutOutboxEvent(makeTx() as never, {
      id: OUTBOX_ID,
      tenantId: TENANT_ID,
      eventType: "workflow.transitioned",
      payload: {
        instanceId: ITEM_ID,
        fromState: "open",
        toState: "waiting",
        workflowEventId: "wf-ev-1",
      },
      createdAt: new Date("2027-01-01T10:00:00.000Z"),
      workItemSequence: 5,
    });
    expect(transJobs).toHaveLength(1);
    expect(
      (insertedDeliveries[0]?.["data"] as { event: { comment: string } }).event
        .comment,
    ).toBe("Waiting on customer Alice");
    expect(insertedDeliveries[0]?.["subjectUserIds"]).toEqual(["user-author"]);

    const slaDue = "2027-01-01T12:00:00.000Z";
    const slaJobs = await fanOutOutboxEvent(makeTx() as never, {
      id: OUTBOX_ID,
      tenantId: TENANT_ID,
      eventType: "workflow.sla_breached",
      payload: {
        instanceId: ITEM_ID,
        dueAt: slaDue,
        breachedAt: "2027-01-01T12:05:00.000Z",
      },
      createdAt: new Date("2027-01-01T12:05:00.000Z"),
      workItemSequence: 6,
    });
    expect(slaJobs).toHaveLength(1);
    expect(
      (insertedDeliveries[1]?.["data"] as { event: { dueAt: string } }).event
        .dueAt,
    ).toBe(slaDue);

    // G-10: Pre-dueAt payload falls back to breachedAt, not workItem.dueDate
    mockWorkItem!["dueDate"] = new Date("2027-01-05T00:00:00.000Z");
    const breachedFallback = "2027-01-01T13:05:00.000Z";
    await fanOutOutboxEvent(makeTx() as never, {
      id: OUTBOX_ID,
      tenantId: TENANT_ID,
      eventType: "workflow.sla_breached",
      payload: {
        instanceId: ITEM_ID,
        breachedAt: breachedFallback,
      },
      createdAt: new Date("2027-01-01T13:05:00.000Z"),
      workItemSequence: 7,
    });
    expect(
      (insertedDeliveries[2]?.["data"] as { event: { dueAt: string } }).event
        .dueAt,
    ).toBe(breachedFallback);
  });
});
