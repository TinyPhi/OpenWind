/**
 * Unit tests for the WhatsApp ticket summary. DB, NMS and BullMQ are mocked;
 * these cover what each user is sent, who is skipped, and the schedule.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type * as NotificationsModule from "@platform/notifications";
import type * as TenantSweepModule from "./tenant-sweep.js";
import type * as MembershipModule from "./whatsapp-membership.js";

type Counts = {
  open: number;
  high: number;
  overdue: number;
  due_upcoming: number;
  new_assigned: number;
  severity_up: number;
};

type Target = {
  userId: string;
  phone: string;
  schedule: Record<string, unknown> | null;
};

const { state, org, env, nms, queue, sweep, store, worker } = vi.hoisted(
  () => ({
    // Redis: what the sweeps remember between runs.
    store: new Map<string, string>(),
    // The function BullMQ calls for each job.
    worker: {
      process: undefined as
        | ((job: { id?: string }) => Promise<void>)
        | undefined,
    },
    sweep: { listed: 0 },
    state: {
      available: true,
      credentials: true,
      // Tenants whose credentials cannot be decrypted.
      unreadable: [] as string[],
      // The outbound kill switch; "unreadable" = the lookup fails.
      outbound: true as boolean | "unreadable",
      // Tenants whose consent read fails (one tenant must not stop the rest).
      failingTenants: new Set<string>(),
      tenants: [{ id: "t-1", trialEndsAt: null }] as Array<{
        id: string;
        trialEndsAt: Date | null;
      }>,
      recipients: [
        { userId: "u-bob", phone: "+918744810119", schedule: null },
      ] as Target[],
      counts: {} as Record<string, Counts>,
      // Users still in the organisation; null = Zitadel could not be read.
      members: new Set(["u-bob"]) as Set<string> | null,
    },
    // The organisation's template mapping (tenant_messaging_credentials.templates).
    org: {
      templates: {
        "ticket.summary": {
          templateId: "ticket_summary",
          language: "en",
          variables: [
            "summary.date",
            "summary.open",
            "summary.high",
            "summary.overdue",
            "summary.due_period",
            "summary.due_upcoming",
            "summary.period",
            "summary.new_assigned",
            "summary.severity_up",
          ],
        },
      } as Record<
        string,
        { templateId: string; language: string; variables: string[] }
      >,
    },
    env: {
      NOTIFY_WHATSAPP_ENABLED: true,
      NOTIFY_WHATSAPP_SUMMARY_CRON: "0 10 * * 1",
      NOTIFY_WHATSAPP_SUMMARY_TIMEZONE: "Asia/Kolkata",
    },
    nms: { send: vi.fn() },
    queue: { upsertJobScheduler: vi.fn(), removeJobScheduler: vi.fn() },
  }),
);

vi.mock("@platform/telemetry", () => ({
  Worker: class {
    constructor(_name: string, process: typeof worker.process) {
      worker.process = process;
    }
    on = vi.fn();
    close = vi.fn().mockResolvedValue(undefined);
  },
}));
vi.mock("./queues.js", () => ({
  connection: {},
  notifyWhatsAppSummaryQueue: queue,
}));
vi.mock("@platform/redis", () => ({
  getRedis: () => ({
    get: (key: string) => Promise.resolve(store.get(key) ?? null),
    set: (key: string, value: string | number) => {
      store.set(key, String(value));
      return Promise.resolve("OK");
    },
    del: (key: string) => Promise.resolve(store.delete(key) ? 1 : 0),
  }),
}));
vi.mock("./tenant-guard.js", () => ({
  validateActiveTenant: () => Promise.resolve(true),
}));
vi.mock("@platform/auth", () => ({ isTenantTrialActive: () => true }));
vi.mock("./whatsapp-membership.js", async (importOriginal) => {
  const actual = await importOriginal<typeof MembershipModule>();
  return {
    ...actual,
    getWhatsAppMemberIds: () => Promise.resolve(state.members),
  };
});
// The real helpers, counting the tenant listing so the test can see the
// sweep reads tenants through them (ADR-025 Implementation plan item 10).
vi.mock("./tenant-sweep.js", async (importOriginal) => {
  const actual = await importOriginal<typeof TenantSweepModule>();
  return {
    ...actual,
    listSweepTenants: (...args: Parameters<typeof actual.listSweepTenants>) => {
      sweep.listed += 1;
      return actual.listSweepTenants(...args);
    },
  };
});
vi.mock("@platform/config", () => ({ env }));
vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

let currentUser = "";
vi.mock("@platform/db", () => ({
  db: {
    select: () => ({
      from: () => ({ where: () => Promise.resolve(state.tenants) }),
    }),
  },
  tenants: {},
  // Fail-closed, as in @platform/db: an unreadable switch reads as off.
  isOutboundNotificationsEnabled: () =>
    Promise.resolve(state.outbound === true),
  readOutboundNotificationsEnabled: () =>
    state.outbound === "unreadable"
      ? Promise.reject(new Error("platform_settings unreadable"))
      : Promise.resolve(state.outbound),
  withTenantContext: (_t: string, fn: (tx: unknown) => unknown) =>
    fn({
      execute: () => Promise.resolve([state.counts[currentUser]]),
    }),
}));

vi.mock("@platform/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof NotificationsModule>();
  return {
    ...actual,
    isWhatsAppServerEnabled: () => state.available,
    // The organisation's own key and mapping; null = no credentials saved.
    loadWhatsAppSender: (tenantId: string) =>
      state.unreadable.includes(tenantId)
        ? Promise.reject(new Error("transit unavailable"))
        : Promise.resolve(
            state.available && state.credentials
              ? { client: nms, templates: org.templates }
              : null,
          ),
    getWhatsAppCredentialsMetadata: () =>
      Promise.resolve(state.credentials ? { templates: org.templates } : null),
    getAllWhatsAppSummaryTargets: (_tx: unknown, tenantId: string) =>
      state.failingTenants.has(tenantId)
        ? Promise.reject(new Error("db down"))
        : Promise.resolve(state.recipients),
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

const { NmsError } = await import("@platform/notifications");
const { runWhatsAppSummary, scheduleWhatsAppSummary } =
  await import("./whatsapp-summary.js");

// Monday 2 Nov 2026, 10:00 India time
const RUN = new Date("2026-11-02T04:30:00Z");

beforeEach(() => {
  state.available = true;
  state.credentials = true;
  state.unreadable = [];
  state.tenants = [{ id: "t-1", trialEndsAt: null }];
  state.outbound = true;
  state.recipients = [
    { userId: "u-bob", phone: "+918744810119", schedule: null },
  ];
  state.counts = {
    "u-bob": {
      open: 12,
      high: 2,
      overdue: 3,
      due_upcoming: 4,
      new_assigned: 5,
      severity_up: 1,
    },
  };
  currentUser = "u-bob";
  state.members = new Set(["u-bob"]);
  state.tenants = [{ id: "t-1", trialEndsAt: null }];
  state.failingTenants = new Set();
  sweep.listed = 0;
  store.clear();
  env.NOTIFY_WHATSAPP_ENABLED = true;
  env.NOTIFY_WHATSAPP_SUMMARY_CRON = "0 10 * * 1";
  nms.send
    .mockReset()
    .mockResolvedValue({ taskId: "task-1", requestId: "r", duplicate: false });
  queue.upsertJobScheduler.mockReset();
  queue.removeJobScheduler.mockReset();
});

describe("runWhatsAppSummary", () => {
  it("reads tenants through listSweepTenants, and one tenant's failure does not stop the others", async () => {
    state.tenants = [
      { id: "t-broken", trialEndsAt: null },
      { id: "t-1", trialEndsAt: null },
    ];
    state.failingTenants = new Set(["t-broken"]);
    await expect(runWhatsAppSummary(RUN)).resolves.toBeUndefined();
    expect(sweep.listed).toBe(1);
    expect(nms.send).toHaveBeenCalledTimes(1);
  });

  it("sends each opted-in user their own counts, with the summary dates", async () => {
    await runWhatsAppSummary(RUN);
    expect(nms.send).toHaveBeenCalledTimes(1);
    const sent = nms.send.mock.calls[0]?.[0];
    expect(sent.recipient).toBe("+918744810119");
    expect(sent.templateId).toBe("ticket_summary");
    expect(
      sent.components[0].parameters.map((p: { text: string }) => p.text),
    ).toEqual([
      "Mon 2 Nov",
      "12",
      "2",
      "3",
      "by Mon 9 Nov",
      "4",
      "since Mon 26 Oct",
      "5",
      "1",
    ]);
  });

  it("skips a user whose counts are all 0", async () => {
    state.counts["u-bob"] = {
      open: 0,
      high: 0,
      overdue: 0,
      due_upcoming: 0,
      new_assigned: 0,
      severity_up: 0,
    };
    await runWhatsAppSummary(RUN);
    expect(nms.send).not.toHaveBeenCalled();
  });

  it.each([
    ["WhatsApp is off for the server", () => (state.available = false)],
    [
      "the organisation has no WhatsApp credentials",
      () => (state.credentials = false),
    ],
    ["the outbound kill switch is off", () => (state.outbound = false)],
    ["nobody turned alerts on", () => (state.recipients = [])],
  ])("sends nothing when %s", async (_label, arrange) => {
    arrange();
    await runWhatsAppSummary(RUN);
    expect(nms.send).not.toHaveBeenCalled();
  });

  it("still sends to other organisations when one's credentials cannot be read, then fails for a retry", async () => {
    state.tenants = [
      { id: "t-broken", trialEndsAt: null },
      { id: "t-1", trialEndsAt: null },
    ];
    state.unreadable = ["t-broken"];
    await expect(runWhatsAppSummary(RUN)).rejects.toThrow(
      "transit unavailable",
    );
    expect(nms.send).toHaveBeenCalledTimes(1);
  });

  it("fails for a retry, sending nothing, when the kill switch cannot be read", async () => {
    state.outbound = "unreadable";
    await expect(runWhatsAppSummary(RUN)).rejects.toThrow(
      "platform_settings unreadable",
    );
    expect(nms.send).not.toHaveBeenCalled();
  });

  it("uses one key per scheduled send, so a retry is deduped", async () => {
    await runWhatsAppSummary(RUN);
    await runWhatsAppSummary(new Date(RUN.getTime() + 90_000));
    const keys = nms.send.mock.calls.map((c) => c[0].idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it("sends nothing outside the user's own time", async () => {
    await runWhatsAppSummary(new Date(RUN.getTime() + 5 * 60_000));
    expect(nms.send).not.toHaveBeenCalled();
  });

  it("follows a user's own daily time instead of the server default", async () => {
    state.recipients = [
      {
        userId: "u-bob",
        phone: "+918744810119",
        schedule: { frequency: "daily", time: "09:00" },
      },
    ];
    // Tuesday 3 Nov, 09:00 India time — not the Monday default.
    await runWhatsAppSummary(new Date("2026-11-03T03:30:00Z"));
    const texts = nms.send.mock.calls[0]?.[0].components[0].parameters.map(
      (p: { text: string }) => p.text,
    );
    expect(texts?.[0]).toBe("Tue 3 Nov");
    expect(texts?.[4]).toBe("by Wed 4 Nov");
    expect(texts?.[6]).toBe("since Mon 2 Nov");
  });

  it("sends nothing to a user removed from the organisation (owner decision 2026-12-10)", async () => {
    state.members = new Set(["u-someone-else"]);
    await runWhatsAppSummary(RUN);
    expect(nms.send).not.toHaveBeenCalled();
  });

  it("sends nothing and fails for a retry when the organisation's members cannot be read", async () => {
    state.members = null;
    await expect(runWhatsAppSummary(RUN)).rejects.toThrow(/membership/);
    expect(nms.send).not.toHaveBeenCalled();
  });

  it("sends nothing to a user who turned the summary off", async () => {
    state.recipients = [
      {
        userId: "u-bob",
        phone: "+918744810119",
        schedule: { frequency: "off" },
      },
    ];
    await runWhatsAppSummary(RUN);
    expect(nms.send).not.toHaveBeenCalled();
  });
});

describe("runWhatsAppSummary — late runs (#1408)", () => {
  const MINUTE = 60_000;
  const at = (minutes: number): Date =>
    new Date(RUN.getTime() + minutes * MINUTE);

  it("sends the 10:00 summary once when the worker was down from 09:50 to 10:07", async () => {
    await runWhatsAppSummary(at(-10), "job-0950");
    expect(nms.send).not.toHaveBeenCalled();

    await runWhatsAppSummary(at(7), "job-1007");
    expect(nms.send).toHaveBeenCalledTimes(1);

    await runWhatsAppSummary(at(10), "job-1010");
    await runWhatsAppSummary(at(15), "job-1015");
    expect(nms.send).toHaveBeenCalledTimes(1);
  });

  it("uses the same idempotency key late as on time", async () => {
    await runWhatsAppSummary(RUN, "on-time");
    store.clear();
    await runWhatsAppSummary(at(-10), "job-0950");
    await runWhatsAppSummary(at(7), "job-1007");
    const keys = nms.send.mock.calls.map((c) => c[0].idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it("sends only the latest summary when a user's time passed more than once", async () => {
    env.NOTIFY_WHATSAPP_SUMMARY_CRON = "0 * * * *";
    await runWhatsAppSummary(at(-175), "before");
    await runWhatsAppSummary(at(7), "after");
    expect(nms.send).toHaveBeenCalledTimes(1);
  });

  it("does not send a summary that is more than 6 hours late", async () => {
    await runWhatsAppSummary(at(-10), "before");
    await runWhatsAppSummary(at(6 * 60 + 5), "after");
    expect(nms.send).not.toHaveBeenCalled();
  });

  it("still sends a summary that is just under 6 hours late", async () => {
    await runWhatsAppSummary(at(-10), "before");
    await runWhatsAppSummary(at(6 * 60 - 5), "after");
    expect(nms.send).toHaveBeenCalledTimes(1);
  });

  it("covers the same time again when a retry runs in a later slot", async () => {
    nms.send.mockRejectedValueOnce(new NmsError("NETWORK_ERROR", undefined));
    await expect(runWhatsAppSummary(at(4), "job")).rejects.toThrow();
    // Another sweep in between must not take the retry's time away.
    await runWhatsAppSummary(at(5), "next-job");
    expect(nms.send).toHaveBeenCalledTimes(1);

    await runWhatsAppSummary(at(6), "job");
    expect(nms.send).toHaveBeenCalledTimes(2);
  });

  it("does not send a summary more than 6 hours late from a retry either", async () => {
    nms.send.mockRejectedValueOnce(new NmsError("NETWORK_ERROR", undefined));
    await expect(runWhatsAppSummary(RUN, "job")).rejects.toThrow();
    nms.send.mockClear();
    await runWhatsAppSummary(at(6 * 60 + 5), "job");
    expect(nms.send).not.toHaveBeenCalled();
  });

  it("gives a job's retry the time of its first attempt", async () => {
    vi.useFakeTimers({ now: at(4), toFake: ["Date"] });
    try {
      nms.send.mockRejectedValueOnce(new NmsError("NETWORK_ERROR", undefined));
      await expect(worker.process?.({ id: "job" })).rejects.toThrow();
      vi.setSystemTime(at(6));
      await worker.process?.({ id: "job" });
      expect(nms.send).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("still sends after a worker whose clock was a day ahead", async () => {
    await runWhatsAppSummary(at(24 * 60 + 5), "fast-clock");
    await runWhatsAppSummary(RUN, "right-clock");
    expect(nms.send).toHaveBeenCalledTimes(1);
  });

  it("catches up after the database was unreadable for a whole run", async () => {
    await runWhatsAppSummary(at(-5), "before");
    state.outbound = "unreadable";
    await expect(runWhatsAppSummary(RUN, "failed")).rejects.toThrow();
    state.outbound = true;
    await runWhatsAppSummary(at(10), "later");
    expect(nms.send).toHaveBeenCalledTimes(1);
  });

  it("does not catch up on summaries skipped while outbound notifications were off", async () => {
    await runWhatsAppSummary(at(-5), "before");
    state.outbound = false;
    await runWhatsAppSummary(RUN, "off");
    state.outbound = true;
    await runWhatsAppSummary(at(5), "on-again");
    expect(nms.send).not.toHaveBeenCalled();
  });

  it("does not catch up on the time WhatsApp was off on the server", async () => {
    await runWhatsAppSummary(at(-10), "before");
    env.NOTIFY_WHATSAPP_ENABLED = false;
    await scheduleWhatsAppSummary();
    env.NOTIFY_WHATSAPP_ENABLED = true;
    await runWhatsAppSummary(at(7), "on-again");
    expect(nms.send).not.toHaveBeenCalled();
  });
});

describe("scheduleWhatsAppSummary", () => {
  it("schedules the 5-minute sweep in the configured timezone", async () => {
    await scheduleWhatsAppSummary();
    expect(queue.upsertJobScheduler).toHaveBeenCalledWith(
      "whatsapp-summary",
      { pattern: "*/5 * * * *", tz: "Asia/Kolkata" },
      { name: "sweep" },
    );
  });

  it("removes the schedule when WhatsApp is off", async () => {
    env.NOTIFY_WHATSAPP_ENABLED = false;
    await scheduleWhatsAppSummary();
    expect(queue.upsertJobScheduler).not.toHaveBeenCalled();
    expect(queue.removeJobScheduler).toHaveBeenCalledWith("whatsapp-summary");
  });
});
