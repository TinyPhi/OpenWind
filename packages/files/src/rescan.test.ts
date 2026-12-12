import { describe, it, expect, vi, beforeEach } from "vitest";

const dbTransaction = vi.fn();
const { mockEnv, mockIsTenantActive } = vi.hoisted(() => ({
  mockEnv: { SKIP_AV_SCAN: true },
  mockIsTenantActive: vi.fn(),
}));
vi.mock("@platform/config", () => ({ env: mockEnv }));
vi.mock("@platform/db", () => ({
  files: {},
  isTenantActive: (...args: unknown[]) => mockIsTenantActive(...args),
}));
vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@platform/telemetry", () => ({
  Queue: class {
    add = vi.fn();
    close = vi.fn();
  },
}));
vi.mock("drizzle-orm", () => ({
  and: vi.fn(),
  eq: vi.fn(),
  sql: Object.assign(vi.fn(), { raw: vi.fn() }),
}));

const { requeueUnscannedFiles } = await import("./rescan.js");

const TENANT = "aaaaaaaa-1353-4000-a000-000000000001";

beforeEach(() => {
  vi.clearAllMocks();
  mockEnv.SKIP_AV_SCAN = true;
  mockIsTenantActive.mockResolvedValue(true);
});

describe("requeueUnscannedFiles while scanning is skipped (#1353)", () => {
  it("refuses, and touches neither the database nor the queue", async () => {
    await expect(
      requeueUnscannedFiles(
        { transaction: dbTransaction } as never,
        {} as never,
        TENANT,
      ),
    ).rejects.toMatchObject({ code: "SCAN_DISABLED" });
    expect(dbTransaction).not.toHaveBeenCalled();
  });
});

describe("requeueUnscannedFiles for a tenant that is not active (#1359 review)", () => {
  it("refuses before moving any file, because the worker skips scan jobs of such a tenant", async () => {
    mockEnv.SKIP_AV_SCAN = false;
    mockIsTenantActive.mockResolvedValue(false);
    await expect(
      requeueUnscannedFiles(
        { transaction: dbTransaction } as never,
        {} as never,
        TENANT,
      ),
    ).rejects.toMatchObject({ code: "TENANT_INACTIVE" });
    expect(mockIsTenantActive).toHaveBeenCalledWith(TENANT);
    expect(dbTransaction).not.toHaveBeenCalled();
  });
});
