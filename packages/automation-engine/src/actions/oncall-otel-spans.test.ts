import { trace } from "@opentelemetry/api";
import { NodeSDK } from "@opentelemetry/sdk-node";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import {
  describe,
  it,
  expect,
  vi,
  beforeAll,
  afterAll,
  beforeEach,
} from "vitest";
import { SpanStatusCode } from "@platform/telemetry";
import type { TriggerEvent } from "../event-schemas.js";

function setupInMemoryTracing() {
  const exporter = new InMemorySpanExporter();
  const sdk = new NodeSDK({ instrumentations: [] });
  sdk.start();
  trace.disable();
  const provider = new TracerProvider({
    spanProcessors: [new SimpleSpanProcessor({ exporter })],
  });
  trace.setGlobalTracerProvider(provider);
  return {
    exporter,
    shutdown: async () => {
      await provider.shutdown();
      trace.disable();
      await sdk.shutdown();
    },
  };
}

let tracingHandle: ReturnType<typeof setupInMemoryTracing>;

let entityRow:
  | {
      assignedTo: string | null;
      workflowId?: string | null;
      fields?: unknown;
      severity?: string | null;
    }
  | undefined;
let teamExists = true;
let policyCandidates: Array<{
  id: string;
  teamId: string | null;
  workflowTypeId: string | null;
  channels: string[];
  notifyBackup: boolean;
  notifyEscalationManager: boolean;
}> = [];
let failChannelErrorByChannel = new Map<string, string>();
let insertedNotifications: Array<{ channel?: string }> = [];

const dbMock = {
  select: (columns?: Record<string, unknown>) => ({
    from: (table: unknown) => ({
      where: () => {
        if (table === "notification_policies_table") {
          return Promise.resolve(policyCandidates);
        }
        return {
          limit: () => {
            if (columns && "assignedTo" in columns) {
              return Promise.resolve(entityRow ? [entityRow] : []);
            }
            return Promise.resolve(
              teamExists ? [{ id: "team-1", name: "Team One" }] : [],
            );
          },
          orderBy: () => ({
            limit: () => Promise.resolve([]),
          }),
        };
      },
    }),
  }),
  transaction: (fn: (tx: unknown) => unknown) => fn(dbMock),
  insert: (table: unknown) => ({
    values: (values: { channel?: string }) => {
      if (
        table === "notifications_table" &&
        values.channel &&
        failChannelErrorByChannel.has(values.channel)
      ) {
        const msg = failChannelErrorByChannel.get(values.channel)!;
        return {
          onConflictDoNothing: () => Promise.reject(new Error(msg)),
        };
      }
      if (table === "notifications_table") {
        insertedNotifications.push(values);
      }
      return { onConflictDoNothing: () => Promise.resolve(undefined) };
    },
  }),
};

vi.mock("@platform/db", () => ({
  entityInstances: "entity_instances_table",
  teams: { id: "id", tenantId: "tenant_id", deletedAt: "deleted_at" },
  notificationPolicies: "notification_policies_table",
  notifications: "notifications_table",
  notificationRecipients: "notification_recipients_table",
  outboxEvents: "outbox_events_table",
  isOutboundNotificationsEnabled: () => Promise.resolve(false),
}));

const mockUpdateEntity = vi.fn().mockResolvedValue(undefined);
vi.mock("@platform/entity-engine", () => ({
  updateEntity: (...args: unknown[]) => mockUpdateEntity(...args),
}));

const mockGetActiveScheduleForTeam = vi.fn();
const mockResolveOncallCascade = vi.fn();
vi.mock("@platform/teams", () => ({
  getActiveScheduleForTeam: (...args: unknown[]) =>
    mockGetActiveScheduleForTeam(...args),
  resolveOncallCascade: (...args: unknown[]) =>
    mockResolveOncallCascade(...args),
}));

vi.mock("@platform/workflow-engine", () => ({
  getWorkflowByEntityTypeId: vi.fn().mockResolvedValue(null),
}));

const mockWriteAuditEntry = vi.fn().mockResolvedValue(undefined);
vi.mock("@platform/audit", () => ({
  writeAuditEntry: (...args: unknown[]) => mockWriteAuditEntry(...args),
}));

vi.mock("@platform/logger", async () => {
  const actual =
    await vi.importActual<Record<string, unknown>>("@platform/logger");
  return {
    ...actual,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  };
});

vi.mock("./record-link.js", () => ({
  buildRecordLink: (_db: unknown, _tenantId: string, id: string) =>
    Promise.resolve(`/records/ticket/${id}`),
}));

