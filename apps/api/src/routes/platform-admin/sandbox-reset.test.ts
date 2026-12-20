import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { PlatformAdminAuthContext } from "@platform/auth";

const { mockPlatformAdmin } = vi.hoisted(() => ({
  mockPlatformAdmin: {
    userId: "pa-1",
    roles: ["platform_admin"],
    email: "ops@openwind.io",
    displayName: "Ops",
  },
}));

// The real requireFreshMfa is unit-tested in packages/auth; here it is a switch, so these
// tests prove the route is mounted behind it and never reaches its work without it (#865).
const freshState = vi.hoisted(() => ({ fresh: true }));

vi.mock("@platform/auth", () => ({
  requireFreshMfa:
    () =>
    async (
      c: Context<{ Variables: { platformAdmin: PlatformAdminAuthContext } }>,
      next: Next,
    ): Promise<Response | void> => {
      if (!freshState.fresh) {
        return c.json(
          { error: "MFA_REAUTH_REQUIRED", message: "Enter a new code" },
          403,
        );
      }
      await next();
    },
  requirePlatformAdmin:
    () =>
    async (
      c: Context<{ Variables: { platformAdmin: PlatformAdminAuthContext } }>,
      next: Next,
    ) => {
      c.set("platformAdmin", mockPlatformAdmin as PlatformAdminAuthContext);
      await next();
    },
}));

const mockSelectRows = vi.fn();
const mockTx = {
  select: () => ({
    from: () => ({
      where: () => ({
        limit: () => mockSelectRows(),
      }),
    }),
  }),
};

vi.mock("@platform/db", () => ({
  tenants: { id: "id", isSandbox: "isSandbox" },
  withPlatformAdminContext: (fn: (tx: unknown) => unknown) => fn(mockTx),
  acquireTenantAdvisoryLock: (...args: unknown[]) =>
    mockAcquireTenantAdvisoryLock(...args),
}));

vi.mock("drizzle-orm", () => ({ eq: (a: unknown, b: unknown) => [a, b] }));

const mockAcquireTenantAdvisoryLock = vi.fn();
const mockQueueAdd = vi.fn();
vi.mock("../../lib/sandbox-reset-queue.js", () => ({
  sandboxResetQueue: { add: (...args: unknown[]) => mockQueueAdd(...args) },
  sandboxResetQueueEvents: {},
}));

vi.mock("@platform/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

const mockFindDemoPack = vi.fn();
vi.mock("../../lib/demo-packs.js", () => ({
  PACK_ID_PATTERN: /^[a-z0-9][a-z0-9-]{0,63}$/,
  findDemoPack: (...args: unknown[]) => mockFindDemoPack(...args),
}));

const { sandboxResetHandler } = await import("./sandbox-reset.js");

function makeApp() {
  const app = new Hono<{
    Variables: { platformAdmin: PlatformAdminAuthContext };
  }>();
  app.post("/sandboxes/:tenantId/reset", ...sandboxResetHandler);
  return app;
}

const TENANT_ID = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  vi.clearAllMocks();
  freshState.fresh = true;
  mockSelectRows.mockResolvedValue([{ id: TENANT_ID, isSandbox: true }]);
});

