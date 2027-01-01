import { describe, it, expect, vi, beforeEach } from "vitest";

const mockListUserIdsWithRole = vi.fn();
const mockRedisPublish = vi.fn().mockResolvedValue(1);
const mockMetricAdd = vi.fn();
const mockInsertedNotifications: Array<Record<string, unknown>> = [];
const mockInsertedRecipients: Array<Record<string, unknown>> = [];
const mockInsertedOutbox: Array<Record<string, unknown>> = [];

let mockApiKeysRows: Array<{
  id: string;
  name: string;
  createdBy: string | null;
  scopes: string[];
}> = [];
let mockTenantRow: { zitadelOrgId: string | null } | null = {
  zitadelOrgId: "org-1",
};

vi.mock("@platform/auth", () => ({
  listUserIdsWithRole: (...args: unknown[]) => mockListUserIdsWithRole(...args),
}));

vi.mock("@platform/redis", () => ({
  NOTIFICATION_PUSH_CHANNEL: "notification:push",
  getRedis: () => ({
    publish: (...args: unknown[]) => mockRedisPublish(...args),
  }),
}));

vi.mock("@platform/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("@platform/telemetry", () => ({
  notificationDispatchTotal: {
    add: (...args: unknown[]) => mockMetricAdd(...args),
  },
}));

vi.mock("@platform/db", () => ({
  apiKeys: {
    __table: "api_keys",
    tenantId: "tenantId",
    revokedAt: "revokedAt",
    serviceId: "serviceId",
    expiresAt: "expiresAt",
  },
  tenants: { __table: "tenants", id: "id", zitadelOrgId: "zitadelOrgId" },
  notifications: { __table: "notifications", id: "id", createdAt: "createdAt" },
  notificationRecipients: { __table: "notification_recipients" },
  outboxEvents: { __table: "outbox_events" },
  withTenantContext: (_tenantId: string, fn: (tx: unknown) => unknown) =>
    fn({
      select: () => ({
        from: (tbl: { __table?: string }) => ({
          where: () => {
            if (tbl.__table === "api_keys") {
              return Promise.resolve(mockApiKeysRows);
            }
            return {
              limit: () =>
                Promise.resolve(mockTenantRow ? [mockTenantRow] : []),
            };
          },
        }),
      }),
      insert: (tbl: { __table?: string }) => ({
        values: (vals: unknown) => {
          if (tbl.__table === "notifications") {
            mockInsertedNotifications.push(vals as Record<string, unknown>);
            return {
              returning: () =>
                Promise.resolve([
                  {
                    id: "notif-1",
                    createdAt: new Date("2026-12-31T00:00:00Z"),
                  },
                ]),
            };
          }
          if (tbl.__table === "notification_recipients") {
            mockInsertedRecipients.push(
              ...(vals as Array<Record<string, unknown>>),
            );
          } else if (tbl.__table === "outbox_events") {
            mockInsertedOutbox.push(vals as Record<string, unknown>);
          }
          return Promise.resolve();
        },
      }),
    }),
}));

const { notifyServicePermittedCleared, resolveClearedFlagRecipients } =
  await import("./service-permitted-clear-notice.js");

const BASE_PARAMS = {
  tenantId: "t-1",
  workflowId: "wf-1",
  workflowName: "Approval Flow",
  clearedTransitions: [
    {
      id: "tr-1",
      fromState: "open",
      toState: "review",
      label: "Approve",
      outcome: "approved",
    },
  ],
};

describe("resolveClearedFlagRecipients", () => {
  it("notifies the creator when they are still an admin (Q-8)", () => {
    expect(
      resolveClearedFlagRecipients(
        "user-creator",
        new Set(["user-creator", "admin-2"]),
      ),
    ).toEqual(["user-creator"]);
  });

  it("notifies current admins when the creator is no longer an admin (Q-8)", () => {
    expect(
      resolveClearedFlagRecipients(
        "user-demoted",
        new Set(["admin-2", "admin-1"]),
      ),
    ).toEqual(["admin-1", "admin-2"]);
  });

  it("falls back to current admins when createdBy is null (Q-9)", () => {
    expect(
      resolveClearedFlagRecipients(null, new Set(["admin-2", "admin-1"])),
    ).toEqual(["admin-1", "admin-2"]);
  });

  it("fails closed with no recipients when the admin set is empty (G-1)", () => {
    expect(resolveClearedFlagRecipients("user-creator", new Set())).toEqual([]);
    expect(resolveClearedFlagRecipients(null, new Set())).toEqual([]);
  });
});

