/**
 * Unit tests for the WhatsApp alert flush: per-person collect window,
 * spacing between sends and the bundled message. Redis, NMS and BullMQ are
 * mocked (an in-memory Redis covering the commands used).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type * as NotificationsModule from "@platform/notifications";
import type * as MembershipModule from "./whatsapp-membership.js";

type Template = {
  templateId: string;
  language: string;
  variables: string[];
  button?: string;
};

const { env, org, nms, lists, strings, flushQueue, state, workers } =
  vi.hoisted(() => ({
    // The options each worker is built with, by queue name.
    workers: new Map<
      string,
      {
        settings?: {
          backoffStrategy?: (
            attemptsMade: number,
            type?: string,
            err?: Error,
          ) => number;
        };
      }
    >(),
    state: {
      available: true,
      // The platform-wide outbound kill switch (platform_settings);
      // "unreadable" = the lookup fails.
      outbound: true as boolean | "unreadable",
      credentials: true,
      orgEnabled: true,
      active: true,
      // The user's consent at send time: their number, or null once they
      // withdrew, declined a new policy version or were erased.
      phone: "+918744810119" as string | null,
      ticketName: false,
      // Users still in the organisation; null = Zitadel could not be read.
      members: new Set(["u-bob"]) as Set<string> | null,
    },
    // The organisation's template mapping (tenant_messaging_credentials.templates).
    org: { templates: {} as Record<string, Template> },
    env: {
      NOTIFY_WHATSAPP_BUNDLE_WINDOW_SECONDS: 120,
      NOTIFY_WHATSAPP_BUNDLE_THRESHOLD: 3,
      NOTIFY_WHATSAPP_SEND_GAP_SECONDS: 6,
    },
    nms: { send: vi.fn() },
    lists: new Map<string, string[]>(),
    strings: new Map<string, string>(),
    flushQueue: { add: vi.fn() },
  }));

vi.mock("@platform/telemetry", () => ({
  Worker: class {
    constructor(name: string, _processor: unknown, opts: object) {
      workers.set(name, opts);
    }
    on = vi.fn();
    close = vi.fn().mockResolvedValue(undefined);
  },
  Queue: class {},
}));

vi.mock("./queues.js", () => ({
  connection: {},
  notifyWhatsAppFlushQueue: flushQueue,
}));

vi.mock("@platform/config", () => ({ env }));

vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@platform/redis", () => {
  const redis = {
    rpush: (key: string, value: string) => {
      const list = lists.get(key) ?? [];
      list.push(value);
      lists.set(key, list);
      return Promise.resolve(list.length);
    },
    expire: () => Promise.resolve(1),
    set: (key: string, value: string, ...args: unknown[]) => {
      if (args.includes("NX") && strings.has(key)) return Promise.resolve(null);
      strings.set(key, value);
      return Promise.resolve("OK");
    },
    get: (key: string) => Promise.resolve(strings.get(key) ?? null),
    exists: (key: string) => Promise.resolve(lists.has(key) ? 1 : 0),
    lrange: (key: string) => Promise.resolve([...(lists.get(key) ?? [])]),
    del: (key: string) => {
      const had = lists.delete(key) || strings.delete(key);
      return Promise.resolve(had ? 1 : 0);
    },
    multi: () => {
      const ops: Array<() => [Error | null, unknown]> = [];
      const chain = {
        del: (key: string) => {
          ops.push(() => [
            null,
            strings.delete(key) || lists.delete(key) ? 1 : 0,
          ]);
          return chain;
        },
        rename: (from: string, to: string) => {
          ops.push(() => {
            const list = lists.get(from);
            if (list === undefined) return [new Error("ERR no such key"), null];
            lists.delete(from);
            lists.set(to, list);
            return [null, "OK"];
          });
          return chain;
        },
        exec: () => Promise.resolve(ops.map((op) => op())),
      };
      return chain;
    },
  };
  return { getRedis: () => redis };
});

vi.mock("./tenant-guard.js", () => ({
  validateActiveTenant: () => Promise.resolve(state.active),
}));

vi.mock("@platform/db", () => ({
  withTenantContext: (_tenantId: string, fn: (tx: unknown) => unknown) =>
    fn({}),
  // Fail-closed, as in @platform/db: an unreadable switch reads as off.
  isOutboundNotificationsEnabled: () =>
    Promise.resolve(state.outbound === true),
  readOutboundNotificationsEnabled: () =>
    state.outbound === "unreadable"
      ? Promise.reject(new Error("platform_settings unreadable"))
      : Promise.resolve(state.outbound),
}));

vi.mock("./whatsapp-membership.js", async (importOriginal) => {
  const actual = await importOriginal<typeof MembershipModule>();
  return {
    ...actual,
    getWhatsAppMemberIds: () => Promise.resolve(state.members),
  };
});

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
    getWhatsAppSendTarget: () =>
      Promise.resolve({
        phone: state.orgEnabled ? state.phone : null,
        ticketName: state.ticketName,
      }),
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

const { NmsError, buildNmsIdempotencyKey } =
  await import("@platform/notifications");
const { queueWhatsAppAlert, flushWhatsAppAlerts, bundleTicketIds } =
  await import("./whatsapp-alert-flush.js");
const { WHATSAPP_FLUSH_JOB_OPTIONS } =
  await import("./whatsapp-flush-options.js");

const TENANT = "11111111-1111-4111-8111-111111111111";
const BOB = "+918744810119";
const JOB = "flush-job-1";

function alert(
  n: number,
  alertKey = "ticket.assigned",
): Parameters<typeof queueWhatsAppAlert>[1] {
  return {
    notificationId: `n-${n}`,
    alertKey,
    values: {
      "ticket.short_id": `#i-${n}`,
      "ticket.name": `Ticket ${n}`,
      "ticket.severity": "High",
    },
    userId: "u-bob",
    instanceId: `i-${n}`,
  };
}

async function queue(...items: Array<ReturnType<typeof alert>>): Promise<void> {
  for (const item of items) await queueWhatsAppAlert(TENANT, item);
}

const BUNDLE: Template = {
  templateId: "ticket_alerts_bundle",
  language: "en",
  variables: [
    "bundle.total",
    "bundle.ticket_count",
    "bundle.assigned",
    "bundle.reopened",
    "bundle.due",
    "bundle.mentioned",
    "bundle.ticket_ids",
  ],
};

const wait = vi.fn((_ms: number) => Promise.resolve());

beforeEach(() => {
  state.available = true;
  state.outbound = true;
  state.credentials = true;
  state.orgEnabled = true;
  state.active = true;
  state.phone = BOB;
  state.ticketName = false;
  state.members = new Set(["u-bob"]);
  env.NOTIFY_WHATSAPP_BUNDLE_WINDOW_SECONDS = 120;
  env.NOTIFY_WHATSAPP_BUNDLE_THRESHOLD = 3;
  env.NOTIFY_WHATSAPP_SEND_GAP_SECONDS = 6;
  org.templates = {
    "ticket.assigned": {
      templateId: "ticket_assigned_high",
      language: "en",
      variables: ["ticket.short_id", "ticket.severity"],
    },
    "ticket.mentioned": {
      templateId: "ticket_mention_high",
      language: "en",
      variables: ["ticket.short_id", "ticket.severity"],
    },
    "ticket.reopened": {
      templateId: "ticket_reopened_named",
      language: "en",
      variables: ["ticket.name", "ticket.severity"],
    },
    "ticket.bundle": BUNDLE,
  };
  lists.clear();
  strings.clear();
  flushQueue.add.mockReset().mockResolvedValue(undefined);
  nms.send
    .mockReset()
    .mockResolvedValue({ taskId: "task-1", requestId: "r", duplicate: false });
  wait.mockClear();
});

describe("queueWhatsAppAlert", () => {
  it("opens one collect window per person: every alert in it lands on the same delayed flush job", async () => {
    await queue(alert(1), alert(2));
    expect(flushQueue.add).toHaveBeenCalledTimes(2);
    const [first, second] = flushQueue.add.mock.calls;
    expect(first?.[2]).toEqual(expect.objectContaining({ delay: 120_000 }));
    expect(first?.[2].jobId).toBe(second?.[2].jobId);
    expect(first?.[1]).toEqual({ tenantId: TENANT, userId: "u-bob" });
  });

  it("sends right away when the window is 0", async () => {
    env.NOTIFY_WHATSAPP_BUNDLE_WINDOW_SECONDS = 0;
    await queue(alert(1));
    expect(flushQueue.add.mock.calls[0]?.[2]).toEqual(
      expect.objectContaining({ delay: 0 }),
    );
  });
});

describe("flushWhatsAppAlerts", () => {
  it("below the threshold, sends each alert on its own with the gap between them", async () => {
    await queue(alert(1), alert(2));
    await flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait);
    expect(nms.send.mock.calls.map((c) => c[0].idempotencyKey)).toEqual([
      buildNmsIdempotencyKey("n-1", BOB),
      buildNmsIdempotencyKey("n-2", BOB),
    ]);
    expect(wait).toHaveBeenCalledTimes(1);
    expect(wait).toHaveBeenCalledWith(6_000);
  });

  it("at the threshold, sends one bundled message with the count per kind", async () => {
    await queue(alert(1), alert(2), alert(3, "ticket.mentioned"));
    await flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait);
    expect(nms.send).toHaveBeenCalledTimes(1);
    expect(nms.send).toHaveBeenCalledWith(
      expect.objectContaining({
        recipient: BOB,
        templateId: "ticket_alerts_bundle",
        components: [
          {
            type: "body",
            parameters: ["3", "3", "2", "0", "0", "1", "#i-1, #i-2, #i-3"].map(
              (text) => ({
                type: "text",
                text,
              }),
            ),
          },
        ],
        idempotencyKey: buildNmsIdempotencyKey(
          `bundle:${TENANT}:u-bob:${JOB}`,
          BOB,
        ),
      }),
    );
    expect(wait).not.toHaveBeenCalled();
  });

  it("lists the tickets involved once each, then 'and N more'", () => {
    expect(bundleTicketIds(["aaaaaaaa-1", "bbbbbbbb-2", "aaaaaaaa-1"])).toBe(
      "#aaaaaaaa, #bbbbbbbb",
    );
    const many = Array.from(
      { length: 13 },
      (_, i) => `${String(i).padStart(8, "0")}-x`,
    );
    expect(bundleTicketIds(many)).toBe(
      `${many
        .slice(0, 10)
        .map((id) => `#${id.slice(0, 8)}`)
        .join(", ")} and 3 more`,
    );
  });

  it("sends one by one when no bundle template is configured", async () => {
    delete org.templates["ticket.bundle"];
    await queue(alert(1), alert(2), alert(3));
    await flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait);
    expect(nms.send).toHaveBeenCalledTimes(3);
    expect(wait).toHaveBeenCalledTimes(2);
  });

  it("sends an alert queued twice (a retried alert job) only once", async () => {
    await queue(alert(1), alert(1));
    await flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait);
    expect(nms.send).toHaveBeenCalledTimes(1);
  });

  it("closes the window, so the next alert opens a new one", async () => {
    await queue(alert(1));
    await flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait);
    await queue(alert(2));
    const [first, second] = flushQueue.add.mock.calls;
    expect(second?.[2].jobId).not.toBe(first?.[2].jobId);
  });

  it("does nothing when there is nothing pending", async () => {
    await flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait);
    expect(nms.send).not.toHaveBeenCalled();
  });

  it("does nothing while WhatsApp is off on the server", async () => {
    state.available = false;
    await queue(alert(1));
    await flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait);
    expect(nms.send).not.toHaveBeenCalled();
  });

  it("drops what was collected when outbound notifications were turned off after queueing", async () => {
    await queue(alert(1), alert(2));
    state.outbound = false;
    await flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait);
    expect(nms.send).not.toHaveBeenCalled();
    expect(lists.size).toBe(0);
  });

  it("keeps what was collected and fails for a retry when the kill switch cannot be read", async () => {
    await queue(alert(1), alert(2));
    state.outbound = "unreadable";
    await expect(
      flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait),
    ).rejects.toThrow("platform_settings unreadable");
    expect(nms.send).not.toHaveBeenCalled();

    // The retry finds the alerts it took and sends them.
    state.outbound = true;
    await flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait);
    expect(nms.send).toHaveBeenCalled();
  });

  it("drops what was collected when an admin turned WhatsApp off for the organisation", async () => {
    await queue(alert(1));
    state.orgEnabled = false;
    await flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait);
    expect(nms.send).not.toHaveBeenCalled();
  });

  it("drops what was collected when the organisation removed its WhatsApp credentials", async () => {
    await queue(alert(1));
    state.credentials = false;
    await flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait);
    expect(nms.send).not.toHaveBeenCalled();
  });

  it("skips an alert NMS refuses, without retrying, and still sends the rest", async () => {
    nms.send.mockRejectedValueOnce(new NmsError("RECIPIENT_NOT_OPTED_IN", 422));
    await queue(alert(1), alert(2));
    await expect(
      flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait),
    ).resolves.toBeUndefined();
    expect(nms.send).toHaveBeenCalledTimes(2);
  });

  it("skips an alert whose template is gone, without retrying", async () => {
    await queue(alert(1, "ticket.sla"), alert(2));
    await flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait);
    expect(nms.send.mock.calls.map((c) => c[0].templateId)).toEqual([
      "ticket_assigned_high",
    ]);
  });

  it("on a rate limit, sends the others, throws, and the retry resends from the same taken list", async () => {
    nms.send.mockRejectedValueOnce(new NmsError("RATE_LIMIT_EXCEEDED", 429));
    await queue(alert(1), alert(2));
    await expect(
      flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait),
    ).rejects.toBeInstanceOf(NmsError);
    expect(nms.send).toHaveBeenCalledTimes(2);

    // The retry (same job id) finds the list it already took.
    await flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait);
    expect(nms.send.mock.calls.map((c) => c[0].idempotencyKey)).toEqual([
      buildNmsIdempotencyKey("n-1", BOB),
      buildNmsIdempotencyKey("n-2", BOB),
      buildNmsIdempotencyKey("n-1", BOB),
      buildNmsIdempotencyKey("n-2", BOB),
    ]);

    // Done: the taken list is gone, a third run sends nothing.
    await flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait);
    expect(nms.send).toHaveBeenCalledTimes(4);
  });
});

describe("flush retries (#1409)", () => {
  const flush = (): Promise<void> =>
    flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait);
  const waitAfter = (attemptsMade: number, err: Error): number | undefined =>
    workers
      .get("notify-whatsapp-flush")
      ?.settings?.backoffStrategy?.(attemptsMade, "custom", err);

  it("waits as long as NMS asked before the next attempt", () => {
    expect(
      waitAfter(1, new NmsError("RATE_LIMIT_EXCEEDED", 429, 300_000)),
    ).toBe(300_000);
  });

  it("uses the usual wait when the error names none", () => {
    expect(waitAfter(1, new NmsError("NETWORK_ERROR", undefined))).toBe(5_000);
    expect(waitAfter(2, new Error("Zitadel unreachable"))).toBe(10_000);
  });

  it.each([
    ["first", [300_000, undefined]],
    ["last", [undefined, 300_000]],
  ])(
    "keeps the longest wait NMS asked for when it came with the %s alert",
    async (_which, retryAfter) => {
      for (const ms of retryAfter) {
        nms.send.mockRejectedValueOnce(
          new NmsError("RATE_LIMIT_EXCEEDED", 429, ms),
        );
      }
      await queue(alert(1), alert(2));
      await expect(flush()).rejects.toMatchObject({ retryAfterMs: 300_000 });
    },
  );

  it("sends what was collected after an outage that lasted until the last attempt", async () => {
    await queue(alert(1));
    nms.send.mockRejectedValue(new NmsError("NETWORK_ERROR", undefined));
    for (let i = 1; i < WHATSAPP_FLUSH_JOB_OPTIONS.attempts; i++) {
      await expect(flush()).rejects.toBeInstanceOf(NmsError);
    }
    nms.send.mockReset().mockResolvedValue({
      taskId: "task-1",
      requestId: "r",
      duplicate: false,
    });
    await flush();
    expect(nms.send).toHaveBeenCalledTimes(1);
    expect(lists.size).toBe(0);
  });
});

describe("flushWhatsAppAlerts — consent read at send time (ADR-025 Decisions 4, 5)", () => {
  it("queues no phone number: the pending list holds the user id only", async () => {
    await queue(alert(1));
    const stored = [...lists.values()].flat().join(" ");
    expect(stored).toContain("u-bob");
    expect(stored).not.toContain(BOB);
    expect(stored).not.toContain("phone");
    expect(flushQueue.add.mock.calls[0]?.[1]).toEqual({
      tenantId: TENANT,
      userId: "u-bob",
    });
  });

  it("sends nothing to a user who withdrew while the alerts were collected", async () => {
    await queue(alert(1), alert(2));
    state.phone = null;
    await flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait);
    expect(nms.send).not.toHaveBeenCalled();
    // The taken list is gone too.
    expect(lists.size).toBe(0);
  });

  it("sends nothing to a user erased while the alerts were collected, even at the bundle threshold", async () => {
    await queue(alert(1), alert(2), alert(3));
    state.phone = null;
    await flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait);
    expect(nms.send).not.toHaveBeenCalled();
    expect(lists.size).toBe(0);
  });

  it("drops what was collected when the tenant is no longer active", async () => {
    await queue(alert(1));
    state.active = false;
    await flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait);
    expect(nms.send).not.toHaveBeenCalled();
    expect(lists.size).toBe(0);
  });

  it("sends to the number the user has agreed to now, not when queued", async () => {
    await queue(alert(1));
    state.phone = "+919000000001";
    await flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait);
    expect(nms.send).toHaveBeenCalledWith(
      expect.objectContaining({
        recipient: "+919000000001",
        idempotencyKey: buildNmsIdempotencyKey("n-1", "+919000000001"),
      }),
    );
  });
});

describe("flushWhatsAppAlerts — only people still in the organisation (owner decision 2026-12-10)", () => {
  it("sends nothing to a user removed from the organisation while the alerts were collected", async () => {
    await queue(alert(1), alert(2));
    state.members = new Set(["u-someone-else"]);
    await flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait);
    expect(nms.send).not.toHaveBeenCalled();
    expect(lists.size).toBe(0);
  });

  it("sends again once the user is back in the organisation", async () => {
    state.members = new Set(["u-someone-else"]);
    await queue(alert(1));
    await flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait);
    expect(nms.send).not.toHaveBeenCalled();

    state.members = new Set(["u-bob"]);
    await queue(alert(2));
    await flushWhatsAppAlerts(
      { tenantId: TENANT, userId: "u-bob" },
      "flush-job-2",
      wait,
    );
    expect(nms.send).toHaveBeenCalledTimes(1);
    expect(nms.send).toHaveBeenCalledWith(
      expect.objectContaining({ recipient: BOB }),
    );
  });

  it("retries, sending nothing and keeping the alerts, when membership cannot be read", async () => {
    await queue(alert(1));
    state.members = null;
    await expect(
      flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait),
    ).rejects.toThrow(/membership/);
    expect(nms.send).not.toHaveBeenCalled();

    // The retry finds the same taken list and sends once Zitadel answers.
    state.members = new Set(["u-bob"]);
    await flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait);
    expect(nms.send).toHaveBeenCalledTimes(1);
  });
});

describe("flushWhatsAppAlerts — ticket name (ADR-025 OQ-5 (c))", () => {
  it("does not send the ticket name while the organisation's option is off", async () => {
    await queue(alert(1, "ticket.reopened"));
    await flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait);
    // The template needs the name, so the alert is skipped, not sent without it.
    expect(nms.send).not.toHaveBeenCalled();
  });

  it("sends the ticket name when the option is on", async () => {
    state.ticketName = true;
    await queue(alert(1, "ticket.reopened"));
    await flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait);
    expect(JSON.stringify(nms.send.mock.calls[0]?.[0])).toContain("Ticket 1");
  });

  it("never sends the name in a template without it", async () => {
    state.ticketName = true;
    await queue(alert(1));
    await flushWhatsAppAlerts({ tenantId: TENANT, userId: "u-bob" }, JOB, wait);
    expect(JSON.stringify(nms.send.mock.calls[0]?.[0])).not.toContain(
      "Ticket 1",
    );
  });
});
