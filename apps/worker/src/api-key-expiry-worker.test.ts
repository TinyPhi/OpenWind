import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockOutbound } = vi.hoisted(() => ({
  mockOutbound: vi.fn(() => Promise.resolve(false)),
}));

vi.mock("@platform/db", () => ({
  db: {},
  withTenantContext: vi.fn(),
  apiKeys: {},
  tenants: {},
  notifications: { __table: "notifications" },
  notificationRecipients: { __table: "notification_recipients" },
  isOutboundNotificationsEnabled: mockOutbound,
}));
vi.mock("@platform/auth", () => ({
  isTenantTrialActive: () => true,
  listUserIdsWithRole: vi.fn(),
}));
vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@platform/redis", () => ({
  getRedis: vi.fn(),
  NOTIFICATION_PUSH_CHANNEL: "notification:push",
}));
vi.mock("./queues.js", () => ({ notifyOutboundQueue: { add: vi.fn() } }));

const {
  pickNoticeDays,
  chooseRecipients,
  outboundJobData,
  sendOneNotice,
  NOTICE_THRESHOLD_DAYS,
} = await import("./api-key-expiry-worker.js");
const { withTenantContext } = await import("@platform/db");
const { getRedis } = await import("@platform/redis");
const { notifyOutboundQueue } = await import("./queues.js");

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2031-03-10T12:00:00Z");
const expiresIn = (days: number): Date => new Date(NOW.getTime() + days * DAY);

describe("pickNoticeDays (#1254)", () => {
  it("sends at 14 and 3 days", () => {
    expect([...NOTICE_THRESHOLD_DAYS]).toEqual([14, 3]);
  });

  it("has nothing to send while the key is more than 14 days from expiry", () => {
    expect(pickNoticeDays(expiresIn(14.01), NOW, null)).toBeNull();
    expect(pickNoticeDays(expiresIn(90), NOW, null)).toBeNull();
  });

  it("sends the 14-day notice once the key is inside 14 days", () => {
    expect(pickNoticeDays(expiresIn(14), NOW, null)).toBe(14);
    expect(pickNoticeDays(expiresIn(10), NOW, null)).toBe(14);
    expect(pickNoticeDays(expiresIn(3.01), NOW, null)).toBe(14);
  });

  it("sends the 3-day notice once the key is inside 3 days", () => {
    expect(pickNoticeDays(expiresIn(3), NOW, 14)).toBe(3);
    expect(pickNoticeDays(expiresIn(0.5), NOW, 14)).toBe(3);
  });

  it("never repeats a threshold", () => {
    expect(pickNoticeDays(expiresIn(10), NOW, 14)).toBeNull();
    expect(pickNoticeDays(expiresIn(2), NOW, 3)).toBeNull();
  });

  it("skips straight to the tightest threshold when the earlier one was missed", () => {
    expect(pickNoticeDays(expiresIn(2), NOW, null)).toBe(3);
  });

  it("never goes back to a looser threshold after a tighter one", () => {
    expect(pickNoticeDays(expiresIn(10), NOW, 3)).toBeNull();
  });

  it("sends nothing for a key that has already expired", () => {
    expect(pickNoticeDays(expiresIn(0), NOW, null)).toBeNull();
    expect(pickNoticeDays(expiresIn(-1), NOW, 14)).toBeNull();
  });
});

describe("chooseRecipients (#1311)", () => {
  it("is the creator while they are still an admin", () => {
    expect(chooseRecipients("u1", new Set(["u1", "u2"]))).toEqual(["u1"]);
  });

  it("is the current admins, in a fixed order, when the creator is not one", () => {
    expect(chooseRecipients("u1", new Set(["u3", "u2"]))).toEqual(["u2", "u3"]);
  });

  it("is the creator when the admin list is empty, because nothing can be checked", () => {
    expect(chooseRecipients("u1", new Set())).toEqual(["u1"]);
  });

  it("caps a very large admin team at ten", () => {
    const admins = new Set(
      Array.from({ length: 25 }, (_, i) => `a${String(i).padStart(2, "0")}`),
    );
    const chosen = chooseRecipients("gone", admins);
    expect(chosen).toHaveLength(10);
    expect(chosen[0]).toBe("a00");
  });
});

