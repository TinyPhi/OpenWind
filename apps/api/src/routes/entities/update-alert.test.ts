import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Hono } from "hono";
import type { AuthContext } from "@platform/auth";

const TENANT = "00000000-0000-4000-a000-000000000001";
const ALERT = "00000000-0000-4000-a000-000000000002";
const OLD_FIRE_AT = new Date(Date.now() + 3_600_000);
const NEW_FIRE_AT = new Date(Date.now() + 7_200_000).toISOString();

// The "ticket-alerts" queue by job id. Like BullMQ, add() of an id that exists is ignored.
const jobs = new Map<string, { fireAt: string }>();
// The outbox rows the transaction wrote. The scheduler sees them once it commits.
let outbox: Array<{ alertId: string; fireAt: string }> = [];
let existingAlert: Record<string, unknown>;
/** Makes the next commit fail, once. */
let commitFails = false;
/** Set while Redis is down: removals wait for it, as in the real client. */
let redisDown: Promise<void> | null = null;

/** What apps/worker/src/alert-scheduler.ts does in one tick. */
function schedulerTick(): void {
  for (const row of outbox.splice(0)) {
    const id = `alert-${row.alertId}`;
    if (!jobs.has(id)) jobs.set(id, { fireAt: row.fireAt });
  }
}

const tx = {
  select: () => ({
    from: () => ({
      where: () => ({
        limit: () =>
          Object.assign(Promise.resolve([existingAlert]), {
            for: () => Promise.resolve([existingAlert]),
          }),
      }),
    }),
  }),
  update: () => ({
    set: (values: Record<string, unknown>) => ({
      where: () => ({
        returning: () => {
          existingAlert = { ...existingAlert, ...values };
          return Promise.resolve([existingAlert]);
        },
      }),
    }),
  }),
  insert: () => ({
    values: (row: { payload: { alertId: string; fireAt: string } }) => {
      outbox.push(row.payload);
      return Promise.resolve();
    },
  }),
};

vi.mock("@platform/db", () => ({
  entityInstances: {},
  ticketAlerts: {},
  outboxEvents: {},
  // The worst case for the race: the scheduler polls right after the commit.
  withTenantContext: async (
    _tenantId: string,
    fn: (t: typeof tx) => Promise<unknown>,
  ) => {
    const before = { alert: existingAlert, outbox: [...outbox] };
    try {
      const result = await fn(tx);
      if (commitFails) {
        commitFails = false;
        throw new Error("commit failed");
      }
      schedulerTick();
      return result;
    } catch (err) {
      existingAlert = before.alert;
      outbox = before.outbox;
      throw err;
    }
  },
}));

vi.mock("@platform/auth", () => ({
  requireAuth:
    () =>
    async (
      c: { set: (k: string, v: unknown) => void },
      next: () => Promise<void>,
    ) => {
      c.set("auth", {
        tenantId: TENANT,
        userId: "owner",
        roles: ["user"],
      } as AuthContext);
      return next();
    },
  requireRole: () => (_c: unknown, next: () => Promise<void>) => next(),
}));

vi.mock("../../lib/entity-access.js", () => ({
  explicitAccessListUserIds: () => [],
}));
vi.mock("../../lib/alert-outbox.js", () => ({
  voidPendingAlertOutboxRows: () => Promise.resolve(),
}));
vi.mock("../../lib/ticket-alerts-queue.js", () => ({
  ticketAlertsQueue: {
    remove: async (id: string) => {
      await redisDown;
      return jobs.delete(id) ? 1 : 0;
    },
  },
  ticketAlertJobId: (id: string) => `alert-${id}`,
}));

const { updateAlertHandler } = await import("./update-alert.js");
const { ALERT_JOB_REMOVAL_TIMEOUT_MS } =
  await import("../../lib/alert-job-removal.js");

const app = new Hono<{ Variables: { auth: AuthContext } }>();
app.patch("/:id/alerts/:alertId", ...updateAlertHandler);

const editFireAt = () =>
  app.request(`/ticket-1/alerts/${ALERT}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fireAt: NEW_FIRE_AT }),
  });

describe("PATCH /:id/alerts/:alertId", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    commitFails = false;
    redisDown = null;
    jobs.clear();
    outbox = [];
    existingAlert = {
      id: ALERT,
      createdBy: "owner",
      status: "pending",
      scope: "me",
      note: "Call back",
      fireAt: OLD_FIRE_AT,
      recipientsSnapshot: null,
    };
  });

  it("keeps a job with the new time when the scheduler polls right after the commit", async () => {
    jobs.set(`alert-${ALERT}`, { fireAt: OLD_FIRE_AT.toISOString() });

    const res = await editFireAt();

    expect(res.status).toBe(200);
    expect(jobs.get(`alert-${ALERT}`)).toEqual({ fireAt: NEW_FIRE_AT });
  });

  it("leaves the job of someone else's alert alone", async () => {
    existingAlert["createdBy"] = "somebody-else";
    const job = { fireAt: OLD_FIRE_AT.toISOString() };
    jobs.set(`alert-${ALERT}`, job);

    const res = await editFireAt();

    expect(res.status).toBe(404);
    expect(jobs.get(`alert-${ALERT}`)).toBe(job);
  });

  it("fails the edit and changes nothing when Redis does not answer in time", async () => {
    vi.useFakeTimers();
    redisDown = new Promise(() => {});
    const job = { fireAt: OLD_FIRE_AT.toISOString() };
    jobs.set(`alert-${ALERT}`, job);

    const pending = editFireAt();
    await vi.advanceTimersByTimeAsync(ALERT_JOB_REMOVAL_TIMEOUT_MS);
    const res = await pending;

    expect(res.status).toBe(503);
    expect(existingAlert["fireAt"]).toBe(OLD_FIRE_AT);
    expect(outbox).toEqual([]);
    expect(jobs.get(`alert-${ALERT}`)).toBe(job);
  });

  it("schedules the old time again when the timed-out removal still runs later", async () => {
    vi.useFakeTimers();
    let redisIsBack = (): void => {};
    redisDown = new Promise((resolve) => (redisIsBack = resolve));
    const job = { fireAt: OLD_FIRE_AT.toISOString() };
    jobs.set(`alert-${ALERT}`, job);

    const pending = editFireAt();
    await vi.advanceTimersByTimeAsync(ALERT_JOB_REMOVAL_TIMEOUT_MS);
    expect((await pending).status).toBe(503);
    redisIsBack();
    await vi.advanceTimersByTimeAsync(0);

    expect(jobs.get(`alert-${ALERT}`)).toEqual(job);
    expect(jobs.get(`alert-${ALERT}`)).not.toBe(job);
  });

  it("schedules the old time again when the commit fails after the job was removed", async () => {
    const job = { fireAt: OLD_FIRE_AT.toISOString() };
    jobs.set(`alert-${ALERT}`, job);
    commitFails = true;

    expect((await editFireAt()).status).toBe(500);
    await vi.waitFor(() => expect(jobs.get(`alert-${ALERT}`)).toEqual(job));
  });
});
