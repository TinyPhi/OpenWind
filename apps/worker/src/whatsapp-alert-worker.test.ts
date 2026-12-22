/**
 * Unit tests for WhatsApp ticket alerts. DB, Redis, NMS and the BullMQ worker
 * are mocked; these cover which alert goes out, to whom, and when one is
 * skipped or retried.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type * as NotificationsModule from "@platform/notifications";

type Template = {
  templateId: string;
  language: string;
  variables: string[];
  button?: string;
};

const { state, org, env, nms, redisStore, tables, queued } = vi.hoisted(() => ({
  // Alerts handed to whatsapp-alert-flush.ts (which does the sending).
  queued: [] as Array<{
    notificationId: string;
    alertKey: string;
    values: Record<string, string>;
    userId: string;
    instanceId: string;
  }>,
  state: {
    queueFails: 0,
    tenantActive: true,
    available: true,
    credentials: true,
    // The organisation's ticket-name option (ADR-025 OQ-5).
    ticketName: true,
    // notification_recipients for the notification
    recipientIds: ["u-bob", "u-carol"] as string[],
    // per-user consent: who has WhatsApp alerts on, with their number
    consents: { "u-bob": "+918744810119" } as Record<string, string>,
    ticket: {
      fields: { title: "Printer not working" } as Record<string, unknown>,
      severity: "high" as string | null,
      dueDate: null as Date | null,
      workflowId: "wf-1" as string | null,
    },
    // workflow_states of wf-1: name -> is_terminal
    states: { open: false, "in-progress": false, closed: true } as Record<
      string,
      boolean
    >,
  },
  // The organisation's template mapping (tenant_messaging_credentials.templates).
  org: { templates: {} as Record<string, Template> },
  env: {
    NOTIFY_WHATSAPP_COOLDOWN_MINUTES: 15,
    NOTIFY_WHATSAPP_SUMMARY_TIMEZONE: "Asia/Kolkata",
  },
  nms: { send: vi.fn() },
  redisStore: new Map<string, string>(),
  tables: {
    entityInstances: {
      name: "entity_instances",
      id: "id",
      tenantId: "t",
      fields: "f",
      severity: "s",
      dueDate: "d",
      workflowId: "w",
    },
    notificationRecipients: {
      name: "notification_recipients",
      userId: "userId",
      notificationId: "notificationId",
      tenantId: "tenantId",
    },
    workflowStates: {
      name: "workflow_states",
      tenantId: "tenantId",
      workflowId: "workflowId",
      isTerminal: "isTerminal",
    },
  },
}));

vi.mock("@platform/telemetry", () => ({
  Worker: class {
    on = vi.fn();
    close = vi.fn().mockResolvedValue(undefined);
  },
  Queue: class {},
}));

vi.mock("./queues.js", () => ({ connection: {} }));

vi.mock("./whatsapp-alert-flush.js", () => ({
  queueWhatsAppAlert: (_tenantId: string, item: (typeof queued)[number]) => {
    if (state.queueFails > 0) {
      state.queueFails -= 1;
      return Promise.reject(new Error("redis down"));
    }
    queued.push(item);
    return Promise.resolve();
  },
}));

vi.mock("./notification-templates.js", () => ({
  buildRecordLink: (_tenantId: string, instanceId: string) =>
    Promise.resolve(`/records/ticket/${instanceId}`),
}));

vi.mock("./tenant-guard.js", () => ({
  validateActiveTenant: () => Promise.resolve(state.tenantActive),
}));

vi.mock("@platform/config", () => ({ env }));

vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@platform/redis", () => ({
  getRedis: () => ({
    set: (key: string, value: string, ..._args: unknown[]) => {
      if (redisStore.has(key)) return Promise.resolve(null);
      redisStore.set(key, value);
      return Promise.resolve("OK");
    },
    get: (key: string) => Promise.resolve(redisStore.get(key) ?? null),
  }),
}));

function rowsFor(table: unknown): unknown[] {
  if (table === tables.notificationRecipients) {
    return state.recipientIds.map((userId) => ({ userId }));
  }
  if (table === tables.workflowStates) {
    return Object.entries(state.states).map(([name, isTerminal]) => ({
      name,
      isTerminal,
    }));
  }
  return [state.ticket];
}

vi.mock("@platform/db", () => ({
  withTenantContext: (_tenantId: string, fn: (tx: unknown) => unknown) =>
    fn({
      select: () => ({
        from: (table: unknown) => ({
          where: () =>
            Object.assign(Promise.resolve(rowsFor(table)), {
              limit: () => Promise.resolve(rowsFor(table)),
            }),
        }),
      }),
    }),
  entityInstances: tables.entityInstances,
  notificationRecipients: tables.notificationRecipients,
  workflowStates: tables.workflowStates,
  tenants: {},
}));

vi.mock("drizzle-orm", () => ({
  eq: (col: unknown, val: unknown) => ({ col, val }),
  and: (...args: unknown[]) => ({ args }),
  inArray: (col: unknown, vals: unknown) => ({ col, vals }),
  sql: () => ({}),
}));

vi.mock("@platform/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof NotificationsModule>();
  return {
    ...actual,
    isWhatsAppServerEnabled: () => state.available,
    // The organisation's own key and mapping; null = no credentials saved.
    loadWhatsAppSender: () =>
      Promise.resolve(
        state.available && state.credentials
          ? { client: nms, templates: org.templates }
          : null,
      ),
    getWhatsAppCredentialsMetadata: () =>
      Promise.resolve(state.credentials ? { templates: org.templates } : null),
    getWhatsAppRecipientIds: (
      _tx: unknown,
      _tenantId: string,
      userIds: readonly string[],
    ) => Promise.resolve(userIds.filter((userId) => state.consents[userId])),
    isWhatsAppTicketNameEnabled: () => Promise.resolve(state.ticketName),
    resolveWhatsAppTemplate: (
      alertKey: string,
      values: Record<string, string>,
    ) =>
      actual.resolveWhatsAppTemplate(
        alertKey,
        values,
        org.templates as Parameters<typeof actual.resolveWhatsAppTemplate>[2],
      ),
  };
});

const { resolveWhatsAppTemplate } = await import("@platform/notifications");
const { processWhatsAppAlert, dueDateText } =
  await import("./whatsapp-alert-worker.js");

const ASSIGNED = {
  tenantId: "11111111-1111-4111-8111-111111111111",
  notificationId: "n-1",
  instanceId: "22222222-2222-4222-8222-222222222222",
  eventType: "entity.assigned",
};

const BOB = "+918744810119";
const CAROL = "+919834234587";

function body(...texts: string[]): unknown {
  return [
    {
      type: "body",
      parameters: texts.map((text) => ({ type: "text", text })),
    },
  ];
}

/** What each queued alert will send, filled from its stored values. */
function sent(): Array<{
  userId: string;
  templateId: string;
  components: unknown;
  notificationId: string;
}> {
  return queued.map((item) => {
    const template = resolveWhatsAppTemplate(item.alertKey, item.values);
    return {
      userId: item.userId,
      templateId: template.templateId,
      components: template.components,
      notificationId: item.notificationId,
    };
  });
}

