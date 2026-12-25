/**
 * Issue #1254: the API key expiry sweep against a real Postgres. Time is passed in, so each case is
 * deterministic. Only the Redis push and the BullMQ outbound queue are stood in for.
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import type * as AuthModule from "@platform/auth";
import {
  db,
  tenants,
  apiKeys,
  notifications,
  notificationRecipients,
  registeredServices,
} from "@platform/db";

const { mockAdd, mockAdmins } = vi.hoisted(() => ({
  mockAdd: vi.fn((..._args: unknown[]) => Promise.resolve()),
  // The tenant's current admins, as the identity provider would list them. Empty means "cannot tell".
  mockAdmins: vi.fn(
    (_orgId: string, _role: string): Promise<Set<string>> =>
      Promise.resolve(new Set<string>()),
  ),
}));

vi.mock("@platform/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthModule>()),
  listUserIdsWithRole: mockAdmins,
}));

vi.mock("../../src/queues.js", () => ({
  notifyOutboundQueue: { add: mockAdd },
  connection: {},
}));
// The outbound worker is imported only for its contact lookup; its BullMQ worker is never started.
vi.mock("@platform/telemetry", () => ({
  Worker: class {
    on(): void {}
  },
}));
vi.mock("@platform/redis", () => ({
  getRedis: () => ({ publish: () => Promise.resolve(1) }),
  NOTIFICATION_PUSH_CHANNEL: "notification:push",
}));

const { expiryTick, sendOneNotice } =
  await import("../../src/api-key-expiry-worker.js");
const { readServiceContact } =
  await import("../../src/notification-outbound-worker.js");

const TENANT = "aaaaaaaa-1254-4000-a000-0000000000c1";
const OTHER_TENANT = "bbbbbbbb-1254-4000-b000-0000000000c2";
const SUSPENDED = "cccccccc-1254-4000-c000-0000000000c3";
const ORG = "org-1311-expiry";
const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2031-03-10T12:00:00Z");
const at = (days: number, from: Date = NOW): Date =>
  new Date(from.getTime() + days * DAY);

let n = 0;

async function seedKey(opts: {
  tenantId?: string;
  name: string;
  createdBy?: string | null;
  expiresInDays: number | null;
  revoked?: boolean;
  rotatedFrom?: string;
  serviceId?: string;
}): Promise<string> {
  const [row] = await db
    .insert(apiKeys)
    .values({
      tenantId: opts.tenantId ?? TENANT,
      name: opts.name,
      keyHash: `expiry-hash-${++n}-${Date.now()}`,
      createdBy: opts.createdBy === undefined ? "u-owner" : opts.createdBy,
      expiresAt: opts.expiresInDays === null ? null : at(opts.expiresInDays),
      revokedAt: opts.revoked ? NOW : null,
      rotatedFrom: opts.rotatedFrom ?? null,
      keyKind: opts.serviceId ? "service" : "partner",
      serviceId: opts.serviceId ?? null,
    })
    .returning({ id: apiKeys.id });
  return row!.id;
}

async function noticesFor(
  tenantId: string,
  userId?: string,
): Promise<{ body: string; link: string | null; userId: string }[]> {
  const rows = await db
    .select({
      body: notifications.body,
      link: notifications.link,
      userId: notificationRecipients.userId,
    })
    .from(notifications)
    .innerJoin(
      notificationRecipients,
      eq(notificationRecipients.notificationId, notifications.id),
    )
    .where(
      and(
        eq(notifications.tenantId, tenantId),
        eq(notifications.type, "api_key.expiring"),
      ),
    );
  return userId ? rows.filter((r) => r.userId === userId) : rows;
}

async function marker(id: string): Promise<number | null> {
  const [row] = await db
    .select({ days: apiKeys.expiryNoticeDays })
    .from(apiKeys)
    .where(eq(apiKeys.id, id));
  return row?.days ?? null;
}

async function clean(): Promise<void> {
  const all = [TENANT, OTHER_TENANT, SUSPENDED];
  await db.delete(notifications).where(inArray(notifications.tenantId, all));
  // successors reference their predecessor, so they go first
  await db
    .delete(apiKeys)
    .where(and(inArray(apiKeys.tenantId, all), eq(apiKeys.name, "successor")));
  await db.delete(apiKeys).where(inArray(apiKeys.tenantId, all));
  await db
    .delete(registeredServices)
    .where(inArray(registeredServices.tenantId, all));
}

beforeAll(async () => {
  for (const [id, status] of [
    [TENANT, "active"],
    [OTHER_TENANT, "active"],
    [SUSPENDED, "suspended"],
  ] as const) {
    await db
      .insert(tenants)
      .values({ id, name: `#1254 ${status}`, slug: `key-exp-${id}`, status })
      .onConflictDoNothing();
  }
  await clean();
});

beforeEach(async () => {
  await clean();
  mockAdd.mockClear();
  mockAdmins.mockReset();
  mockAdmins.mockResolvedValue(new Set<string>());
  await db
    .update(tenants)
    .set({ zitadelOrgId: null })
    .where(eq(tenants.id, TENANT));
});

afterAll(async () => {
  await clean();
  await db
    .delete(tenants)
    .where(inArray(tenants.id, [TENANT, OTHER_TENANT, SUSPENDED]));
});

describe("api key expiry notices (#1254)", () => {
  it("notifies the creator once at 14 days, with a link to the keys page", async () => {
    const id = await seedKey({
      name: "billing-sync",
      expiresInDays: 10,
      createdBy: "u-creator",
    });

    await expiryTick(NOW);

    const notices = await noticesFor(TENANT);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      userId: "u-creator",
      link: "/api-keys",
    });
    expect(notices[0]?.body).toContain('"billing-sync"');
    expect(notices[0]?.body).toContain("expires in 10 days");
    expect(await marker(id)).toBe(14);
    expect(mockAdd).toHaveBeenCalledTimes(1);
  });

  it("does not repeat the notice on later runs", async () => {
    await seedKey({ name: "once", expiresInDays: 10 });
    await expiryTick(NOW);
    await expiryTick(at(1));
    await expiryTick(at(2));
    expect(await noticesFor(TENANT)).toHaveLength(1);
  });

  it("sends a second notice at 3 days, then no more", async () => {
    const id = await seedKey({ name: "twice", expiresInDays: 10 });
    await expiryTick(NOW);
    await expiryTick(at(8)); // two days left
    expect(await noticesFor(TENANT)).toHaveLength(2);
    expect(await marker(id)).toBe(3);
    await expiryTick(at(8.5));
    expect(await noticesFor(TENANT)).toHaveLength(2);
    expect((await noticesFor(TENANT))[1]?.body ?? "").toMatch(
      /expires in \d+ days?/,
    );
  });

  it("sends only the 3-day notice for a key first seen inside 3 days", async () => {
    const id = await seedKey({ name: "late", expiresInDays: 2 });
    await expiryTick(NOW);
    expect(await noticesFor(TENANT)).toHaveLength(1);
    expect(await marker(id)).toBe(3);
  });

  it("two overlapping runs send one notice", async () => {
    await seedKey({ name: "race", expiresInDays: 5 });
    await Promise.all([expiryTick(NOW), expiryTick(NOW)]);
    expect(await noticesFor(TENANT)).toHaveLength(1);
  });

  it("a reader that saw no marker cannot send a threshold that was already claimed", async () => {
    const id = await seedKey({ name: "stale", expiresInDays: 10 });
    const stale = {
      id,
      name: "stale",
      createdBy: "u-owner",
      expiresAt: at(10),
      expiryNoticeDays: null,
    };

    expect(await sendOneNotice(TENANT, stale, 14, NOW)).toBe(true);
    expect(await sendOneNotice(TENANT, stale, 14, NOW)).toBe(false);
    expect(await noticesFor(TENANT)).toHaveLength(1);

    // a tighter threshold is still allowed, a looser one never is
    expect(await sendOneNotice(TENANT, stale, 3, NOW)).toBe(true);
    expect(await sendOneNotice(TENANT, stale, 14, NOW)).toBe(false);
    expect(await noticesFor(TENANT)).toHaveLength(2);
    expect(await marker(id)).toBe(3);
  });

  it("does not claim a key that was revoked after it was read", async () => {
    const id = await seedKey({
      name: "late-revoke",
      expiresInDays: 5,
      revoked: true,
    });
    const stale = {
      id,
      name: "late-revoke",
      createdBy: "u-owner",
      expiresAt: at(5),
      expiryNoticeDays: null,
    };
    expect(await sendOneNotice(TENANT, stale, 14, NOW)).toBe(false);
    expect(await noticesFor(TENANT)).toHaveLength(0);
    expect(await marker(id)).toBeNull();
  });

  it("leaves out far-off, never-expiring, revoked, expired and creator-less keys", async () => {
    await seedKey({ name: "far", expiresInDays: 40 });
    await seedKey({ name: "never", expiresInDays: null });
    await seedKey({ name: "revoked", expiresInDays: 5, revoked: true });
    await seedKey({ name: "expired", expiresInDays: -1 });
    const orphan = await seedKey({
      name: "orphan",
      expiresInDays: 5,
      createdBy: null,
    });

    await expiryTick(NOW);

    expect(await noticesFor(TENANT)).toHaveLength(0);
    expect(await marker(orphan)).toBeNull();
  });

  it("leaves out a key whose replacement is live, and notifies about the replacement later", async () => {
    const old = await seedKey({ name: "old", expiresInDays: 1 });
    await seedKey({ name: "successor", expiresInDays: 365, rotatedFrom: old });

    await expiryTick(NOW);

    expect(await noticesFor(TENANT)).toHaveLength(0);
    expect(await marker(old)).toBeNull();
  });

  it("still notifies when the replacement was revoked", async () => {
    const old = await seedKey({ name: "old2", expiresInDays: 5 });
    await seedKey({
      name: "successor",
      expiresInDays: 365,
      rotatedFrom: old,
      revoked: true,
    });

    await expiryTick(NOW);

    expect(await noticesFor(TENANT)).toHaveLength(1);
  });

  it("keeps tenants apart: each creator is told about their own tenant's key", async () => {
    await seedKey({ name: "a-key", expiresInDays: 5, createdBy: "u-a" });
    await seedKey({
      tenantId: OTHER_TENANT,
      name: "b-key",
      expiresInDays: 5,
      createdBy: "u-b",
    });

    await expiryTick(NOW);

    expect((await noticesFor(TENANT)).map((r) => r.userId)).toEqual(["u-a"]);
    expect((await noticesFor(OTHER_TENANT)).map((r) => r.userId)).toEqual([
      "u-b",
    ]);
    expect((await noticesFor(TENANT))[0]?.body).toContain("a-key");
    expect((await noticesFor(OTHER_TENANT))[0]?.body).toContain("b-key");
  });

  it("sends nothing for a suspended tenant", async () => {
    const id = await seedKey({
      tenantId: SUSPENDED,
      name: "s-key",
      expiresInDays: 5,
    });
    await expiryTick(NOW);
    expect(await noticesFor(SUSPENDED)).toHaveLength(0);
    expect(await marker(id)).toBeNull();
  });

  it("strips angle brackets from a key name before it goes into the notice", async () => {
    await seedKey({ name: "<b>sneaky</b>", expiresInDays: 5 });
    await expiryTick(NOW);
    expect((await noticesFor(TENANT))[0]?.body).toContain('"bsneaky/b"');
  });

  describe("who is told (#1311, #1286 G1)", () => {
    const withOrg = async (): Promise<void> => {
      await db
        .update(tenants)
        .set({ zitadelOrgId: ORG })
        .where(eq(tenants.id, TENANT));
    };

    it("tells the creator while they are still an admin, and asks the identity provider about the right org", async () => {
      await withOrg();
      mockAdmins.mockResolvedValue(new Set(["u-owner", "u-other-admin"]));
      await seedKey({ name: "k", expiresInDays: 10 });

      await expiryTick(NOW);

      const notices = await noticesFor(TENANT);
      expect(notices.map((n) => n.userId)).toEqual(["u-owner"]);
      expect(mockAdmins).toHaveBeenCalledWith(ORG, "admin");
    });

    it("tells the current admins instead when the creator is no longer one", async () => {
      await withOrg();
      mockAdmins.mockResolvedValue(new Set(["u-admin-b", "u-admin-a"]));
      await seedKey({ name: "k", expiresInDays: 10, createdBy: "u-left" });

      await expiryTick(NOW);

      const notices = await noticesFor(TENANT);
      // One notification with both admins as recipients; the creator who left gets nothing.
      expect(notices.map((n) => n.userId).sort()).toEqual([
        "u-admin-a",
        "u-admin-b",
      ]);
      expect(notices.map((n) => n.userId)).not.toContain("u-left");
    });

    it("still marks the key as notified, so the admins are not told again", async () => {
      await withOrg();
      mockAdmins.mockResolvedValue(new Set(["u-admin-a"]));
      const id = await seedKey({
        name: "k",
        expiresInDays: 10,
        createdBy: "u-left",
      });

      await expiryTick(NOW);
      await expiryTick(NOW);

      expect(await marker(id)).toBe(14);
      expect(await noticesFor(TENANT)).toHaveLength(1);
    });

    it("tells the creator when the admin list cannot be read", async () => {
      await withOrg();
      mockAdmins.mockRejectedValue(new Error("identity provider down"));
      await seedKey({ name: "k", expiresInDays: 10 });

      await expiryTick(NOW);

      expect((await noticesFor(TENANT)).map((n) => n.userId)).toEqual([
        "u-owner",
      ]);
    });

    it("tells the creator when the identity provider lists no admins", async () => {
      await withOrg();
      await seedKey({ name: "k", expiresInDays: 10 });

      await expiryTick(NOW);

      expect((await noticesFor(TENANT)).map((n) => n.userId)).toEqual([
        "u-owner",
      ]);
    });

    it("does not ask at all for a tenant with no organisation, or when no notice is due", async () => {
      await seedKey({ name: "k", expiresInDays: 10 });
      await expiryTick(NOW);
      expect(mockAdmins).not.toHaveBeenCalled();

      await withOrg();
      await clean();
      await seedKey({ name: "far", expiresInDays: 200 });
      await expiryTick(NOW);
      expect(mockAdmins).not.toHaveBeenCalled();
    });

    it("asks once per tenant per run, however many keys are due", async () => {
      await withOrg();
      mockAdmins.mockResolvedValue(new Set(["u-owner"]));
      await seedKey({ name: "a", expiresInDays: 10 });
      await seedKey({ name: "b", expiresInDays: 11 });
      await seedKey({ name: "c", expiresInDays: 12 });

      await expiryTick(NOW);

      expect(mockAdmins).toHaveBeenCalledTimes(1);
      expect(await noticesFor(TENANT)).toHaveLength(3);
    });
  });

  describe("a service key's contact (#1473, Q-A2)", () => {
    it("tells the creator in-app and hands the service id to the e-mail job", async () => {
      const [service] = await db
        .insert(registeredServices)
        .values({
          tenantId: TENANT,
          name: "Billing sync",
          contactEmail: "billing-ops@example.com",
          createdBy: "u-owner",
        })
        .returning({ id: registeredServices.id });
      await seedKey({
        name: "svc-key",
        expiresInDays: 10,
        serviceId: service!.id,
      });

      await expiryTick(NOW);

      expect((await noticesFor(TENANT)).map((r) => r.userId)).toEqual([
        "u-owner",
      ]);
      expect(mockAdd).toHaveBeenCalledTimes(1);
      expect(mockAdd.mock.calls[0]?.[1]).toMatchObject({
        tenantId: TENANT,
        serviceId: service!.id,
      });
    });

    it("reads a service's contact only within its own tenant", async () => {
      const [service] = await db
        .insert(registeredServices)
        .values({
          tenantId: OTHER_TENANT,
          name: "Other tenant's service",
          contactEmail: "other-ops@example.com",
          createdBy: "u-other",
        })
        .returning({ id: registeredServices.id });

      expect(await readServiceContact(OTHER_TENANT, service!.id)).toEqual({
        name: "Other tenant's service",
        contactEmail: "other-ops@example.com",
        status: "active",
      });
      expect(await readServiceContact(TENANT, service!.id)).toBeUndefined();
    });

    it("leaves a person key's e-mail job without a service id", async () => {
      await seedKey({ name: "person-key", expiresInDays: 10 });

      await expiryTick(NOW);

      expect(mockAdd).toHaveBeenCalledTimes(1);
      expect(mockAdd.mock.calls[0]?.[1]).not.toHaveProperty("serviceId");
    });
  });
});
