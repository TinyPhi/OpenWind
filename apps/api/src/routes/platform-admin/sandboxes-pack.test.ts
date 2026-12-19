import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { PlatformAdminAuthContext } from "@platform/auth";

/**
 * ADR-022 Amendment 1 (#1261): picking a demo pack when a sandbox is created, and the list that feeds the picker.
 * The packs are real folders in a temporary directory, so the route and the manifest reader are tested together.
 */

// Made before the module mocks below are evaluated, because the config mock needs the path.
const { packsDir } = await vi.hoisted(async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  return { packsDir: mkdtempSync(join(tmpdir(), "sandboxes-pack-")) };
});

vi.mock("@platform/auth", () => ({
  requirePlatformAdmin:
    () =>
    async (
      c: Context<{ Variables: { platformAdmin: PlatformAdminAuthContext } }>,
      next: Next,
    ) => {
      c.set("platformAdmin", {
        userId: "pa-1",
        roles: ["platform_admin"],
        email: "ops@openwind.io",
        displayName: "Ops",
      } as PlatformAdminAuthContext);
      await next();
    },
  getSandboxHandoverCredentials: vi.fn(),
}));

const mockDbInsertValues = vi.fn().mockResolvedValue(undefined);
vi.mock("@platform/db", () => ({
  db: {
    insert: () => ({ values: (...a: unknown[]) => mockDbInsertValues(...a) }),
    delete: () => ({ where: vi.fn().mockResolvedValue(undefined) }),
  },
  sandboxProvisioningJobs: { id: "id" },
  tenants: { id: "id" },
  withPlatformAdminContext: (fn: (tx: unknown) => unknown) => fn({}),
  checkSandboxQuota: vi
    .fn()
    .mockResolvedValue({ allowed: true, current: 1, limit: 10 }),
  toProvisioningProgressView: (row: unknown) => row,
}));
vi.mock("drizzle-orm", () => ({ eq: (a: unknown, b: unknown) => [a, b] }));
vi.mock("@platform/config", () => ({
  env: { PLATFORM_ADMIN_MAX_ACTIVE_SANDBOXES: 10, DEMO_PACKS_DIR: packsDir },
}));

const mockQueueAdd = vi.fn();
vi.mock("../../lib/sandbox-provisioning-queue.js", () => ({
  sandboxProvisioningQueue: { add: (...a: unknown[]) => mockQueueAdd(...a) },
}));
vi.mock("../../lib/rate-limit-tiers.js", () => ({
  enforceSandboxProvisioningRateLimit: vi
    .fn()
    .mockResolvedValue({ allowed: true, remaining: 2, resetAt: 0 }),
}));
vi.mock("@platform/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

const { createSandboxHandler } = await import("./sandboxes.js");
const { demoPacksHandler } = await import("./demo-packs.js");

function addPack(id: string, extra: Record<string, unknown> = {}): void {
  mkdirSync(join(packsDir, id), { recursive: true });
  writeFileSync(
    join(packsDir, id, "pack.json"),
    JSON.stringify({
      id,
      version: 2,
      title: `Pack ${id}`,
      vertical: "x",
      personas: [{ id: "a", label: "A", role: "admin" }],
      ...extra,
    }),
  );
}

function makeApp() {
  const app = new Hono<{
    Variables: { platformAdmin: PlatformAdminAuthContext };
  }>();
  app.post("/sandboxes", ...createSandboxHandler);
  app.get("/demo-packs", ...demoPacksHandler);
  return app;
}

const create = (body: Record<string, unknown>) =>
  makeApp().request("/sandboxes", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mockQueueAdd.mockResolvedValue({ id: "job-1" });
  mockDbInsertValues.mockResolvedValue(undefined);
  rmSync(packsDir, { recursive: true, force: true });
  mkdirSync(packsDir, { recursive: true });
  addPack("own-config-pack");
  addPack("needs-modules-pack", { requiresModules: ["helpdesk"] });
});

afterAll(() => {
  rmSync(packsDir, { recursive: true, force: true });
});

describe("POST /platform-admin/sandboxes with a pack", () => {
  it("queues the pack id when the pack fits the module choice", async () => {
    const res = await create({
      orgName: "Acme",
      installCoreModules: false,
      pack: "own-config-pack",
    });

    expect(res.status).toBe(202);
    expect(mockQueueAdd).toHaveBeenCalledWith(
      "provision",
      {
        orgName: "Acme",
        trialDays: 14,
        installCoreModules: false,
        pack: "own-config-pack",
        requestedBy: "pa-1",
      },
      expect.anything(),
    );
  });

  it("queues no pack key at all when none was asked for", async () => {
    await create({ orgName: "Acme" });

    const payload = mockQueueAdd.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(Object.keys(payload).sort()).toEqual([
      "installCoreModules",
      "orgName",
      "requestedBy",
      "trialDays",
    ]);
  });

  it("refuses a pack that is not installed on this host, creating and queueing nothing", async () => {
    const res = await create({
      orgName: "Acme",
      installCoreModules: false,
      pack: "no-such-pack",
    });

    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe(
      "UNKNOWN_PACK",
    );
    expect(mockDbInsertValues).not.toHaveBeenCalled();
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });

  it("refuses a pack that brings its own configuration when the standard modules are ticked", async () => {
    const res = await create({ orgName: "Acme", pack: "own-config-pack" });

    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; message: string };
    expect(body.error).toBe("PACK_MODULES_CONFLICT");
    expect(body.message).toContain("untick");
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });

  it("refuses a pack that needs the standard modules when they are unticked, and accepts it when ticked", async () => {
    const refused = await create({
      orgName: "Acme",
      installCoreModules: false,
      pack: "needs-modules-pack",
    });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { message: string }).message).toContain(
      "helpdesk",
    );
    expect(mockQueueAdd).not.toHaveBeenCalled();

    const accepted = await create({
      orgName: "Acme",
      installCoreModules: true,
      pack: "needs-modules-pack",
    });
    expect(accepted.status).toBe(202);
  });

  it("rejects an id that is not shaped like a pack id before looking anything up", async () => {
    for (const pack of ["../etc", "Has Space", "UPPER", "a/b", ""]) {
      const res = await create({ orgName: "Acme", pack });
      expect(res.status, pack).toBe(400);
    }
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });
});

describe("GET /platform-admin/demo-packs", () => {
  it("lists the installed packs with their module requirements, and nothing else of them", async () => {
    const res = await makeApp().request("/demo-packs");

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: [
        {
          id: "needs-modules-pack",
          title: "Pack needs-modules-pack",
          version: "2",
          requiresModules: ["helpdesk"],
        },
        {
          id: "own-config-pack",
          title: "Pack own-config-pack",
          version: "2",
          requiresModules: [],
        },
      ],
    });
  });

  it("is an empty list on a host with no packs, which is how production looks", async () => {
    rmSync(packsDir, { recursive: true, force: true });

    const res = await makeApp().request("/demo-packs");

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: [] });
  });
});
