/**
 * file-cleanup.test.ts
 *
 * Unit tests for the file cleanup worker.
 * DB and disk I/O are fully mocked.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { logger } from "@platform/logger";

// ── Mocks ──────────────────────────────────────────────────────────────────────

let capturedProcessor: (() => Promise<void>) | undefined;

vi.mock("bullmq", () => ({
  Worker: vi.fn().mockImplementation(function (
    _queue: string,
    processor: () => Promise<void>,
  ) {
    capturedProcessor = processor;
    return {
      on: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    };
  }),
  Queue: vi.fn().mockImplementation(() => ({
    add: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
  })),
}));

const mockUnlink = vi.fn().mockResolvedValue(undefined);

vi.mock("node:fs/promises", () => ({
  default: {
    unlink: (...args: unknown[]) => mockUnlink(...args),
  },
}));

vi.mock("@platform/files", () => ({
  resolveStoragePath: (storageKey: string) => `/data/files/${storageKey}`,
}));

const mockTenantRows = vi.fn();
const mockIsTenantActive = vi.fn();
const mockWithTenantContext = vi.fn();
const mockTxSelect = vi.fn();
const mockTxDelete = vi.fn();
const mockTxUpdate = vi.fn();
const fakeTx = {
  select: (...a: unknown[]) => mockTxSelect(...a),
  update: (...a: unknown[]) => mockTxUpdate(...a),
  delete: (...a: unknown[]) => mockTxDelete(...a),
};

vi.mock("@platform/db", () => ({
  db: {
    select: () => ({ from: () => ({ where: () => mockTenantRows() }) }),
  },
  withTenantContext: (...args: unknown[]) => mockWithTenantContext(...args),
  isTenantActive: (...args: unknown[]) => mockIsTenantActive(...args),
  tenants: { id: "id", trialEndsAt: "trialEndsAt", status: "status" },
  files: {
    id: "id",
    tenantId: "tenantId",
    scanStatus: "scanStatus",
    createdAt: "createdAt",
    updatedAt: "updatedAt",
  },
}));

vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("./queues.js", () => ({
  connection: {},
}));

// ── Helpers ────────────────────────────────────────────────────────────────────

function mockSelect(rows: unknown[]) {
  const chain = { from: vi.fn(), where: vi.fn(), limit: vi.fn() };
  chain.from.mockReturnValue(chain);
  chain.where.mockReturnValue(chain);
  chain.limit.mockResolvedValue(rows);
  mockTxSelect.mockReturnValue(chain);
}

function mockDelete() {
  const chain = { where: vi.fn().mockResolvedValue(undefined) };
  mockTxDelete.mockReturnValue(chain);
  return chain;
}

// The claim: update(files).set(...).where(...).returning(...). `claimed` is what the row-level
// predicate matched: one row when the file was still pending and stale, none when it changed.
function mockClaim(claimed: boolean) {
  const chain = { set: vi.fn(), where: vi.fn(), returning: vi.fn() };
  chain.set.mockReturnValue(chain);
  chain.where.mockReturnValue(chain);
  chain.returning.mockResolvedValue(claimed ? [{ id: "claimed" }] : []);
  mockTxUpdate.mockReturnValue(chain);
  return chain;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockClaim(true);
  mockUnlink.mockResolvedValue(undefined);
  mockTenantRows.mockResolvedValue([{ id: "tenant-1", trialEndsAt: null }]);
  mockIsTenantActive.mockResolvedValue(true);
  mockWithTenantContext.mockImplementation(
    (_tenantId: string, fn: (tx: typeof fakeTx) => Promise<unknown>) =>
      fn(fakeTx),
  );
  // Note: capturedProcessor is NOT reset here — Worker() fires once at import
  // time. Clearing it would destroy the only reference we have.
});

await import("./file-cleanup.js");

// ── Tests ──────────────────────────────────────────────────────────────────────

describe("file-cleanup worker", () => {
  it("does nothing when no stale files found", async () => {
    mockSelect([]);

    expect(capturedProcessor).toBeDefined();
    await capturedProcessor!();

    expect(mockUnlink).not.toHaveBeenCalled();
    expect(mockTxDelete).not.toHaveBeenCalled();
  });

  it("runs each tenant's work inside withTenantContext (issue #1078)", async () => {
    mockTenantRows.mockResolvedValue([
      { id: "tenant-1", trialEndsAt: null },
      { id: "tenant-2", trialEndsAt: null },
    ]);
    mockSelect([]);

    await capturedProcessor!();

    expect(mockWithTenantContext.mock.calls.map((c) => c[0])).toEqual([
      "tenant-1",
      "tenant-2",
    ]);
  });

  it("purges stale files: deletes on-disk file and the row", async () => {
    mockSelect([
      {
        id: "file-1",
        storageKey: "tenants/t/files/file-1.pdf",
        scanStatus: "pending",
      },
    ]);
    mockDelete();

    await capturedProcessor!();

    expect(mockUnlink).toHaveBeenCalledTimes(1);
    expect(mockTxDelete).toHaveBeenCalledTimes(1);
  });

  it("claims a pending file before it touches the bytes (#1361)", async () => {
    mockSelect([
      { id: "file-1", storageKey: "k/f.pdf", scanStatus: "pending" },
    ]);
    mockDelete();
    const order: string[] = [];
    mockTxUpdate.mockImplementation(() => {
      order.push("claim");
      return mockClaim(true);
    });
    mockUnlink.mockImplementation(async () => {
      order.push("unlink");
    });
    mockTxDelete.mockImplementation(() => {
      order.push("delete");
      return { where: vi.fn().mockResolvedValue(undefined) };
    });

    await capturedProcessor!();

    expect(order).toEqual(["claim", "unlink", "delete"]);
  });

  it("leaves a file alone when the claim matches nothing: the scan finished or a rescan re-queued it", async () => {
    mockSelect([
      { id: "file-1", storageKey: "k/f.pdf", scanStatus: "pending" },
    ]);
    mockClaim(false);
    mockDelete();

    await capturedProcessor!();

    expect(mockUnlink).not.toHaveBeenCalled();
    expect(mockTxDelete).not.toHaveBeenCalled();
  });

  it("does not claim a row that is already deleted, and removes its bytes and row", async () => {
    mockSelect([
      { id: "file-2", storageKey: "k/f2.pdf", scanStatus: "deleted" },
    ]);
    mockDelete();

    await capturedProcessor!();

    expect(mockTxUpdate).not.toHaveBeenCalled();
    expect(mockUnlink).toHaveBeenCalledTimes(1);
    expect(mockTxDelete).toHaveBeenCalledTimes(1);
  });

  it("keeps the row when the bytes cannot be deleted, so the next run retries, and carries on", async () => {
    mockSelect([
      { id: "file-1", storageKey: "k/file-1.pdf", scanStatus: "pending" },
      { id: "file-2", storageKey: "k/file-2.pdf", scanStatus: "deleted" },
    ]);
    mockUnlink
      .mockRejectedValueOnce(new Error("disk error"))
      .mockResolvedValue(undefined);
    mockDelete();

    await capturedProcessor!();

    // file-1 stays as a `deleted` row (claimed, bytes not gone); only file-2 is removed.
    expect(mockTxDelete).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: "file-1" }),
      expect.stringContaining("row kept"),
    );
  });

  it("counts a file that is already gone from disk as deleted and removes its row", async () => {
    mockSelect([
      { id: "file-1", storageKey: "k/f.pdf", scanStatus: "deleted" },
    ]);
    mockUnlink.mockRejectedValueOnce(
      Object.assign(new Error("gone"), { code: "ENOENT" }),
    );
    mockDelete();

    await capturedProcessor!();

    expect(mockTxDelete).toHaveBeenCalledTimes(1);
  });

  it("leaves a tenant that is not active alone, and still sweeps the next one (#1361)", async () => {
    mockTenantRows.mockResolvedValue([
      { id: "tenant-off", trialEndsAt: null },
      { id: "tenant-on", trialEndsAt: null },
    ]);
    mockIsTenantActive.mockImplementation(
      async (id: string) => id !== "tenant-off",
    );
    mockSelect([
      { id: "file-1", storageKey: "k/file-1.pdf", scanStatus: "pending" },
    ]);
    mockDelete();

    await capturedProcessor!();

    // Only the active tenant's work ran: its query, its claim, its delete.
    expect(mockWithTenantContext.mock.calls.map((c) => c[0])).toEqual([
      "tenant-on",
      "tenant-on",
      "tenant-on",
    ]);
    expect(mockUnlink).toHaveBeenCalledTimes(1);
    expect(mockTxDelete).toHaveBeenCalledTimes(1);
  });

  it("isolates a failing tenant: logs it and still sweeps the next tenant", async () => {
    mockTenantRows.mockResolvedValue([
      { id: "tenant-bad", trialEndsAt: null },
      { id: "tenant-ok", trialEndsAt: null },
    ]);
    mockWithTenantContext.mockImplementation(
      (tenantId: string, fn: (tx: typeof fakeTx) => Promise<unknown>) =>
        tenantId === "tenant-bad"
          ? Promise.reject(new Error("db error"))
          : fn(fakeTx),
    );
    mockSelect([
      { id: "file-1", storageKey: "k/file-1.pdf", scanStatus: "pending" },
    ]);
    mockDelete();

    await expect(capturedProcessor!()).resolves.toBeUndefined();

    expect(mockTxDelete).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant-bad",
        code: "TENANT_SWEEP_FAILED",
      }),
      expect.any(String),
    );
  });
});