vi.mock("./post-oncall-comment.js", () => ({
  postOncallComment: vi.fn().mockResolvedValue(undefined),
}));

const { executeResolveOncallAction } = await import("./resolve-oncall.js");
const { executeDispatchSeverityNotificationAction } =
  await import("./dispatch-severity-notification.js");

beforeAll(() => {
  tracingHandle = setupInMemoryTracing();
});

afterAll(async () => {
  await tracingHandle.shutdown();
});

beforeEach(() => {
  tracingHandle.exporter.reset();
  vi.clearAllMocks();
  entityRow = undefined;
  teamExists = true;
  policyCandidates = [];
  failChannelErrorByChannel = new Map();
  insertedNotifications = [];
});

describe("OTel spans for resolve_oncall", () => {
  it("emits oncall.resolve span with tenant.id, team.id, schedule.id, assignee.id, and outcome", async () => {
    mockGetActiveScheduleForTeam.mockResolvedValue({
      id: "sched-1",
      primaryUserId: "user-primary",
      backupUserId: "user-backup",
      escalationManagerUserId: null,
    });
    mockResolveOncallCascade.mockResolvedValue({
      tier: "primary",
      userId: "user-primary",
    });

    const event: TriggerEvent = {
      eventType: "entity.updated",
      tenantId: "tenant-1",
      instanceId: "ticket-1",
      entityTypeId: "et-ticket",
      changed: {
        team_id: { old: null, new: "team-1" },
      },
    };

    await executeResolveOncallAction(
      dbMock as never,
      "tenant-1",
      "rule-1",
      "exec-1",
      event,
      {},
      0,
    );

    const spans = tracingHandle.exporter.getFinishedSpans();
    expect(spans).toHaveLength(1);
    const span = spans[0]!;
    expect(span.name).toBe("oncall.resolve");
    expect(span.attributes["tenant.id"]).toBe("tenant-1");
    expect(span.attributes["team.id"]).toBe("team-1");
    expect(span.attributes["schedule.id"]).toBe("sched-1");
    expect(span.attributes["assignee.id"]).toBeUndefined();
    expect(span.attributes["outcome"]).toBe("auto_assigned");
  });

  it("records outcome=no_schedule when no active schedule exists", async () => {
    mockGetActiveScheduleForTeam.mockResolvedValue(null);

    const event: TriggerEvent = {
      eventType: "entity.updated",
      tenantId: "tenant-1",
      instanceId: "ticket-2",
      entityTypeId: "et-ticket",
      changed: {
        team_id: { old: null, new: "team-1" },
      },
    };

    await executeResolveOncallAction(
      dbMock as never,
      "tenant-1",
      "rule-1",
      "exec-1",
      event,
      {},
      0,
    );

    const spans = tracingHandle.exporter.getFinishedSpans();
    expect(spans).toHaveLength(1);
    const span = spans[0]!;
    expect(span.name).toBe("oncall.resolve");
    expect(span.attributes["tenant.id"]).toBe("tenant-1");
    expect(span.attributes["team.id"]).toBe("team-1");
    expect(span.attributes["schedule.id"]).toBeUndefined();
    expect(span.attributes["assignee.id"]).toBeUndefined();
    expect(span.attributes["outcome"]).toBe("no_schedule");
  });
});

