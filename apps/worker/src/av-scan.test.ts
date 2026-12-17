/**
 * av-scan.test.ts
 *
 * Unit tests for the AV scan worker processor.
 * ClamAV, disk I/O, and DB are fully mocked.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { EventEmitter } from "node:events";
import { avScanTotal } from "@platform/telemetry";

// ── Mocks ──────────────────────────────────────────────────────────────────────

// Capture the processor function passed to Worker
let capturedProcessor:
  | ((job: {
      data: unknown;
      id: string;
      attemptsMade: number;
      opts: { attempts?: number };
    }) => Promise<void>)
  | undefined;

// The listeners the worker registers (completed, failed, ...), by event, captured at construction.
const capturedListeners: Record<string, (...args: never[]) => unknown> = {};

vi.mock("bullmq", () => ({
  Worker: vi.fn().mockImplementation(function (
    _queue: string,
    processor: (job: unknown) => Promise<void>,
  ) {
    capturedProcessor = processor as typeof capturedProcessor;
    return {
      on: (event: string, listener: (...args: never[]) => unknown) => {
        capturedListeners[event] = listener;
      },
      close: vi.fn().mockResolvedValue(undefined),
    };
  }),
  Queue: vi.fn().mockImplementation(() => ({
    add: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
  })),
}));

const mockDbUpdate = vi.fn().mockReturnValue({
  set: vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue(undefined) }),
});
const mockDbInsert = vi
  .fn()
  .mockReturnValue({ values: vi.fn().mockResolvedValue(undefined) });
const mockDbSelect = vi.fn();

const mockTx = {
  select: (...args: unknown[]) => mockDbSelect(...args),
  update: (...args: unknown[]) => mockDbUpdate(...args),
  insert: (...args: unknown[]) => mockDbInsert(...args),
};

vi.mock("@platform/db", () => ({
  db: mockTx,
  // withTenantContext just runs the callback against the same mocked tx —
  // the RLS/set_config side effects it performs against a real DB aren't
  // relevant to these unit tests, only that callers actually go through it.
  withTenantContext: (_tenantId: string, fn: (tx: typeof mockTx) => unknown) =>
    fn(mockTx),
  files: { id: "id", tenantId: "tenantId", scanStatus: "scanStatus" },
  outboxEvents: {},
  tenants: {},
  isTenantActive: vi.fn().mockResolvedValue(true),
}));

vi.mock("@platform/files", () => ({
  resolveStoragePath: (storageKey: string) => `/data/files/${storageKey}`,
}));

vi.mock("@platform/notifications", () => ({
  sendNotification: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("./attachment-scan-failure.js", () => ({
  handleAttachmentScanFailure: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@platform/config", () => ({
  env: {
    CLAMAV_HOST: "localhost",
    CLAMAV_PORT: 3310,
  },
}));

vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("./queues.js", () => ({
  connection: {},
}));

// Fake readable file stream — a plain EventEmitter with no-op destroy()/
// pause()/resume(), driven manually per-test via emit("data"/"end"/"error").
class FakeFileStream extends EventEmitter {
  destroy = vi.fn();
  pause = vi.fn();
  resume = vi.fn();
}
let lastFileStream: FakeFileStream | undefined;

vi.mock("node:fs/promises", () => ({
  default: {
    open: vi.fn().mockImplementation(() => ({
      createReadStream: vi.fn().mockImplementation(() => {
        lastFileStream = new FakeFileStream();
        return lastFileStream;
      }),
      close: vi.fn().mockResolvedValue(undefined),
    })),
  },
}));

// Mock node:net for ClamAV TCP simulation
const mockSocket = {
  connect: vi.fn(),
  write: vi.fn(),
  on: vi.fn(),
  setTimeout: vi.fn(),
  destroy: vi.fn(),
};

vi.mock("node:net", () => ({
  default: {
    // Must use 'function' — vitest 4.x requires constructable implementations.
    Socket: vi.fn().mockImplementation(function () {
      return mockSocket;
    }),
  },
}));

// ── Helpers ────────────────────────────────────────────────────────────────────

type SelectChain = {
  select: ReturnType<typeof vi.fn>;
  from: ReturnType<typeof vi.fn>;
  where: ReturnType<typeof vi.fn>;
  limit: ReturnType<typeof vi.fn>;
};

function mockSelectReturning(rows: unknown[]) {
  const chain: Partial<SelectChain> = {};
  chain.select = vi.fn().mockReturnValue(chain);
  chain.from = vi.fn().mockReturnValue(chain);
  chain.where = vi.fn().mockReturnValue(chain);
  chain.limit = vi.fn().mockResolvedValue(rows);
  mockDbSelect.mockReturnValue(chain);
  return chain;
}

function makeJob(
  overrides: Partial<{ scanStatus: string; attemptsMade: number }> = {},
) {
  return {
    id: "job-1",
    data: {
      fileId: "file-uuid-1",
      tenantId: "tenant-1",
      storageKey: "tenants/t/files/file-uuid-1.pdf",
    },
    attemptsMade: overrides.attemptsMade ?? 1,
    opts: { attempts: 5 },
  };
}

/** The file-row update the worker issues: `update().set().where().returning()` yields these rows. */
function mockUpdateRows(rows: unknown[]) {
  const where = vi.fn().mockReturnValue({
    returning: vi.fn().mockResolvedValue(rows),
  });
  mockDbUpdate.mockReturnValue({ set: vi.fn().mockReturnValue({ where }) });
  return where;
}