describe("POST /sandboxes/:tenantId/reset", () => {
  it("returns 403 MFA_REAUTH_REQUIRED without a fresh MFA verification, before any lookup or lock (#865)", async () => {
    freshState.fresh = false;

    const res = await makeApp().request(`/sandboxes/${TENANT_ID}/reset`, {
      method: "POST",
    });

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "MFA_REAUTH_REQUIRED" });
    expect(mockSelectRows).not.toHaveBeenCalled();
    expect(mockAcquireTenantAdvisoryLock).not.toHaveBeenCalled();
  });

  it("returns 404 when no such tenant exists", async () => {
    mockSelectRows.mockResolvedValue([]);
    const app = makeApp();

    const res = await app.request(`/sandboxes/${TENANT_ID}/reset`, {
      method: "POST",
    });

    expect(res.status).toBe(404);
    expect(mockAcquireTenantAdvisoryLock).not.toHaveBeenCalled();
  });

  it("returns 404 when the tenant exists but is not a sandbox", async () => {
    mockSelectRows.mockResolvedValue([{ id: TENANT_ID, isSandbox: false }]);
    const app = makeApp();

    const res = await app.request(`/sandboxes/${TENANT_ID}/reset`, {
      method: "POST",
    });

    expect(res.status).toBe(404);
    expect(mockAcquireTenantAdvisoryLock).not.toHaveBeenCalled();
  });

  it("returns 409 when the sandbox-lifecycle lock is already held", async () => {
    mockAcquireTenantAdvisoryLock.mockResolvedValue({
      acquired: false,
      release: vi.fn(),
    });
    const app = makeApp();

    const res = await app.request(`/sandboxes/${TENANT_ID}/reset`, {
      method: "POST",
    });

    expect(res.status).toBe(409);
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });

  it("acquires the lock, enqueues, awaits completion, releases the lock, and returns 200", async () => {
    const mockRelease = vi.fn().mockResolvedValue(undefined);
    mockAcquireTenantAdvisoryLock.mockResolvedValue({
      acquired: true,
      release: mockRelease,
    });
    const mockWaitUntilFinished = vi.fn().mockResolvedValue(undefined);
    mockQueueAdd.mockResolvedValue({
      waitUntilFinished: mockWaitUntilFinished,
    });
    const app = makeApp();

    const res = await app.request(`/sandboxes/${TENANT_ID}/reset`, {
      method: "POST",
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ data: { tenantId: TENANT_ID } });
    expect(mockQueueAdd).toHaveBeenCalledWith(
      "reset",
      { tenantId: TENANT_ID, requestedBy: "pa-1" },
      expect.objectContaining({ jobId: expect.any(String) }),
    );
    expect(mockWaitUntilFinished).toHaveBeenCalled();
    expect(mockRelease).toHaveBeenCalled();
  });

  describe("with a demo pack (ADR-022 Amendment 1, #1261)", () => {
    const post = (body?: unknown) =>
      makeApp().request(`/sandboxes/${TENANT_ID}/reset`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });

    function readyToEnqueue() {
      mockAcquireTenantAdvisoryLock.mockResolvedValue({
        acquired: true,
        release: vi.fn().mockResolvedValue(undefined),
      });
      const wait = vi.fn().mockResolvedValue(undefined);
      mockQueueAdd.mockResolvedValue({ waitUntilFinished: wait });
      return wait;
    }

    it("queues the pack id when the platform admin changes the pack, and waits for the longer limit", async () => {
      const wait = readyToEnqueue();
      mockFindDemoPack.mockResolvedValue({ id: "other-pack" });

      const res = await post({ pack: "other-pack" });

      expect(res.status).toBe(200);
      expect(mockFindDemoPack).toHaveBeenCalledWith("other-pack");
      expect(mockQueueAdd).toHaveBeenCalledWith(
        "reset",
        { tenantId: TENANT_ID, requestedBy: "pa-1", pack: "other-pack" },
        expect.anything(),
      );
      expect(wait).toHaveBeenCalledWith(expect.anything(), 300_000);
    });

    it("waits for the longer limit when the sandbox already has a pack, though none is asked for", async () => {
      const wait = readyToEnqueue();
      mockSelectRows.mockResolvedValue([
        { id: TENANT_ID, isSandbox: true, demoPack: "housekeeping" },
      ]);

      const res = await post();

      expect(res.status).toBe(200);
      expect(mockQueueAdd).toHaveBeenCalledWith(
        "reset",
        { tenantId: TENANT_ID, requestedBy: "pa-1" },
        expect.anything(),
      );
      expect(wait).toHaveBeenCalledWith(expect.anything(), 300_000);
    });

    it("keeps the short limit for a sandbox with no pack", async () => {
      const wait = readyToEnqueue();

      await post();

      expect(wait).toHaveBeenCalledWith(expect.anything(), 60_000);
    });

    it("refuses to switch a sandbox that has a pack to another, before taking the lock or queueing", async () => {
      mockFindDemoPack.mockResolvedValue({ id: "other-pack" });
      mockSelectRows.mockResolvedValue([
        { id: TENANT_ID, isSandbox: true, demoPack: "housekeeping" },
      ]);

      const res = await post({ pack: "other-pack" });

      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: string; message: string };
      expect(body.error).toBe("PACK_SWITCH_UNSUPPORTED");
      expect(body.message).toContain("create a new sandbox");
      expect(mockAcquireTenantAdvisoryLock).not.toHaveBeenCalled();
      expect(mockQueueAdd).not.toHaveBeenCalled();
    });

    it("accepts the pack the sandbox already has", async () => {
      readyToEnqueue();
      mockFindDemoPack.mockResolvedValue({ id: "housekeeping" });
      mockSelectRows.mockResolvedValue([
        { id: TENANT_ID, isSandbox: true, demoPack: "housekeeping" },
      ]);

      const res = await post({ pack: "housekeeping" });

      expect(res.status).toBe(200);
    });

    it("refuses a pack that is not installed on this host before taking the lock or queueing", async () => {
      mockFindDemoPack.mockResolvedValue(null);

      const res = await post({ pack: "no-such-pack" });

      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe(
        "UNKNOWN_PACK",
      );
      expect(mockAcquireTenantAdvisoryLock).not.toHaveBeenCalled();
      expect(mockQueueAdd).not.toHaveBeenCalled();
    });

    it("treats a pack of null as 'forget the recorded pack': queued as null, no pack lookup, the short wait", async () => {
      const wait = readyToEnqueue();
      mockSelectRows.mockResolvedValue([
        { id: TENANT_ID, isSandbox: true, demoPack: "gone-pack" },
      ]);

      const res = await post({ pack: null });

      expect(res.status).toBe(200);
      expect(mockFindDemoPack).not.toHaveBeenCalled();
      expect(mockQueueAdd).toHaveBeenCalledWith(
        "reset",
        { tenantId: TENANT_ID, requestedBy: "pa-1", pack: null },
        expect.anything(),
      );
      expect(wait).toHaveBeenCalledWith(expect.anything(), 60_000);
    });

    it("rejects a body that cannot be parsed instead of quietly running a plain reset", async () => {
      const res = await makeApp().request(`/sandboxes/${TENANT_ID}/reset`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: '{"pack": "oth',
      });

      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe(
        "VALIDATION_ERROR",
      );
      expect(mockAcquireTenantAdvisoryLock).not.toHaveBeenCalled();
      expect(mockQueueAdd).not.toHaveBeenCalled();
    });

    it("still treats an empty body, with or without a JSON content type, as no request to change anything", async () => {
      readyToEnqueue();

      expect((await post()).status).toBe(200);
      const blank = await makeApp().request(`/sandboxes/${TENANT_ID}/reset`, {
        method: "POST",
        body: "   ",
      });
      expect(blank.status).toBe(200);
    });

    it("rejects a body that is not just an optional pack id", async () => {
      for (const body of [
        { pack: "../etc" },
        { pack: 5 },
        { pack: "ok", extra: 1 },
      ]) {
        const res = await post(body);
        expect(res.status, JSON.stringify(body)).toBe(400);
      }
      expect(mockQueueAdd).not.toHaveBeenCalled();
    });
  });

  it("returns 503 and releases the lock when enqueueing fails", async () => {
    const mockRelease = vi.fn().mockResolvedValue(undefined);
    mockAcquireTenantAdvisoryLock.mockResolvedValue({
      acquired: true,
      release: mockRelease,
    });
    mockQueueAdd.mockRejectedValue(new Error("redis down"));
    const app = makeApp();

    const res = await app.request(`/sandboxes/${TENANT_ID}/reset`, {
      method: "POST",
    });

    expect(res.status).toBe(503);
    expect(mockRelease).toHaveBeenCalled();
  });

  it("returns 500 and releases the lock when the reset job itself fails", async () => {
    const mockRelease = vi.fn().mockResolvedValue(undefined);
    mockAcquireTenantAdvisoryLock.mockResolvedValue({
      acquired: true,
      release: mockRelease,
    });
    const mockWaitUntilFinished = vi
      .fn()
      .mockRejectedValue(new Error("job failed"));
    mockQueueAdd.mockResolvedValue({
      waitUntilFinished: mockWaitUntilFinished,
      getState: () => Promise.resolve("failed"),
    });
    const app = makeApp();

    const res = await app.request(`/sandboxes/${TENANT_ID}/reset`, {
      method: "POST",
    });

    expect(res.status).toBe(500);
    expect(mockRelease).toHaveBeenCalled();
  });

  it("returns 504 RESET_TIMEOUT and releases the lock when the reset job times out waiting for worker (#864)", async () => {
    const mockRelease = vi.fn().mockResolvedValue(undefined);
    mockAcquireTenantAdvisoryLock.mockResolvedValue({
      acquired: true,
      release: mockRelease,
    });
    const mockWaitUntilFinished = vi
      .fn()
      .mockRejectedValue(
        new Error(
          "Job wait sandbox-reset timed out before finishing, no finish notification arrived after 60000ms (id=job-1)",
        ),
      );
    mockQueueAdd.mockResolvedValue({
      waitUntilFinished: mockWaitUntilFinished,
      getState: () => Promise.resolve("active"),
    });
    const app = makeApp();

    const res = await app.request(`/sandboxes/${TENANT_ID}/reset`, {
      method: "POST",
    });

    expect(res.status).toBe(504);
    expect((await res.json()) as { error: string }).toMatchObject({
      error: "RESET_TIMEOUT",
    });
    expect(mockRelease).toHaveBeenCalled();
  });

  it("returns 500, not 504, when the job failed with a message that itself says 'timed out' (#994)", async () => {
    const mockRelease = vi.fn().mockResolvedValue(undefined);
    mockAcquireTenantAdvisoryLock.mockResolvedValue({
      acquired: true,
      release: mockRelease,
    });
    mockQueueAdd.mockResolvedValue({
      waitUntilFinished: vi
        .fn()
        .mockRejectedValue(
          new Error("Zitadel request timed out after 10000ms"),
        ),
      getState: () => Promise.resolve("failed"),
    });
    const app = makeApp();

    const res = await app.request(`/sandboxes/${TENANT_ID}/reset`, {
      method: "POST",
    });

    expect(res.status).toBe(500);
    expect((await res.json()) as { error: string }).toMatchObject({
      error: "RESET_FAILED",
    });
    expect(mockRelease).toHaveBeenCalled();
  });

  // #1261 review: a pack the worker refuses must reach the admin with its own code and reason, not as a generic 500.
  it.each([
    [
      "SANDBOX_RESET_PACK_SANDBOX_NOT_EMPTY: this sandbox already has teams",
      409,
      "PACK_SANDBOX_NOT_EMPTY",
    ],
    [
      'SANDBOX_RESET_PACK_INVALID: pack "x": the manifest is missing a title',
      422,
      "PACK_INVALID",
    ],
    [
      'SANDBOX_RESET_PACK_APPLY_FAILED: "x" did not apply; the reason is in the worker log',
      500,
      "PACK_APPLY_FAILED",
    ],
  ])(
    "answers a worker refusal %j with its own code",
    async (reason, status, error) => {
      mockAcquireTenantAdvisoryLock.mockResolvedValue({
        acquired: true,
        release: vi.fn().mockResolvedValue(undefined),
      });
      mockQueueAdd.mockResolvedValue({
        waitUntilFinished: vi.fn().mockRejectedValue(new Error(reason)),
        getState: () => Promise.resolve("failed"),
      });
      const app = makeApp();

      const res = await app.request(`/sandboxes/${TENANT_ID}/reset`, {
        method: "POST",
      });

      expect(res.status).toBe(status);
      const body = (await res.json()) as { error: string; message: string };
      expect(body.error).toBe(error);
      expect(body.message).toBe(reason.slice(reason.indexOf(": ") + 2));
    },
  );

  it("keeps the generic answer for a failure it does not recognise, such as a stray database message", async () => {
    mockAcquireTenantAdvisoryLock.mockResolvedValue({
      acquired: true,
      release: vi.fn().mockResolvedValue(undefined),
    });
    mockQueueAdd.mockResolvedValue({
      waitUntilFinished: vi
        .fn()
        .mockRejectedValue(new Error('relation "teams" does not exist')),
      getState: () => Promise.resolve("failed"),
    });
    const app = makeApp();

    const res = await app.request(`/sandboxes/${TENANT_ID}/reset`, {
      method: "POST",
    });

    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: string; message: string };
    expect(body.error).toBe("RESET_FAILED");
    expect(body.message).not.toMatch(/teams/);
  });

  it("returns 500 when the wait failed and the job's state cannot be read (#994)", async () => {
    mockAcquireTenantAdvisoryLock.mockResolvedValue({
      acquired: true,
      release: vi.fn().mockResolvedValue(undefined),
    });
    mockQueueAdd.mockResolvedValue({
      waitUntilFinished: vi.fn().mockRejectedValue(new Error("redis down")),
      getState: () => Promise.reject(new Error("redis down")),
    });
    const app = makeApp();

    const res = await app.request(`/sandboxes/${TENANT_ID}/reset`, {
      method: "POST",
    });

    expect(res.status).toBe(500);
  });

  it("returns 200 when the job finished just after the wait gave up (#994)", async () => {
    mockAcquireTenantAdvisoryLock.mockResolvedValue({
      acquired: true,
      release: vi.fn().mockResolvedValue(undefined),
    });
    mockQueueAdd.mockResolvedValue({
      waitUntilFinished: vi
        .fn()
        .mockRejectedValue(
          new Error(
            "Job wait x timed out before finishing, no finish notification arrived after 60000ms (id=job-1)",
          ),
        ),
      getState: () => Promise.resolve("completed"),
    });
    const app = makeApp();

    const res = await app.request(`/sandboxes/${TENANT_ID}/reset`, {
      method: "POST",
    });

    expect(res.status).toBe(200);
  });

  it("still releases the lock even when release itself would otherwise mask a 200 response", async () => {
    const mockRelease = vi.fn().mockRejectedValue(new Error("unlock blip"));
    mockAcquireTenantAdvisoryLock.mockResolvedValue({
      acquired: true,
      release: mockRelease,
    });
    const mockWaitUntilFinished = vi.fn().mockResolvedValue(undefined);
    mockQueueAdd.mockResolvedValue({
      waitUntilFinished: mockWaitUntilFinished,
    });
    const app = makeApp();

    const res = await app.request(`/sandboxes/${TENANT_ID}/reset`, {
      method: "POST",
    });

    expect(res.status).toBe(200);
    expect(mockRelease).toHaveBeenCalled();
  });
});
