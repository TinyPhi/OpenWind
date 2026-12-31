import { describe, it, expect, vi, beforeEach } from "vitest";
import type { TriggerEvent } from "../event-schemas.js";

const insertedRows: Array<{ table: unknown; values: unknown }> = [];

const dbMock = {
  insert: (table: unknown) => ({
    values: (values: unknown) => {
      insertedRows.push({ table, values });
      return { onConflictDoNothing: () => Promise.resolve(undefined) };
    },
  }),
};

let outboundEnabled = true;
vi.mock("@platform/db", () => ({
  notifications: "notifications_table",
  notificationRecipients: "notification_recipients_table",
  outboxEvents: "outbox_events_table",
  isOutboundNotificationsEnabled: () => Promise.resolve(outboundEnabled),
}));

const mockLoggerWarn = vi.fn();
vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: mockLoggerWarn, error: vi.fn() },
}));

vi.mock("../ssrf-guard.js", () => ({
  validateWebhookUrl: vi.fn().mockResolvedValue("1.2.3.4"),
}));

vi.mock("@platform/config", () => ({
  env: {
    APP_URL: "https://platform.example.com",
    SSRF_BLOCK_CIDRS: [],
  },
}));

const handoffs = () =>
  insertedRows.filter((r) => r.table === "outbox_events_table");

const { executeNotifyAction } = await import("./notify.js");

const EVENT = {} as TriggerEvent;
const RULE_ID = "rule-aaa";
const EXEC_ID = "exec-bbb";