describe("outboundJobData (#1473, Q-A2)", () => {
  it("is unchanged for a person key", () => {
    expect(outboundJobData("n1", "t1", null)).toEqual({
      notificationId: "n1",
      tenantId: "t1",
    });
    expect(outboundJobData("n1", "t1", undefined)).toEqual({
      notificationId: "n1",
      tenantId: "t1",
    });
  });

  it("carries the service id for a service key, never the contact address", () => {
    expect(outboundJobData("n1", "t1", "svc-1")).toEqual({
      notificationId: "n1",
      tenantId: "t1",
      serviceId: "svc-1",
    });
  });

  it("carries the expiry for the contact's wording, only on a service key", () => {
    const at = new Date("2031-03-20T12:00:00Z");
    expect(outboundJobData("n1", "t1", "svc-1", at)).toEqual({
      notificationId: "n1",
      tenantId: "t1",
      serviceId: "svc-1",
      expiresAt: "2031-03-20T12:00:00.000Z",
    });
    expect(outboundJobData("n1", "t1", null, at)).toEqual({
      notificationId: "n1",
      tenantId: "t1",
    });
  });
});

describe("sendOneNotice: who gets a service key's notice (#1473, Q-A2)", () => {
  let insertedRecipients: Array<{ userId: string }>;

  beforeEach(() => {
    vi.clearAllMocks();
    insertedRecipients = [];
    mockOutbound.mockResolvedValue(true);
    vi.mocked(getRedis).mockReturnValue({
      publish: () => Promise.resolve(1),
    } as unknown as ReturnType<typeof getRedis>); // only publish is used
    vi.mocked(notifyOutboundQueue.add).mockResolvedValue(
      undefined as never, // the job handle is not read
    );
    const tx = {
      update: () => ({
        set: () => ({
          where: () => ({ returning: () => Promise.resolve([{ id: "k1" }]) }),
        }),
      }),
      insert: (table: { __table: string }) => ({
        values: (v: unknown) => {
          if (table.__table === "notification_recipients") {
            insertedRecipients = v as Array<{ userId: string }>; // the rows the worker built
            return Promise.resolve();
          }
          return {
            returning: () => Promise.resolve([{ id: "n1", createdAt: NOW }]),
          };
        },
      }),
    };
    vi.mocked(withTenantContext).mockImplementation(
      ((_t: string, fn: (t: unknown) => unknown) => fn(tx)) as never, // the fake tx stands in for drizzle's
    );
  });

  const key = (serviceId: string | null) => ({
    id: "k1",
    name: "Billing sync",
    createdBy: "u-creator",
    expiresAt: expiresIn(10),
    expiryNoticeDays: null,
    serviceId,
  });

  it("tells the creator in-app and hands the service id to the e-mail job", async () => {
    expect(await sendOneNotice("t1", key("svc-1"), 14, NOW)).toBe(true);

    expect(insertedRecipients.map((r) => r.userId)).toEqual(["u-creator"]);
    expect(notifyOutboundQueue.add).toHaveBeenCalledWith(
      "dispatch",
      {
        notificationId: "n1",
        tenantId: "t1",
        serviceId: "svc-1",
        expiresAt: expiresIn(10).toISOString(),
      },
      { jobId: "n1" },
    );
  });

  it("is unchanged for a person key", async () => {
    expect(await sendOneNotice("t1", key(null), 14, NOW)).toBe(true);

    expect(insertedRecipients.map((r) => r.userId)).toEqual(["u-creator"]);
    expect(notifyOutboundQueue.add).toHaveBeenCalledWith(
      "dispatch",
      { notificationId: "n1", tenantId: "t1" },
      { jobId: "n1" },
    );
  });
});
