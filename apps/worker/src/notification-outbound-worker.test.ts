/**
 * notification-outbound-worker.test.ts
 *
 * Unit tests for the two production bugs this PR fixes:
 *  - de-dupe gate: "attempted" must NOT block a BullMQ retry (only "sent" does)
 *  - system.error cascade prevention: a failed system.error handoff must not
 *    re-emit another system.error
 * DB, bullmq, and fetch are fully mocked.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ── Capture the processor + "failed" handler passed to Worker ──────────────

let capturedProcessor:
  | ((job: {
      data: { notificationId: string; tenantId: string; serviceId?: string };
    }) => Promise<void>)
  | undefined;
let capturedFailedHandler:
  | ((
      job:
        | {
            data: { notificationId: string; tenantId: string };
            attemptsMade: number;
            opts: { attempts?: number };
          }
        | undefined,
      err: Error,
    ) => void)
  | undefined;

vi.mock("bullmq", () => ({
  Queue: vi.fn(),
  Worker: vi.fn().mockImplementation(function (
    _queue: string,
    processor: typeof capturedProcessor,
  ) {
    capturedProcessor = processor;
    return {
      on: vi.fn((event: string, handler: typeof capturedFailedHandler) => {
        if (event === "failed") capturedFailedHandler = handler;
      }),
      close: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));

// ── DB mocks ─────────────────────────────────────────────────────────────────

let claimedRows: Array<{ title: string; body: string; link: string | null }>;
let recipientRows: Array<{ userId: string }>;
let failedNotificationRows: Array<{ type: string }>;
let serviceRows: Array<{
  name: string;
  contactEmail: string;
  status: string;
}> = [];

const mockReturning = vi.fn(() => Promise.resolve(claimedRows));
const mockUpdateWhere = vi.fn(() => ({ returning: mockReturning }));
const mockSet = vi.fn(() => ({ where: mockUpdateWhere }));
const mockUpdate = vi.fn(() => ({ set: mockSet }));

const mockSelectWhere = vi.fn(
  (): Promise<Array<{ userId: string } | { outboundStatus: string }>> =>
    Promise.resolve(recipientRows),
);
const mockServiceWhere = vi.fn((_cond: unknown) =>
  Promise.resolve(serviceRows),
);
const mockFrom = vi.fn((table?: { __table?: string }) => ({
  where:
    table?.__table === "registered_services"
      ? mockServiceWhere
      : mockSelectWhere,
}));
const mockSelect = vi.fn(() => ({ from: mockFrom }));

const mockInsertValues = vi.fn().mockResolvedValue(undefined);
const mockInsert = vi.fn(() => ({ values: mockInsertValues }));

const tx = { update: mockUpdate, select: mockSelect, insert: mockInsert };

vi.mock("@platform/db", () => ({
  withTenantContext: (_tenantId: unknown, fn: (tx: unknown) => unknown) =>
    fn(tx),
  notifications: {
    id: "id",
    tenantId: "tenantId",
    outboundStatus: "outboundStatus",
    type: "type",
    title: "title",
    body: "body",
    link: "link",
  },
  notificationRecipients: {
    userId: "userId",
    notificationId: "notificationId",
    tenantId: "tenantId",
  },
  outboxEvents: {},
  registeredServices: {
    __table: "registered_services",
    id: "rs.id",
    tenantId: "rs.tenantId",
    name: "rs.name",
    contactEmail: "rs.contactEmail",
    status: "rs.status",
  },
  isTenantActive: vi.fn().mockResolvedValue(true),
}));

vi.mock("drizzle-orm", () => ({
  eq: vi.fn((col: unknown, val: unknown) => ({ col, val, op: "eq" })),
  and: vi.fn((...args: unknown[]) => ({ args, op: "and" })),
  ne: vi.fn((col: unknown, val: unknown) => ({ col, val, op: "ne" })),
}));

vi.mock("@platform/auth", () => ({
  getUserById: vi.fn().mockResolvedValue({ email: "u@example.com" }),
}));

const mockSendNovuEmail = vi.fn().mockResolvedValue(1);
vi.mock("@platform/notifications", () => ({
  sendNovuEmail: (...args: unknown[]) => mockSendNovuEmail(...args),
}));

vi.mock("@platform/config", () => ({
  env: {
    NOTIFICATION_SERVICE_URL: "https://outbound.example/hook",
    APP_URL: "https://openwind.example.com",
  },
}));

vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("./queues.js", () => ({ connection: {} }));

const { maskEmail, addServiceContact, contactNotice } =
  await import("./notification-outbound-worker.js");
const { getUserById } = await import("@platform/auth");
const { logger } = await import("@platform/logger");

describe("notification outbound worker: de-dupe gate", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal("fetch", fetchMock);
    recipientRows = [{ userId: "u-1" }];
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("skips dispatch entirely when already 'sent' (ne outboundStatus 'sent' excludes the row from the claim)", async () => {
    // The claim UPDATE's WHERE includes ne(outboundStatus, "sent") — a
    // notification already sent matches no rows, so .returning() is empty.
    claimedRows = [];
    mockSelectWhere.mockResolvedValueOnce([{ outboundStatus: "sent" }]);

    await capturedProcessor?.({
      data: { notificationId: "n-1", tenantId: "t-1" },
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails when the notification is not saved yet, so the job is retried", async () => {
    claimedRows = [];
    recipientRows = []; // the existence check finds nothing either

    await expect(
      capturedProcessor?.({ data: { notificationId: "n-1", tenantId: "t-1" } }),
    ).rejects.toThrow("not found");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails when the notification was saved between the claim and the check, so the job is retried", async () => {
    claimedRows = [];
    mockSelectWhere.mockResolvedValueOnce([{ outboundStatus: "pending" }]);

    await expect(
      capturedProcessor?.({ data: { notificationId: "n-1", tenantId: "t-1" } }),
    ).rejects.toThrow("not claimed");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("still dispatches on retry when status is 'attempted' — must not be treated as a blocking state", async () => {
    // A prior attempt set outboundStatus to "attempted" (not "sent"), so a
    // BullMQ retry of the same job must still match ne(outboundStatus,"sent")
    // and re-claim the row.
    claimedRows = [{ title: "T", body: "B", link: null }];

    await capturedProcessor?.({
      data: { notificationId: "n-2", tenantId: "t-1" },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledWith(expect.anything());
    // Two update() calls: the "attempted" claim and the final "sent" update.
    expect(mockUpdate.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("looks recipients up a few at a time, not all at once", async () => {
    claimedRows = [{ title: "T", body: "B", link: null }];
    recipientRows = Array.from({ length: 23 }, (_, i) => ({
      userId: `u-${i}`,
    }));
    let inFlight = 0;
    let peak = 0;
    vi.mocked(getUserById).mockImplementation(async (userId: string) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight--;
      return {
        userId,
        email: `${userId}@example.com`,
        displayName: "U",
        loginName: "u",
      };
    });

    await capturedProcessor?.({
      data: { notificationId: "n-many", tenantId: "t-1" },
    });

    expect(getUserById).toHaveBeenCalledTimes(23);
    expect(peak).toBeLessThanOrEqual(5);
    vi.mocked(getUserById).mockReset();
    vi.mocked(getUserById).mockResolvedValue({
      userId: "u-1",
      email: "u@example.com",
      displayName: "U",
      loginName: "u",
    });
  });

  it("reads each recipient's email fresh from Zitadel and sends that address", async () => {
    claimedRows = [{ title: "T", body: "B", link: null }];
    vi.mocked(getUserById).mockResolvedValueOnce({
      userId: "u-1",
      email: "new.address@gmail.com",
      displayName: "U",
      loginName: "u",
    });

    await capturedProcessor?.({
      data: { notificationId: "n-fresh", tenantId: "t-1" },
    });

    expect(getUserById).toHaveBeenCalledWith("u-1", { fresh: true });
    const [, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    const sent = JSON.parse(init.body) as {
      recipients: { userId: string; email: string | null }[];
    };
    expect(sent.recipients).toEqual([
      { userId: "u-1", email: "new.address@gmail.com" },
    ]);
    // The log names the recipient's address only in masked form.
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        notificationId: "n-fresh",
        recipients: [{ userId: "u-1", email: "n***@gmail.com" }],
      }),
      "Notification outbound: dispatching",
    );
    expect(JSON.stringify(vi.mocked(logger.info).mock.calls)).not.toContain(
      "new.address@gmail.com",
    );
  });

  it("includes tenantId in the outbound payload (regression: the external service rejects requests missing it)", async () => {
    claimedRows = [{ title: "T", body: "B", link: null }];

    await capturedProcessor?.({
      data: { notificationId: "n-6", tenantId: "t-6" },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    const sentPayload = JSON.parse(init.body) as Record<string, unknown>;
    expect(sentPayload["tenantId"]).toBe("t-6");
  });

  it("sends through Novu instead of the service when it is the provider", async () => {
    const { env } = await import("@platform/config");
    claimedRows = [{ title: "T", body: "B", link: "/records/ticket/1" }];
    Object.assign(env, { NOTIFICATION_PROVIDER: "novu" });
    try {
      await capturedProcessor?.({
        data: { notificationId: "n-8", tenantId: "t-8" },
      });
    } finally {
      Object.assign(env, { NOTIFICATION_PROVIDER: "service" });
    }

    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockSendNovuEmail).toHaveBeenCalledTimes(1);
    expect(mockSendNovuEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        notificationId: "n-8",
        link: "https://openwind.example.com/records/ticket/1",
        recipients: [{ userId: "u-1", email: "u@example.com" }],
      }),
    );
  });

  it("fails when Novu does not take the e-mail, so the job is retried", async () => {
    const { env } = await import("@platform/config");
    claimedRows = [{ title: "T", body: "B", link: null }];
    mockSendNovuEmail.mockRejectedValueOnce(new Error("Novu did not take it"));
    Object.assign(env, { NOTIFICATION_PROVIDER: "novu" });
    try {
      await expect(
        capturedProcessor?.({
          data: { notificationId: "n-9", tenantId: "t-9" },
        }),
      ).rejects.toThrow("Novu did not take it");
    } finally {
      Object.assign(env, { NOTIFICATION_PROVIDER: "service" });
    }
  });

  it("resolves a relative notification link to a full URL using APP_URL", async () => {
    claimedRows = [{ title: "T", body: "B", link: "/records/tender1/abc-123" }];

    await capturedProcessor?.({
      data: { notificationId: "n-7", tenantId: "t-7" },
    });

    const [, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    const sentPayload = JSON.parse(init.body) as Record<string, unknown>;
    expect(sentPayload["link"]).toBe(
      "https://openwind.example.com/records/tender1/abc-123",
    );
  });

  it("passes through a null link unchanged", async () => {
    claimedRows = [{ title: "T", body: "B", link: null }];

    await capturedProcessor?.({
      data: { notificationId: "n-8", tenantId: "t-8" },
    });

    const [, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    const sentPayload = JSON.parse(init.body) as Record<string, unknown>;
    expect(sentPayload["link"]).toBeNull();
  });

  it("passes through an already-absolute link unchanged (its own origin wins over APP_URL)", async () => {
    claimedRows = [
      { title: "T", body: "B", link: "https://other-host.example/x" },
    ];

    await capturedProcessor?.({
      data: { notificationId: "n-9", tenantId: "t-9" },
    });

    const [, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    const sentPayload = JSON.parse(init.body) as Record<string, unknown>;
    expect(sentPayload["link"]).toBe("https://other-host.example/x");
  });
});

describe("notification outbound worker: system.error cascade prevention", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("does not re-emit system.error when a system.error notification's own handoff fails", async () => {
    failedNotificationRows = [{ type: "system.error" }];
    mockReturning.mockResolvedValueOnce(failedNotificationRows);

    await capturedFailedHandler?.(
      {
        data: { notificationId: "n-3", tenantId: "t-1" },
        attemptsMade: 3,
        opts: { attempts: 3 },
      },
      new Error("outbound service down"),
    );

    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("emits a system.error outbox event when a non-system.error notification permanently fails", async () => {
    failedNotificationRows = [{ type: "entity.assigned" }];
    mockReturning.mockResolvedValueOnce(failedNotificationRows);

    await capturedFailedHandler?.(
      {
        data: { notificationId: "n-4", tenantId: "t-1" },
        attemptsMade: 3,
        opts: { attempts: 3 },
      },
      new Error("outbound service down"),
    );

    expect(mockInsert).toHaveBeenCalledTimes(1);
    expect(mockInsertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "t-1",
        eventType: "system.error",
      }),
    );
  });

  it("reports nothing when the notification was never saved", async () => {
    mockReturning.mockResolvedValueOnce([]);

    await capturedFailedHandler?.(
      {
        data: { notificationId: "n-gone", tenantId: "t-1" },
        attemptsMade: 3,
        opts: { attempts: 3 },
      },
      new Error("not found"),
    );

    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("does not act on a retry that hasn't exhausted its attempts yet", async () => {
    await capturedFailedHandler?.(
      {
        data: { notificationId: "n-5", tenantId: "t-1" },
        attemptsMade: 1,
        opts: { attempts: 3 },
      },
      new Error("transient"),
    );

    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockInsert).not.toHaveBeenCalled();
  });
});

describe("maskEmail", () => {
  it.each([
    ["tusharsh@gmail.com", "t***@gmail.com"],
    ["a@b.co", "a***@b.co"],
    ["no-at-sign", "***"],
    ["", null],
    [null, null],
  ])("%j -> %j", (input, expected) => {
    expect(maskEmail(input)).toBe(expected);
  });
});

describe("service key expiry notice: the service contact (#1473, Q-A2)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  const sent = (): Array<Array<{ userId: string; email: string | null }>> =>
    fetchMock.mock.calls.map(
      (call) =>
        (
          JSON.parse((call[1] as { body: string }).body) as {
            recipients: Array<{ userId: string; email: string | null }>;
          }
        ).recipients,
    );
  const creator = { userId: "u-creator", email: "creator@example.com" };

  beforeEach(() => {
    vi.clearAllMocks();
    fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal("fetch", fetchMock);
    claimedRows = [{ title: "API key expiring", body: "B", link: "/api-keys" }];
    recipientRows = [{ userId: "u-creator" }];
    vi.mocked(getUserById).mockResolvedValue({
      userId: "u-creator",
      email: "creator@example.com",
      displayName: "C",
      loginName: "c",
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("e-mails the creator, then the active service's contact on its own, looked up within the tenant", async () => {
    serviceRows = [
      {
        name: "Billing sync",
        contactEmail: "ops-team@example.com",
        status: "active",
      },
    ];

    await capturedProcessor?.({
      data: {
        notificationId: "n-svc",
        tenantId: "t-1",
        serviceId: "svc-1",
        expiresAt: "2031-03-20T12:00:00.000Z",
      },
    });

    expect(sent()).toEqual([
      [creator],
      [{ userId: "service:svc-1", email: "ops-team@example.com" }],
    ]);
    const bodies = fetchMock.mock.calls.map(
      (call) =>
        JSON.parse((call[1] as { body: string }).body) as {
          title: string;
          body: string;
          link: string | null;
        },
    );
    // The people keep the notice as written; the contact gets its own wording and no admin-UI link.
    expect(bodies[0]).toMatchObject({
      body: "B",
      link: "https://openwind.example.com/api-keys",
    });
    expect(bodies[1]).toEqual(
      expect.objectContaining({
        title: "API key expiring",
        link: null,
        body: 'The API key used by the service "Billing sync" expires on 2031-03-20 (UTC). Ask your OpenWind administrator to rotate it before then so the service keeps working.',
      }),
    );
    expect(mockServiceWhere).toHaveBeenCalledWith({
      op: "and",
      args: [
        { col: "rs.tenantId", val: "t-1", op: "eq" },
        { col: "rs.id", val: "svc-1", op: "eq" },
      ],
    });
  });

  it("keeps the creator's e-mail sent when the contact's dispatch is rejected", async () => {
    serviceRows = [
      {
        name: "Billing sync",
        contactEmail: "ops-team@example.com",
        status: "active",
      },
    ];
    fetchMock
      .mockResolvedValueOnce({ ok: true, status: 200 })
      .mockResolvedValueOnce({ ok: false, status: 422 });

    await expect(
      capturedProcessor?.({
        data: { notificationId: "n-rej", tenantId: "t-1", serviceId: "svc-1" },
      }),
    ).resolves.toBeUndefined();

    expect(sent()).toEqual([
      [creator],
      [{ userId: "service:svc-1", email: "ops-team@example.com" }],
    ]);
    expect(mockSet).toHaveBeenCalledWith({ outboundStatus: "sent" });
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ notificationId: "n-rej", serviceId: "svc-1" }),
      expect.stringContaining("service contact e-mail failed"),
    );
  });

  it("masks the contact's address in the error it logs", async () => {
    serviceRows = [
      {
        name: "Billing sync",
        contactEmail: "ops-team@example.com",
        status: "active",
      },
    ];
    fetchMock
      .mockResolvedValueOnce({ ok: true, status: 200 })
      .mockRejectedValueOnce(new Error("rejected ops-team@example.com"));

    await capturedProcessor?.({
      data: { notificationId: "n-mask", tenantId: "t-1", serviceId: "svc-1" },
    });

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ error: "rejected o***@example.com" }),
      expect.stringContaining("service contact e-mail failed"),
    );
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain(
      "ops-team@example.com",
    );
  });

  it("keeps the creator's e-mail sent when the contact lookup fails", async () => {
    mockServiceWhere.mockRejectedValueOnce(new Error("db down"));

    await expect(
      capturedProcessor?.({
        data: { notificationId: "n-db", tenantId: "t-1", serviceId: "svc-1" },
      }),
    ).resolves.toBeUndefined();

    expect(sent()).toEqual([[creator]]);
    expect(mockSet).toHaveBeenCalledWith({ outboundStatus: "sent" });
  });

  it("sends once when the contact is the creator's own address, whatever its case", async () => {
    serviceRows = [
      {
        name: "Billing sync",
        contactEmail: " Creator@Example.com ",
        status: "active",
      },
    ];

    await capturedProcessor?.({
      data: { notificationId: "n-dup", tenantId: "t-1", serviceId: "svc-1" },
    });

    expect(sent()).toEqual([[creator]]);
  });

  it("leaves the contact out while the service is disabled, and still tells the creator", async () => {
    serviceRows = [
      {
        name: "Billing sync",
        contactEmail: "ops-team@example.com",
        status: "disabled",
      },
    ];

    await capturedProcessor?.({
      data: { notificationId: "n-off", tenantId: "t-1", serviceId: "svc-1" },
    });

    expect(sent()).toEqual([[creator]]);
  });

  it("leaves the contact out when the service is not found in the tenant", async () => {
    serviceRows = [];

    await capturedProcessor?.({
      data: { notificationId: "n-gone", tenantId: "t-1", serviceId: "svc-x" },
    });

    expect(sent()).toEqual([[creator]]);
  });

  it("does not look up a service for a person key's notice", async () => {
    await capturedProcessor?.({
      data: { notificationId: "n-person", tenantId: "t-1" },
    });

    expect(mockServiceWhere).not.toHaveBeenCalled();
    expect(sent()).toEqual([[creator]]);
  });
});

describe("contactNotice", () => {
  it("names the service and the date, with angle brackets removed", () => {
    expect(contactNotice("<b>Sync</b>", "2031-03-20T12:00:00.000Z")).toEqual({
      title: "API key expiring",
      body: 'The API key used by the service "bSync/b" expires on 2031-03-20 (UTC). Ask your OpenWind administrator to rotate it before then so the service keeps working.',
    });
  });

  it("says soon when the job has no usable date", () => {
    expect(contactNotice("Sync", undefined).body).toContain("expires soon.");
    expect(contactNotice("Sync", "not-a-date").body).toContain("expires soon.");
  });
});

describe("addServiceContact", () => {
  const admins = [
    { userId: "a1", email: "a1@example.com" },
    { userId: "a2", email: null },
  ];

  it("adds the contact after the people, once", () => {
    expect(
      addServiceContact(admins, "s1", {
        contactEmail: "team@example.com",
        status: "active",
      }),
    ).toEqual([...admins, { userId: "service:s1", email: "team@example.com" }]);
  });

  it("skips an address an admin already has", () => {
    expect(
      addServiceContact(admins, "s1", {
        contactEmail: "A1@example.com",
        status: "active",
      }),
    ).toEqual(admins);
  });

  it("skips a contact that is not an e-mail address, such as an erased one", () => {
    for (const contactEmail of ["[REDACTED]", "  ", "not-an-address"]) {
      expect(
        addServiceContact(admins, "s1", { contactEmail, status: "active" }),
      ).toEqual(admins);
    }
  });

  it("does not change the list it was given", () => {
    const input = [...admins];
    addServiceContact(input, "s1", {
      contactEmail: "team@example.com",
      status: "active",
    });
    expect(input).toEqual(admins);
  });
});