describe("executeNotifyAction", () => {
  beforeEach(() => {
    insertedRows.length = 0;
    outboundEnabled = true;
  });

  it("skips and warns when no recipientId is configured", async () => {
    await executeNotifyAction(dbMock as never, "t-1", RULE_ID, EXEC_ID, EVENT, {
      channel: ["email"],
    } as never);
    expect(insertedRows).toHaveLength(0);
    expect(mockLoggerWarn).toHaveBeenCalled();
  });

  it("writes a notification + recipient row using the rule's own config content", async () => {
    await executeNotifyAction(dbMock as never, "t-1", RULE_ID, EXEC_ID, EVENT, {
      recipientId: "u-target",
      payload: { title: "Custom title", body: "Custom body", link: "/x" },
    } as never);

    expect(insertedRows).toHaveLength(3);
    expect(insertedRows[0]?.table).toBe("notifications_table");
    expect(insertedRows[0]?.values).toMatchObject({
      tenantId: "t-1",
      type: "automation.notify",
      title: "Custom title",
      body: "Custom body",
      link: "/x",
    });
    expect(insertedRows[1]?.table).toBe("notification_recipients_table");
    expect(insertedRows[1]?.values).toMatchObject({
      tenantId: "t-1",
      userId: "u-target",
    });
  });

  it("derives a stable notificationId across retries when outboxEventId is provided (#228)", async () => {
    const OUTBOX_ID = "outbox-evt-stable-aaa";
    // Simulate first attempt: execId-1
    await executeNotifyAction(
      dbMock as never,
      "t-1",
      RULE_ID,
      "exec-attempt-1",
      EVENT,
      { recipientId: "u-target" } as never,
      OUTBOX_ID,
    );
    const idFirst = (insertedRows[0]?.values as { id?: string })?.id;

    insertedRows.length = 0;
    // Simulate BullMQ retry: different execId, same outboxEventId → same notificationId
    await executeNotifyAction(
      dbMock as never,
      "t-1",
      RULE_ID,
      "exec-attempt-2",
      EVENT,
      { recipientId: "u-target" } as never,
      OUTBOX_ID,
    );
    const idSecond = (insertedRows[0]?.values as { id?: string })?.id;

    expect(idFirst).toBe(idSecond);
    expect(idFirst).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it("keeps the id of a rule's first notify action to a person what it was before repeats got their own", async () => {
    await executeNotifyAction(
      dbMock as never,
      "t-1",
      RULE_ID,
      EXEC_ID,
      EVENT,
      { recipientId: "u-target" } as never,
      "outbox-1",
      0,
    );
    // sha256("t-1:rule-aaa:outbox-1:u-target"), shaped as a UUID. A retry that spans an upgrade must
    // find the notification the first attempt saved.
    expect((insertedRows[0]?.values as { id?: string })?.id).toBe(
      "f90a3426-db53-4da5-87ea-ca7e2eb12088",
    );
  });

  it("never gives a repeat the id of another recipient's first notification", async () => {
    for (const [recipientId, repeatIndex] of [
      ["x", 1],
      ["x:1", 0],
    ] as const) {
      await executeNotifyAction(
        dbMock as never,
        "t-1",
        RULE_ID,
        EXEC_ID,
        EVENT,
        { recipientId } as never,
        "outbox-1",
        repeatIndex,
      );
    }
    const ids = insertedRows
      .filter((r) => r.table === "notifications_table")
      .map((r) => (r.values as { id: string }).id);
    expect(new Set(ids).size).toBe(2);
  });

  it("saves and hands out a second notify action to the same person on its own", async () => {
    for (const repeatIndex of [0, 1]) {
      await executeNotifyAction(
        dbMock as never,
        "t-1",
        RULE_ID,
        EXEC_ID,
        EVENT,
        { recipientId: "u-target" } as never,
        "outbox-1",
        repeatIndex,
      );
    }
    const handedOut = handoffs().map(
      (r) =>
        (r.values as { payload: { notificationId: string } }).payload
          .notificationId,
    );
    expect(new Set(handedOut).size).toBe(2);
  });

  it("falls back to execId when no outboxEventId — same execId still stable", async () => {
    await executeNotifyAction(dbMock as never, "t-1", RULE_ID, EXEC_ID, EVENT, {
      recipientId: "u-target",
    } as never);
    const idFirst = (insertedRows[0]?.values as { id?: string })?.id;

    insertedRows.length = 0;
    await executeNotifyAction(dbMock as never, "t-1", RULE_ID, EXEC_ID, EVENT, {
      recipientId: "u-target",
    } as never);
    const idSecond = (insertedRows[0]?.values as { id?: string })?.id;

    expect(idFirst).toBe(idSecond);
    expect(idFirst).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it("produces different ids for different outboxEventIds (different logical events)", async () => {
    await executeNotifyAction(
      dbMock as never,
      "t-1",
      RULE_ID,
      EXEC_ID,
      EVENT,
      { recipientId: "u-target" } as never,
      "outbox-evt-aaa",
    );
    const idA = (insertedRows[0]?.values as { id?: string })?.id;

    insertedRows.length = 0;
    await executeNotifyAction(
      dbMock as never,
      "t-1",
      RULE_ID,
      EXEC_ID,
      EVENT,
      { recipientId: "u-target" } as never,
      "outbox-evt-bbb",
    );
    const idB = (insertedRows[0]?.values as { id?: string })?.id;

    expect(idA).not.toBe(idB);
  });

  it("falls back to generic title/body when the rule config doesn't provide them", async () => {
    await executeNotifyAction(dbMock as never, "t-1", RULE_ID, EXEC_ID, EVENT, {
      recipientId: "u-target",
    } as never);

    expect(insertedRows[0]?.values).toMatchObject({
      title: "Notification",
      body: "You have a new notification",
      link: null,
    });
  });

  it("asks for the outbound handoff with an outbox row for this notification (#1695)", async () => {
    await executeNotifyAction(dbMock as never, "t-1", RULE_ID, EXEC_ID, EVENT, {
      recipientId: "u-target",
    } as never);

    expect(handoffs()).toHaveLength(1);
    expect(handoffs()[0]?.values).toMatchObject({
      tenantId: "t-1",
      eventType: "notification.outbound_requested",
      payload: {
        notificationId: (insertedRows[0]?.values as { id: string }).id,
      },
      notifiedDeliveredAt: expect.any(Date),
    });
  });

  it("asks for no handoff when the global kill switch is disabled, but still delivers in-app", async () => {
    outboundEnabled = false;
    await executeNotifyAction(dbMock as never, "t-1", RULE_ID, EXEC_ID, EVENT, {
      recipientId: "u-target",
    } as never);

    expect(handoffs()).toHaveLength(0);
    expect(insertedRows).toHaveLength(2);
  });

  describe("link validation", () => {
    it("allows relative links starting with /", async () => {
      const { validateNotifyLink } = await import("./notify.js");
      await expect(
        validateNotifyLink("/entities/abc"),
      ).resolves.toBeUndefined();
    });

    it("allows absolute links matching APP_URL's host or subdomain", async () => {
      const { validateNotifyLink } = await import("./notify.js");
      await expect(
        validateNotifyLink("https://platform.example.com/entities/abc"),
      ).resolves.toBeUndefined();
      await expect(
        validateNotifyLink("https://sub.platform.example.com/entities/abc"),
      ).resolves.toBeUndefined();
    });

    it("blocks absolute links to other domains", async () => {
      const { validateNotifyLink } = await import("./notify.js");
      await expect(
        validateNotifyLink("https://google.com/entities/abc"),
      ).rejects.toThrow();
    });

    it("blocks absolute links matching SSRF blocked ranges", async () => {
      const { validateNotifyLink } = await import("./notify.js");
      const { validateWebhookUrl } = await import("../ssrf-guard.js");
      vi.mocked(validateWebhookUrl).mockRejectedValueOnce(
        new Error("SSRF_BLOCKED"),
      );
      await expect(
        validateNotifyLink("https://platform.example.com/entities/abc"),
      ).rejects.toThrow();
    });
  });
});