/** Wires the socket + fake file stream so scanWithClamav resolves "clean" (or the given reply). */
function simulateCleanScan(reply = "stream: OK\0"): void {
  let endCallback: (() => void) | undefined;
  let dataCallback: ((chunk: Buffer) => void) | undefined;
  mockSocket.on.mockImplementation((event: string, cb: () => void) => {
    if (event === "end") endCallback = cb;
    if (event === "data") dataCallback = cb as (chunk: Buffer) => void;
    return mockSocket;
  });
  mockSocket.connect.mockImplementation(
    (_port: number, _host: string, cb: () => void) => {
      queueMicrotask(() => {
        cb(); // fires the connect callback (writes the INSTREAM header)
        // Drive the fake file stream through its data/end lifecycle.
        lastFileStream?.emit("data", Buffer.from("file bytes"));
        lastFileStream?.emit("end");
        if (dataCallback) dataCallback(Buffer.from(reply));
        if (endCallback) endCallback();
      });
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  lastFileStream = undefined;
  // Note: capturedProcessor is NOT reset here — Worker() fires once at import
  // time. Clearing it would destroy the only reference we have.
});

// ── Import worker (captures processor) ────────────────────────────────────────

await import("./av-scan.js");
const { sendNotification } = await import("@platform/notifications");
const { handleAttachmentScanFailure } =
  await import("./attachment-scan-failure.js");

describe("av-scan worker", () => {
  it("skips file that is no longer pending (idempotent)", async () => {
    mockSelectReturning([{ id: "file-uuid-1", scanStatus: "clean" }]);

    expect(capturedProcessor).toBeDefined();
    await capturedProcessor!(makeJob({ scanStatus: "clean" }));

    expect(mockDbUpdate).not.toHaveBeenCalled();
  });

  it("skips when file row is not found", async () => {
    mockSelectReturning([]);

    await capturedProcessor!(makeJob());

    expect(mockDbUpdate).not.toHaveBeenCalled();
  });

  it("streams the file from disk, simulates a ClamAV clean response, and marks the file clean", async () => {
    mockSelectReturning([{ id: "file-uuid-1", scanStatus: "pending" }]);
    simulateCleanScan();

    mockUpdateRows([{ id: "file-uuid-1" }]);

    await capturedProcessor!(makeJob());

    expect(mockDbUpdate).toHaveBeenCalled();
  });
});

describe("av-scan outcome metric (#1356)", () => {
  const add = vi.spyOn(avScanTotal, "add");

  it("counts a clean scan", async () => {
    add.mockClear();
    mockSelectReturning([{ id: "file-uuid-1", scanStatus: "pending" }]);
    simulateCleanScan();
    mockUpdateRows([{ id: "file-uuid-1" }]);
    await capturedProcessor!(makeJob());
    expect(add).toHaveBeenCalledWith(1, { outcome: "clean" });
  });

  it("counts a scan as failed once, when the last try is spent, and not on an earlier try", async () => {
    add.mockClear();
    const failed = capturedListeners["failed"] as unknown as (
      job: unknown,
      err: Error,
    ) => void;
    expect(failed).toBeDefined();
    failed(makeJob({ attemptsMade: 3 }), new Error("ClamAV refused"));
    expect(add).not.toHaveBeenCalledWith(1, { outcome: "failed" });
    failed(makeJob({ attemptsMade: 5 }), new Error("ClamAV refused"));
    expect(add).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledWith(1, { outcome: "failed" });
  });
});

describe("av-scan records a result only while the file is still pending (#1361)", () => {
  const flush = (): Promise<void> =>
    new Promise((resolve) => setImmediate(resolve));
  const failed = (): ((job: unknown, err: Error) => void) =>
    capturedListeners["failed"] as unknown as (
      job: unknown,
      err: Error,
    ) => void;

  // The condition itself is tested against a real database (av-scan-pending-guard.isolation.test.ts):
  // a mock cannot see the SQL. This only checks the verdict is written once, as a single update.
  it("writes a verdict as one update", async () => {
    mockSelectReturning([{ id: "file-uuid-1", scanStatus: "pending" }]);
    simulateCleanScan();
    const where = mockUpdateRows([{ id: "file-uuid-1" }]);
    await capturedProcessor!(makeJob());
    // and(id, tenant, status): three conditions, the last on the scan status.
    expect(where).toHaveBeenCalledTimes(1);
    expect(mockDbUpdate).toHaveBeenCalledTimes(1);
  });

  it("records nothing and counts nothing when the file stopped being pending during a clean scan", async () => {
    const add = vi.spyOn(avScanTotal, "add");
    add.mockClear();
    mockSelectReturning([{ id: "file-uuid-1", scanStatus: "pending" }]);
    simulateCleanScan();
    mockUpdateRows([]);
    await capturedProcessor!(makeJob());
    expect(add).not.toHaveBeenCalled();
  });

  it("does not notify or write an attachment note when an infected file was deleted during the scan", async () => {
    mockSelectReturning([
      { id: "file-uuid-1", scanStatus: "pending", uploadedBy: "u1" },
    ]);
    simulateCleanScan("stream: Eicar-Test FOUND\0");
    mockUpdateRows([]);
    await capturedProcessor!(makeJob());
    expect(sendNotification).not.toHaveBeenCalled();
    expect(handleAttachmentScanFailure).not.toHaveBeenCalled();
  });

  it("still notifies when the quarantine is recorded", async () => {
    mockSelectReturning([
      { id: "file-uuid-1", scanStatus: "pending", uploadedBy: "u1" },
    ]);
    simulateCleanScan("stream: Eicar-Test FOUND\0");
    mockUpdateRows([{ id: "file-uuid-1" }]);
    await capturedProcessor!(makeJob());
    expect(sendNotification).toHaveBeenCalledTimes(1);
    expect(handleAttachmentScanFailure).toHaveBeenCalledWith(
      "tenant-1",
      "file-uuid-1",
      "quarantined",
    );
  });

  it("does not raise an error event or a note when the final failure finds the file no longer pending", async () => {
    mockUpdateRows([]);
    failed()(makeJob({ attemptsMade: 5 }), new Error("ClamAV refused"));
    await flush();
    expect(mockDbInsert).not.toHaveBeenCalled();
    expect(handleAttachmentScanFailure).not.toHaveBeenCalled();
  });

  it("writes scan_failed, the error event and the note when the file is still pending", async () => {
    mockUpdateRows([{ id: "file-uuid-1" }]);
    failed()(makeJob({ attemptsMade: 5 }), new Error("ClamAV refused"));
    await flush();
    expect(mockDbInsert).toHaveBeenCalledTimes(1);
    expect(handleAttachmentScanFailure).toHaveBeenCalledWith(
      "tenant-1",
      "file-uuid-1",
      "scan_failed",
    );
  });
});
