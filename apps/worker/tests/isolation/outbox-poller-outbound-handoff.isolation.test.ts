/**
 * #1695: a notification made by a rule is queued for sending only once it is committed. The
 * hand-off is an outbox row, so the poller cannot see it while the rule's transaction is open,
 * however long that lasts. Real database, real executor path for the hand-off and real poller;
 * only the BullMQ queues are mocked.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, tenants, outboxEvents, withTenantContext } from "@platform/db";

const mockOutboundAdd = vi.fn().mockResolvedValue(undefined);

vi.mock("../../src/queues.js", () => ({
  automationQueue: { add: vi.fn().mockResolvedValue(undefined) },
  notifyOutboundQueue: {
    add: (...args: unknown[]) => mockOutboundAdd(...args),
  },
}));

const { startOutboxPoller, stopOutboxPoller } =
  await import("../../src/outbox-poller.js");
const { requestOutboundHandoff } = await import("@platform/automation-engine");

const TENANT = randomUUID();
const NOTIFICATION = randomUUID();

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const jobsForThis = (): unknown[][] =>
  mockOutboundAdd.mock.calls.filter(
    (c) => (c[1] as { notificationId: string }).notificationId === NOTIFICATION,
  );

beforeAll(async () => {
  await db.insert(tenants).values({
    id: TENANT,
    name: "#1695 hand-off",
    slug: `handoff-1695-${TENANT}`,
  });
});

afterAll(async () => {
  await stopOutboxPoller();
  await db.delete(outboxEvents).where(eq(outboxEvents.tenantId, TENANT));
  await db.delete(tenants).where(eq(tenants.id, TENANT));
});

describe("outbound hand-off (#1695)", () => {
  it("queues nothing while the transaction is open, and one job after the commit", async () => {
    startOutboxPoller(50);

    await withTenantContext(TENANT, async (tx) => {
      await requestOutboundHandoff(tx, TENANT, NOTIFICATION);
      await sleep(300);
      expect(jobsForThis()).toHaveLength(0);
    });
    await sleep(300);

    expect(jobsForThis()).toEqual([
      [
        "dispatch",
        { notificationId: NOTIFICATION, tenantId: TENANT },
        { jobId: NOTIFICATION },
      ],
    ]);
  });

  it("queues nothing when the transaction rolls back", async () => {
    const rolledBack = randomUUID();
    await expect(
      withTenantContext(TENANT, async (tx) => {
        await requestOutboundHandoff(tx, TENANT, rolledBack);
        throw new Error("rule failed");
      }),
    ).rejects.toThrow("rule failed");
    await sleep(300);

    expect(
      mockOutboundAdd.mock.calls.filter(
        (c) =>
          (c[1] as { notificationId: string }).notificationId === rolledBack,
      ),
    ).toHaveLength(0);
  });
});