beforeEach(() => {
  state.queueFails = 0;
  state.tenantActive = true;
  state.available = true;
  state.credentials = true;
  // Most tests use templates with the ticket name; the default (off) has its
  // own tests below.
  state.ticketName = true;
  state.recipientIds = ["u-bob", "u-carol"];
  state.consents = { "u-bob": BOB };
  state.ticket = {
    fields: { title: "Printer not working" },
    severity: "high",
    dueDate: null,
    workflowId: "wf-1",
  };
  state.states = { open: false, "in-progress": false, closed: true };
  env.NOTIFY_WHATSAPP_COOLDOWN_MINUTES = 15;
  org.templates = {
    "ticket.assigned": {
      templateId: "ticket_assigned_high",
      language: "en",
      variables: ["ticket.name", "ticket.severity"],
    },
    "ticket.reopened": {
      templateId: "ticket_reopened_high",
      language: "en",
      variables: ["ticket.name", "ticket.severity"],
    },
    "ticket.sla": {
      templateId: "ticket_sla_alert",
      language: "en",
      variables: ["ticket.name", "sla.status"],
    },
    "ticket.mentioned": {
      templateId: "ticket_mention_high",
      language: "en",
      variables: ["ticket.name", "ticket.severity"],
    },
  };
  nms.send.mockReset();
  queued.length = 0;
  redisStore.clear();
});