describe("OTel spans for dispatch_severity_notification", () => {
  it("emits parent notification.dispatch_severity and child notification.send_channel spans with attributes", async () => {
    entityRow = {
      assignedTo: "user-1",
      workflowId: "wf-1",
      fields: { team_id: "team-1" },
      severity: "critical",
    };
    policyCandidates = [
      {
        id: "policy-1",
        teamId: "team-1",
        workflowTypeId: "wf-1",
        channels: ["email", "whatsapp"],
        notifyBackup: false,
        notifyEscalationManager: false,
      },
    ];

    const event: TriggerEvent = {
      eventType: "entity.updated",
      tenantId: "tenant-1",
      instanceId: "ticket-1",
      entityTypeId: "et-ticket",
      changed: {
        severity: { old: "medium", new: "critical" },
      },
    };

    await executeDispatchSeverityNotificationAction(
      dbMock as never,
      "tenant-1",
      event,
      {},
    );

    const spans = tracingHandle.exporter.getFinishedSpans();
    expect(spans).toHaveLength(3);

    const parent = spans.find(
      (s) => s.name === "notification.dispatch_severity",
    );
    const children = spans.filter(
      (s) => s.name === "notification.send_channel",
    );
    expect(parent).toBeDefined();
    expect(children).toHaveLength(2);

    expect(parent?.attributes["tenant.id"]).toBe("tenant-1");
    expect(parent?.attributes["ticket.id"]).toBe("ticket-1");
    expect(parent?.attributes["severity"]).toBe("critical");
    expect(parent?.attributes["policy.id"]).toBe("policy-1");
    expect(parent?.attributes["outcome"]).toBe("dispatched");

    for (const child of children) {
      expect(child.parentSpanContext?.spanId).toBe(
        parent?.spanContext().spanId,
      );
      expect(child.attributes["tenant.id"]).toBe("tenant-1");
      expect(child.attributes["ticket.id"]).toBe("ticket-1");
      expect(child.attributes["severity"]).toBe("critical");
      expect(child.attributes["policy.id"]).toBe("policy-1");
      expect(child.attributes["outcome"]).toBe("ok");
      expect(["email", "whatsapp"]).toContain(child.attributes["channel"]);
    }
  });

  it("isolates channel failure to its own child span and masks E.164 phone numbers and emails", async () => {
    entityRow = {
      assignedTo: "user-1",
      workflowId: null,
      fields: {},
      severity: "high",
    };
    policyCandidates = [
      {
        id: "policy-2",
        teamId: null,
        workflowTypeId: null,
        channels: ["sms", "email"],
        notifyBackup: false,
        notifyEscalationManager: false,
      },
    ];
    failChannelErrorByChannel.set(
      "sms",
      "Provider rejected +919876543210 and bob@example.com with Bearer secret-tok",
    );

    const event: TriggerEvent = {
      eventType: "entity.updated",
      tenantId: "tenant-1",
      instanceId: "ticket-9",
      entityTypeId: "et-ticket",
      changed: {
        severity: { old: "low", new: "high" },
      },
    };

    await executeDispatchSeverityNotificationAction(
      dbMock as never,
      "tenant-1",
      event,
      {},
    );

    const spans = tracingHandle.exporter.getFinishedSpans();
    const parent = spans.find(
      (s) => s.name === "notification.dispatch_severity",
    );
    const smsSpan = spans.find(
      (s) =>
        s.name === "notification.send_channel" &&
        s.attributes["channel"] === "sms",
    );
    const emailSpan = spans.find(
      (s) =>
        s.name === "notification.send_channel" &&
        s.attributes["channel"] === "email",
    );

    expect(parent?.attributes["outcome"]).toBe("partial_failure");
    expect(smsSpan?.status.code).toBe(SpanStatusCode.ERROR);
    expect(smsSpan?.attributes["outcome"]).toBe("channel_failed");
    expect(smsSpan?.status.message).toContain("+**********10");
    expect(smsSpan?.status.message).not.toContain("+919876543210");
    expect(smsSpan?.status.message).not.toContain("bob@example.com");
    expect(smsSpan?.status.message).not.toContain("secret-tok");

    expect(emailSpan?.status.code).toBe(SpanStatusCode.OK);
    expect(emailSpan?.attributes["outcome"]).toBe("ok");
    expect(insertedNotifications).toHaveLength(1);
    expect(insertedNotifications[0]?.channel).toBe("email");

    const failure = mockWriteAuditEntry.mock.calls
      .map(
        ([, entry]) =>
          entry as { action: string; metadata: { errorSummary?: string } }, // mock args are unknown
      )
      .find((entry) => entry.action === "notification.channel_failed");
    expect(failure?.metadata.errorSummary).toBe(smsSpan?.status.message);
  });

  it("masks a phone number that crosses the 200-character limit", async () => {
    entityRow = { assignedTo: "user-1", fields: {}, severity: "high" };
    policyCandidates = [
      {
        id: "policy-3",
        teamId: null,
        workflowTypeId: null,
        channels: ["sms"],
        notifyBackup: false,
        notifyEscalationManager: false,
      },
    ];
    failChannelErrorByChannel.set("sms", `${"x".repeat(191)} +919876543210`);

    await executeDispatchSeverityNotificationAction(
      dbMock as never,
      "tenant-1",
      {
        eventType: "entity.updated",
        tenantId: "tenant-1",
        instanceId: "ticket-10",
        entityTypeId: "et-ticket",
        changed: { severity: { old: "low", new: "high" } },
      },
      {},
    );

    const smsSpan = tracingHandle.exporter
      .getFinishedSpans()
      .find((s) => s.name === "notification.send_channel");
    expect(smsSpan?.status.code).toBe(SpanStatusCode.ERROR);
    expect(smsSpan?.status.message).not.toMatch(/\d/);
  });
});