describe("notifyServicePermittedCleared", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInsertedNotifications.length = 0;
    mockInsertedRecipients.length = 0;
    mockInsertedOutbox.length = 0;
    mockTenantRow = { zitadelOrgId: "org-1" };
    mockApiKeysRows = [];
    mockListUserIdsWithRole.mockResolvedValue(new Set(["admin-1", "admin-2"]));
  });

  it("does nothing when no active service key holds entity:ticket:transition", async () => {
    mockApiKeysRows = [
      {
        id: "key-other",
        name: "Read Only",
        createdBy: "admin-1",
        scopes: ["entity:ticket:read"],
      },
    ];
    const res = await notifyServicePermittedCleared(BASE_PARAMS);
    expect(res).toEqual({ notifiedKeys: 0, notificationsSent: 0 });
    expect(mockInsertedNotifications).toHaveLength(0);
  });

  it("notifies current admins for a pre-0053 key with createdBy = null (Q-9)", async () => {
    mockApiKeysRows = [
      {
        id: "key-legacy",
        name: "Legacy Service",
        createdBy: null,
        scopes: ["entity:ticket:transition"],
      },
    ];
    const res = await notifyServicePermittedCleared(BASE_PARAMS);
    expect(res).toEqual({ notifiedKeys: 1, notificationsSent: 2 });
    expect(mockInsertedRecipients.map((r) => r.userId)).toEqual([
      "admin-1",
      "admin-2",
    ]);
    expect(mockInsertedOutbox).toHaveLength(1);
    expect(mockRedisPublish).toHaveBeenCalledTimes(2);
  });

  it("notifies creator when still an admin, and falls back to current admins when creator was demoted (Q-8)", async () => {
    mockApiKeysRows = [
      {
        id: "key-admin-creator",
        name: "Active Creator Key",
        createdBy: "admin-1",
        scopes: ["entity:ticket:transition"],
      },
      {
        id: "key-demoted-creator",
        name: "Demoted Creator Key",
        createdBy: "former-admin",
        scopes: ["entity:ticket:transition"],
      },
    ];
    const res = await notifyServicePermittedCleared(BASE_PARAMS);
    expect(res).toEqual({ notifiedKeys: 2, notificationsSent: 3 });
    expect(mockListUserIdsWithRole).toHaveBeenCalledTimes(1);
    expect(mockInsertedRecipients.map((r) => r.userId)).toEqual([
      "admin-1",
      "admin-1",
      "admin-2",
    ]);
  });

  it("retries once on transient admin lookup failure and succeeds", async () => {
    mockApiKeysRows = [
      {
        id: "key-1",
        name: "Key 1",
        createdBy: "admin-1",
        scopes: ["entity:ticket:transition"],
      },
    ];
    mockListUserIdsWithRole
      .mockRejectedValueOnce(new Error("transient idp error"))
      .mockResolvedValueOnce(new Set(["admin-1"]));

    const res = await notifyServicePermittedCleared(BASE_PARAMS);
    expect(res).toEqual({ notifiedKeys: 1, notificationsSent: 1 });
    expect(mockListUserIdsWithRole).toHaveBeenCalledTimes(2);
    expect(mockMetricAdd).not.toHaveBeenCalled();
  });

  it("fails closed with metric and no notice when listUserIdsWithRole rejects after retry (G-1)", async () => {
    mockApiKeysRows = [
      {
        id: "key-1",
        name: "Key 1",
        createdBy: "former-admin",
        scopes: ["entity:ticket:transition"],
      },
    ];
    mockListUserIdsWithRole
      .mockRejectedValueOnce(new Error("idp unreachable 1"))
      .mockRejectedValueOnce(new Error("idp unreachable 2"));

    const res = await notifyServicePermittedCleared(BASE_PARAMS);
    expect(res).toEqual({ notifiedKeys: 0, notificationsSent: 0 });
    expect(mockListUserIdsWithRole).toHaveBeenCalledTimes(2);
    expect(mockMetricAdd).toHaveBeenCalledWith(1, {
      channel: "in_app",
      outcome: "dropped_admin_lookup_failed",
    });
    expect(mockInsertedNotifications).toHaveLength(0);
    expect(mockInsertedRecipients).toHaveLength(0);
    expect(mockInsertedOutbox).toHaveLength(0);
  });
});