describe("processWhatsAppAlert", () => {
  it("A: queues the assigned alert with the ticket name and severity, only for those who agreed", async () => {
    await processWhatsAppAlert(ASSIGNED);
    expect(queued).toEqual([
      expect.objectContaining({
        notificationId: "n-1",
        alertKey: "ticket.assigned",
        userId: "u-bob",
        instanceId: ASSIGNED.instanceId,
      }),
    ]);
    // Only the user id is queued; the flush reads the number when it sends.
    expect(JSON.stringify(queued)).not.toContain(BOB);
    expect(queued[0]).not.toHaveProperty("phone");
    expect(sent()[0]).toEqual(
      expect.objectContaining({
        templateId: "ticket_assigned_high",
        components: body("Printer not working", "High"),
      }),
    );
  });

  it("never sends by itself — sending is the flush worker's job", async () => {
    await processWhatsAppAlert(ASSIGNED);
    expect(nms.send).not.toHaveBeenCalled();
  });

  it("v2: adds the short ticket id and a button that opens the ticket", async () => {
    org.templates["ticket.assigned"] = {
      templateId: "ticket_assigned_v2",
      language: "en",
      variables: ["ticket.name", "ticket.short_id", "ticket.severity"],
      button: "ticket.link",
    };
    await processWhatsAppAlert(ASSIGNED);
    expect(sent()[0]?.components).toEqual([
      {
        type: "body",
        parameters: [
          { type: "text", text: "Printer not working" },
          { type: "text", text: "#22222222" },
          { type: "text", text: "High" },
        ],
      },
      {
        type: "button",
        sub_type: "url",
        index: "0",
        parameters: [
          {
            type: "text",
            text: "records/ticket/22222222-2222-4222-8222-222222222222",
          },
        ],
      },
    ]);
  });

  it("D: queues the mention alert for a Critical ticket", async () => {
    state.ticket.severity = "critical";
    await processWhatsAppAlert({
      ...ASSIGNED,
      eventType: "comment.mentioned",
    });
    expect(sent()[0]).toEqual(
      expect.objectContaining({
        templateId: "ticket_mention_high",
        components: body("Printer not working", "Critical"),
      }),
    );
  });

  it.each(["low", "medium", null])(
    "queues nothing for assigned or mentioned when severity is %s",
    async (severity) => {
      state.ticket.severity = severity;
      await processWhatsAppAlert(ASSIGNED);
      await processWhatsAppAlert({
        ...ASSIGNED,
        notificationId: "n-2",
        eventType: "comment.mentioned",
      });
      expect(queued).toEqual([]);
    },
  );

  it("B: queues the reopened alert on a move from a closed state back to open", async () => {
    await processWhatsAppAlert({
      ...ASSIGNED,
      eventType: "workflow.transitioned",
      fromState: "closed",
      toState: "open",
    });
    expect(sent()[0]).toEqual(
      expect.objectContaining({
        templateId: "ticket_reopened_high",
        components: body("Printer not working", "High"),
      }),
    );
  });

  it("B: queues nothing on an ordinary status change", async () => {
    await processWhatsAppAlert({
      ...ASSIGNED,
      eventType: "workflow.transitioned",
      fromState: "open",
      toState: "in-progress",
    });
    expect(queued).toEqual([]);
  });

  it("C: queues the due date alert for any severity, with the real due date", async () => {
    state.ticket.severity = "low";
    state.ticket.dueDate = new Date("2026-11-13T06:00:00Z");
    await processWhatsAppAlert({
      ...ASSIGNED,
      eventType: "entity.due_date_approaching",
    });
    expect(sent()[0]).toEqual(
      expect.objectContaining({
        templateId: "ticket_sla_alert",
        components: body("Printer not working", "Due on Fri 13 Nov"),
      }),
    );
  });

  it("writes the due date in the configured timezone", () => {
    // 20:00 UTC on 12 Nov is already 13 Nov in India
    expect(dueDateText(new Date("2026-11-12T20:00:00Z"), "Asia/Kolkata")).toBe(
      "Due on Fri 13 Nov",
    );
  });

  it.each([
    ["an event with no WhatsApp alert", { eventType: "entity.updated" }],
    ["a job queued before alerts had types", { eventType: undefined }],
  ])("queues nothing for %s", async (_label, extra) => {
    await processWhatsAppAlert({ ...ASSIGNED, ...extra });
    expect(queued).toEqual([]);
  });

  it("queues for everyone involved who agreed, by user id", async () => {
    state.consents = { "u-bob": BOB, "u-carol": CAROL };
    await processWhatsAppAlert(ASSIGNED);
    expect(sent().map((s) => s.userId)).toEqual(["u-bob", "u-carol"]);
  });

  it("falls back to 'your ticket' when the ticket has no title", async () => {
    state.ticket.fields = {};
    await processWhatsAppAlert(ASSIGNED);
    expect(sent()[0]?.components).toEqual(body("your ticket", "High"));
  });

  it.each([
    ["the server has WhatsApp off", () => (state.available = false)],
    [
      "the organisation has no WhatsApp credentials",
      () => (state.credentials = false),
    ],
    ["nobody involved turned alerts on", () => (state.consents = {})],
    ["the notification has no recipients", () => (state.recipientIds = [])],
    ["the tenant is not active", () => (state.tenantActive = false)],
  ])("queues nothing when %s", async (_label, arrange) => {
    arrange();
    await processWhatsAppAlert(ASSIGNED);
    expect(queued).toEqual([]);
  });

  it("queues a person the same alert at most once per ticket within the cooldown", async () => {
    await processWhatsAppAlert(ASSIGNED);
    await processWhatsAppAlert({ ...ASSIGNED, notificationId: "n-2" });
    expect(queued).toHaveLength(1);
  });

  it("keeps the cooldown per kind of alert, so a mention right after an assignment still goes out", async () => {
    await processWhatsAppAlert(ASSIGNED);
    await processWhatsAppAlert({
      ...ASSIGNED,
      notificationId: "n-2",
      eventType: "comment.mentioned",
    });
    expect(sent().map((s) => s.templateId)).toEqual([
      "ticket_assigned_high",
      "ticket_mention_high",
    ]);
  });

  it("keeps the cooldown per person, so someone new still gets the alert", async () => {
    await processWhatsAppAlert(ASSIGNED);
    state.consents = { "u-bob": BOB, "u-carol": CAROL };
    await processWhatsAppAlert({ ...ASSIGNED, notificationId: "n-2" });
    expect(sent().map((s) => s.userId)).toEqual(["u-bob", "u-carol"]);
  });

  it("lets a retry of the same notification through the cooldown", async () => {
    state.queueFails = 1;
    await expect(processWhatsAppAlert(ASSIGNED)).rejects.toThrow("redis down");
    await processWhatsAppAlert(ASSIGNED);
    expect(queued).toHaveLength(1);
  });

  it("has no cooldown when it is set to 0", async () => {
    env.NOTIFY_WHATSAPP_COOLDOWN_MINUTES = 0;
    await processWhatsAppAlert(ASSIGNED);
    await processWhatsAppAlert({ ...ASSIGNED, notificationId: "n-2" });
    expect(queued).toHaveLength(2);
  });

  it("queues nothing and does not retry when no template is configured", async () => {
    org.templates = {};
    await expect(processWhatsAppAlert(ASSIGNED)).resolves.toBeUndefined();
    expect(queued).toEqual([]);
  });
});

describe("processWhatsAppAlert — ticket name off (the default, ADR-025 OQ-5 (c))", () => {
  beforeEach(() => {
    state.ticketName = false;
  });

  it("queues no ticket name, only the short id and severity", async () => {
    org.templates["ticket.assigned"] = {
      templateId: "ticket_assigned_short",
      language: "en",
      variables: ["ticket.short_id", "ticket.severity"],
    };
    await processWhatsAppAlert(ASSIGNED);
    expect(queued[0]?.values).not.toHaveProperty("ticket.name");
    expect(JSON.stringify(queued)).not.toContain("Printer not working");
    expect(sent()[0]?.components).toEqual(body("#22222222", "High"));
  });

  it("skips (and does not retry) an alert whose template needs the ticket name", async () => {
    await expect(processWhatsAppAlert(ASSIGNED)).resolves.toBeUndefined();
    expect(queued).toEqual([]);
  });
});
