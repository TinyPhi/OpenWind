import { describe, it, expect, vi } from "vitest";

const dbTransaction = vi.fn();
vi.mock("@platform/config", () => ({ env: { SKIP_AV_SCAN: true } }));
vi.mock("@platform/db", () => ({
  files: {},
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

describe("requeueUnscannedFiles while scanning is skipped (#1353)", () => {
  it("refuses, and touches neither the database nor the queue", async () => {
    await expect(
      requeueUnscannedFiles(
        { transaction: dbTransaction } as never,
        {} as never,
        "aaaaaaaa-1353-4000-a000-000000000001",
      ),
    ).rejects.toMatchObject({ code: "SCAN_DISABLED" });
    expect(dbTransaction).not.toHaveBeenCalled();
  });
});
