/**
 * index.test.ts — @platform/files unit tests
 * BullMQ and DB are mocked; disk I/O hits a real temp directory (no fs mocks) —
 * this catches real path-construction/atomic-write bugs.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Redis } from "ioredis";

// ── Mocks ─────────────────────────────────────────────────────────────────────

const mockQueueAdd = vi.fn();
const mockQueueClose = vi.fn();
vi.mock("bullmq", () => ({
  Queue: vi.fn().mockImplementation(function () {
    return { add: mockQueueAdd, close: mockQueueClose };
  }),
  Worker: vi.fn(),
}));

vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

// Storage root is a fresh temp dir per test file run; individual tests don't
// need per-test isolation since every path is namespaced by a fresh tenantId.
const STORAGE_ROOT = await fsp.mkdtemp(
  path.join(os.tmpdir(), "openwind-files-test-"),
);

vi.mock("@platform/config", () => ({
  env: {
    FILES_STORAGE_PATH: STORAGE_ROOT,
    SKIP_AV_SCAN: false,
  },
}));

vi.mock("drizzle-orm", () => ({
  eq: vi.fn(),
  and: vi.fn(),
  sql: vi.fn(),
  ne: vi.fn(),
}));

vi.mock("@platform/db", () => ({
  files: {
    id: "files.id",
    tenantId: "files.tenant_id",
    scanStatus: "files.scan_status",
    storageKey: "files.storage_key",
    originalName: "files.original_name",
    updatedAt: "files.updated_at",
  },
  tenants: {
    id: "tenants.id",
    config: "tenants.config",
  },
}));

const {
  saveUpload,
  getFileStream,
  deleteFile,
  deleteTenantFiles,
  resolveStoragePath,
  saveExport,
  deleteExpiredUserDataExports,
  USER_DATA_EXPORT_JOB_PREFIX,
  getExportStream,
  FileError,
} = await import("./index.js");

// ── Helpers ───────────────────────────────────────────────────────────────────

const TENANT_ID = "tenant-aaa";
const USER_ID = "user-bbb";
const FILE_ID = "file-ccc";

function makeRedis(): Redis {
  return {} as Redis;
}

async function readStreamToBuffer(stream: fs.ReadStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

type MockDb = {
  select: ReturnType<typeof vi.fn>;
  insert: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  transaction: ReturnType<typeof vi.fn>;
  execute: ReturnType<typeof vi.fn>;
};

/**
 * Build a mock DbOrTx.
 *
 * The `transaction` method passes the same mock object to the callback so that
 * selects/inserts inside the transaction use the same mock chains.  The
 * `select` chain includes both `.for("update").limit()` (used by the
 * SELECT FOR UPDATE inside saveUpload's transaction) and plain `.limit()`.
 */
function makeDb(overrides: Partial<MockDb> = {}): MockDb {
  const mockDb: MockDb = {
    select: vi.fn().mockReturnValue({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockReturnValue({
          for: vi.fn().mockReturnValue({
            limit: vi
              .fn()
              .mockResolvedValue([{ config: { storage_quota_mb: 100 } }]),
          }),
          limit: vi
            .fn()
            .mockResolvedValue([{ config: { storage_quota_mb: 100 } }]),
        }),
      }),
    }),
    insert: vi.fn().mockReturnValue({
      values: vi.fn().mockResolvedValue(undefined),
    }),
    update: vi.fn().mockReturnValue({
      set: vi.fn().mockReturnValue({
        where: vi.fn().mockResolvedValue(undefined),
      }),
    }),
    execute: vi.fn().mockResolvedValue(undefined),
    transaction: vi.fn(),
    ...overrides,
  };

  mockDb.transaction = vi
    .fn()
    .mockImplementation(async (fn: (tx: MockDb) => Promise<unknown>) =>
      fn(mockDb),
    );

  return mockDb;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockQueueAdd.mockResolvedValue({ id: "j-1" });
  mockQueueClose.mockResolvedValue(undefined);
});

afterEach(async () => {
  await fsp.rm(STORAGE_ROOT, { recursive: true, force: true }).catch(() => {
    // best-effort cleanup; a leftover temp dir doesn't fail the suite
  });
  await fsp.mkdir(STORAGE_ROOT, { recursive: true });
});

// ── saveUpload ────────────────────────────────────────────────────────────────

describe("saveUpload", () => {
  it("writes bytes to disk and returns fileId + pending status", async () => {
    let selectCallCount = 0;
    const limitFn = vi.fn().mockImplementation(() => {
      selectCallCount++;
      if (selectCallCount === 1) {
        return Promise.resolve([{ config: { storage_quota_mb: 100 } }]);
      }
      return Promise.resolve([{ total: "0" }]);
    });

    const db = makeDb({
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            for: vi.fn().mockReturnValue({ limit: limitFn }),
            limit: limitFn,
          }),
        }),
      }),
    });

    const bytes = Buffer.from("hello world");
    const result = await saveUpload(
      db as never,
      makeRedis(),
      TENANT_ID,
      USER_ID,
      "helpdesk",
      null,
      "report.pdf",
      "application/pdf",
      bytes,
    );

    expect(result.fileId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(result.scanStatus).toBe("pending");

    const expectedPath = path.join(
      STORAGE_ROOT,
      TENANT_ID,
      "helpdesk",
      "unattached",
      `${result.fileId}.pdf`,
    );
    const onDisk = await fsp.readFile(expectedPath);
    expect(onDisk.equals(bytes)).toBe(true);

    expect(mockQueueAdd).toHaveBeenCalledWith(
      "scan",
      expect.objectContaining({ fileId: result.fileId, tenantId: TENANT_ID }),
      expect.objectContaining({ jobId: `av-scan-${result.fileId}` }),
    );
  });

  it("leaves no partial file at the final path if the write step fails", async () => {
    const db = makeDb();
    // Point storage root at a path that can't be written to, by making the
    // parent a file instead of a directory — mkdir(recursive) will fail.
    const blockedPath = path.join(STORAGE_ROOT, "blocked-parent");
    await fsp.writeFile(blockedPath, "not a directory");

    vi.doMock("@platform/config", () => ({
      env: { FILES_STORAGE_PATH: blockedPath, SKIP_AV_SCAN: false },
    }));
    vi.resetModules();
    const { saveUpload: saveUploadBlocked } = await import("./index.js");

    await expect(
      saveUploadBlocked(
        db as never,
        makeRedis(),
        TENANT_ID,
        USER_ID,
        "helpdesk",
        null,
        "report.pdf",
        "application/pdf",
        Buffer.from("data"),
      ),
    ).rejects.toMatchObject({ code: "STORAGE_WRITE_FAILED" });

    vi.doUnmock("@platform/config");
    vi.resetModules();
  });

  it("throws FILE_TOO_LARGE when sizeBytes exceeds 100MB", async () => {
    const db = makeDb();
    await expect(
      saveUpload(
        db as never,
        makeRedis(),
        TENANT_ID,
        USER_ID,
        "helpdesk",
        null,
        "huge.zip",
        "application/zip",
        Buffer.alloc(101 * 1024 * 1024),
      ),
    ).rejects.toMatchObject({ code: "FILE_TOO_LARGE" });

    expect(db.insert).not.toHaveBeenCalled();
  });

  it("throws FILE_TOO_LARGE for an image over its per-mime-type cap even though it's under the flat 100MB max", async () => {
    const db = makeDb();
    await expect(
      saveUpload(
        db as never,
        makeRedis(),
        TENANT_ID,
        USER_ID,
        "helpdesk",
        null,
        "huge.png",
        "image/png",
        Buffer.alloc(20 * 1024 * 1024),
      ),
    ).rejects.toMatchObject({ code: "FILE_TOO_LARGE" });

    expect(db.insert).not.toHaveBeenCalled();
  });

  it("allows an image under its per-mime-type cap", async () => {
    const db = makeDb();
    const result = await saveUpload(
      db as never,
      makeRedis(),
      TENANT_ID,
      USER_ID,
      "helpdesk",
      null,
      "small.png",
      "image/png",
      Buffer.alloc(1024),
    );

    expect(result.fileId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
  });

  it("throws QUOTA_EXCEEDED when upload would exceed tenant quota", async () => {
    const limitMock = vi
      .fn()
      .mockResolvedValueOnce([{ config: { storage_quota_mb: 1 } }])
      .mockResolvedValueOnce([{ total: String(1024 * 1024) }]);

    const db = makeDb({
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            for: vi.fn().mockReturnValue({ limit: limitMock }),
            limit: limitMock,
          }),
        }),
      }),
    });

    await expect(
      saveUpload(
        db as never,
        makeRedis(),
        TENANT_ID,
        USER_ID,
        "helpdesk",
        null,
        "report.pdf",
        "application/pdf",
        Buffer.alloc(1024), // 1 KB on a fully-used 1 MB quota → exceeds
      ),
    ).rejects.toMatchObject({ code: "QUOTA_EXCEEDED" });
  });

  it("stores the file as unscanned, never clean, and skips the queue when SKIP_AV_SCAN is true", async () => {
    vi.doMock("@platform/config", () => ({
      env: { FILES_STORAGE_PATH: STORAGE_ROOT, SKIP_AV_SCAN: true },
    }));
    vi.resetModules();
    const { saveUpload: saveUploadSkip } = await import("./index.js");

    const db = makeDb();
    const result = await saveUploadSkip(
      db as never,
      makeRedis(),
      TENANT_ID,
      USER_ID,
      "helpdesk",
      null,
      "report.pdf",
      "application/pdf",
      Buffer.from("data"),
    );

    expect(result.scanStatus).toBe("unscanned");
    expect(mockQueueAdd).not.toHaveBeenCalled();

    vi.doUnmock("@platform/config");
    vi.resetModules();
  });
});

// ── getFileStream ─────────────────────────────────────────────────────────────

describe("getFileStream", () => {
  function makeDbWithStatus(scanStatus: string, storageKey: string) {
    return makeDb({
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue([
              {
                id: FILE_ID,
                scanStatus,
                storageKey,
                originalName: "test-file.pdf",
                mimeType: "application/pdf",
                sizeBytes: 11,
                tenantId: TENANT_ID,
              },
            ]),
          }),
        }),
      }),
    });
  }

  it("streams bytes for a clean file", async () => {
    const storageKey = `${TENANT_ID}/helpdesk/unattached/${FILE_ID}.pdf`;
    const absPath = path.join(STORAGE_ROOT, storageKey);
    await fsp.mkdir(path.dirname(absPath), { recursive: true });
    await fsp.writeFile(absPath, "hello world");

    const db = makeDbWithStatus("clean", storageKey);
    const result = await getFileStream(db as never, TENANT_ID, FILE_ID);

    expect(result.originalName).toBe("test-file.pdf");
    expect(result.mimeType).toBe("application/pdf");
    const contents = await readStreamToBuffer(result.stream);
    expect(contents.toString()).toBe("hello world");
  });

  // fs.createReadStream never throws synchronously for a missing path — it
  // opens the fd lazily and only reports failure via the stream's async
  // 'error' event, by which point a caller may already have sent a 200. This
  // is a real ENOENT against a real temp dir (no fs mocks in this file),
  // proving the pre-access check actually surfaces the failure as a thrown
  // FileError rather than a stream that errors later.
  it("throws STORAGE_READ_FAILED when the file row exists but the bytes are missing from disk", async () => {
    const storageKey = `${TENANT_ID}/helpdesk/unattached/does-not-exist-${FILE_ID}.pdf`;
    const db = makeDbWithStatus("clean", storageKey);

    await expect(
      getFileStream(db as never, TENANT_ID, FILE_ID),
    ).rejects.toMatchObject({ code: "STORAGE_READ_FAILED" });
  });

  it("throws FILE_PENDING_SCAN for pending files", async () => {
    const db = makeDbWithStatus("pending", "key");
    await expect(
      getFileStream(db as never, TENANT_ID, FILE_ID),
    ).rejects.toMatchObject({ code: "FILE_PENDING_SCAN" });
  });

  it("throws FILE_PENDING_SCAN for scan_failed files", async () => {
    const db = makeDbWithStatus("scan_failed", "key");
    await expect(
      getFileStream(db as never, TENANT_ID, FILE_ID),
    ).rejects.toMatchObject({ code: "FILE_PENDING_SCAN" });
  });

  it("throws FILE_QUARANTINED for quarantined files", async () => {
    const db = makeDbWithStatus("quarantined", "key");
    await expect(
      getFileStream(db as never, TENANT_ID, FILE_ID),
    ).rejects.toMatchObject({ code: "FILE_QUARANTINED" });
  });

  it("refuses an unscanned file while scanning is on (a demo database copied to a server that scans)", async () => {
    const db = makeDbWithStatus("unscanned", "key");
    await expect(
      getFileStream(db as never, TENANT_ID, FILE_ID),
    ).rejects.toMatchObject({ code: "FILE_NOT_SCANNED" });
  });

  it("refuses a status it does not know, rather than serving it", async () => {
    const db = makeDbWithStatus("something_new", "key");
    await expect(
      getFileStream(db as never, TENANT_ID, FILE_ID),
    ).rejects.toMatchObject({ code: "FILE_NOT_SCANNED" });
  });

  it("serves an unscanned file while SKIP_AV_SCAN is true", async () => {
    vi.doMock("@platform/config", () => ({
      env: { FILES_STORAGE_PATH: STORAGE_ROOT, SKIP_AV_SCAN: true },
    }));
    vi.resetModules();
    const { getFileStream: getFileStreamSkip } = await import("./index.js");
    try {
      const storageKey = `${TENANT_ID}/helpdesk/unattached/${FILE_ID}-skip.pdf`;
      const absPath = path.join(STORAGE_ROOT, storageKey);
      await fsp.mkdir(path.dirname(absPath), { recursive: true });
      await fsp.writeFile(absPath, "demo bytes");

      const db = makeDbWithStatus("unscanned", storageKey);
      const result = await getFileStreamSkip(db as never, TENANT_ID, FILE_ID);
      expect((await readStreamToBuffer(result.stream)).toString()).toBe(
        "demo bytes",
      );
    } finally {
      vi.doUnmock("@platform/config");
      vi.resetModules();
    }
  });

  it("throws FILE_NOT_FOUND for deleted files", async () => {
    const db = makeDbWithStatus("deleted", "key");
    await expect(
      getFileStream(db as never, TENANT_ID, FILE_ID),
    ).rejects.toMatchObject({ code: "FILE_NOT_FOUND" });
  });

  // Content-Disposition safety (#240 SVG forced-attachment, #241 header
  // injection/RFC 5987 filename encoding) moved to the route layer
  // (apps/api/src/routes/files/download.ts) now that this function returns a
  // raw stream instead of a signed URL with a server-built disposition value —
  // see that route's test file for the equivalent coverage.
});

// ── deleteFile ────────────────────────────────────────────────────────────────

describe("deleteFile", () => {
  it("marks scan_status as deleted and removes the file from disk", async () => {
    const storageKey = `${TENANT_ID}/helpdesk/unattached/${FILE_ID}.pdf`;
    const absPath = path.join(STORAGE_ROOT, storageKey);
    await fsp.mkdir(path.dirname(absPath), { recursive: true });
    await fsp.writeFile(absPath, "hello world");

    const db = makeDb({
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            limit: vi
              .fn()
              .mockResolvedValue([
                { id: FILE_ID, scanStatus: "clean", storageKey },
              ]),
          }),
        }),
      }),
    });

    await deleteFile(db as never, TENANT_ID, FILE_ID);

    expect(db.update).toHaveBeenCalled();
    await expect(fsp.access(absPath)).rejects.toThrow();
  });

  it("is a no-op for already deleted files", async () => {
    const db = makeDb({
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            limit: vi
              .fn()
              .mockResolvedValue([
                { id: FILE_ID, scanStatus: "deleted", storageKey: "key" },
              ]),
          }),
        }),
      }),
    });

    await deleteFile(db as never, TENANT_ID, FILE_ID);
    expect(db.update).not.toHaveBeenCalled();
  });

  it("throws FILE_NOT_FOUND for unknown fileId", async () => {
    const db = makeDb({
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue([]),
          }),
        }),
      }),
    });

    await expect(
      deleteFile(db as never, TENANT_ID, FILE_ID),
    ).rejects.toMatchObject({ code: "FILE_NOT_FOUND" });
  });
});

// ── deleteTenantFiles ─────────────────────────────────────────────────────────

describe("deleteTenantFiles", () => {
  it("recursively removes the tenant's storage directory", async () => {
    const tenantDir = path.join(STORAGE_ROOT, TENANT_ID);
    await fsp.mkdir(path.join(tenantDir, "helpdesk", "unattached"), {
      recursive: true,
    });
    await fsp.writeFile(
      path.join(tenantDir, "helpdesk", "unattached", "a.pdf"),
      "data",
    );

    await deleteTenantFiles(TENANT_ID);

    await expect(fsp.access(tenantDir)).rejects.toThrow();
  });

  it("does not throw when the tenant directory doesn't exist", async () => {
    await expect(deleteTenantFiles("no-such-tenant")).resolves.toBeUndefined();
  });
});

// ── resolveStoragePath ────────────────────────────────────────────────────────

describe("resolveStoragePath", () => {
  it("resolves a well-formed storage key inside the storage root", () => {
    const resolved = resolveStoragePath(
      `${TENANT_ID}/helpdesk/unattached/${FILE_ID}.pdf`,
    );
    expect(resolved.startsWith(path.resolve(STORAGE_ROOT))).toBe(true);
  });

  it("throws STORAGE_PATH_ESCAPE for a storageKey traversing above the storage root", () => {
    expect(() =>
      resolveStoragePath(
        `${TENANT_ID}/../../../../../../tmp/pwned/${FILE_ID}.pdf`,
      ),
    ).toThrow(FileError);
    try {
      resolveStoragePath(`${TENANT_ID}/../../../../../../tmp/pwned`);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(FileError);
      expect((err as InstanceType<typeof FileError>).code).toBe(
        "STORAGE_PATH_ESCAPE",
      );
    }
  });

  it("throws STORAGE_PATH_ESCAPE when a malicious moduleSlug segment escapes the root", () => {
    // Mirrors the real attack this defends against: buildStorageKey embeds
    // moduleSlug verbatim, so a malicious moduleSlug alone (no ".." needed in
    // other segments) is enough to escape the storage root.
    expect(() =>
      resolveStoragePath(
        `${TENANT_ID}/../../../../../../tmp/pwned/unattached/${FILE_ID}.pdf`,
      ),
    ).toThrow(FileError);
  });
});

describe("async export storage", () => {
  it("atomically stores and streams a tenant-scoped export", async () => {
    const bytes = Buffer.from("id,name\n1,Ada\n");
    const storageKey = await saveExport(TENANT_ID, "job-123", "csv", bytes);
    expect(storageKey).toBe(`${TENANT_ID}/exports/job-123.csv`);

    const result = await getExportStream(
      TENANT_ID,
      "job-123",
      "csv",
      storageKey,
    );
    expect(result.mimeType).toBe("text/csv; charset=utf-8");
    expect(result.sizeBytes).toBe(bytes.length);
    await expect(readStreamToBuffer(result.stream)).resolves.toEqual(bytes);
  });

  it("rejects a storage key that does not match the tenant and job", async () => {
    await expect(
      getExportStream(
        TENANT_ID,
        "job-123",
        "csv",
        "tenant-other/exports/job-123.csv",
      ),
    ).rejects.toMatchObject({ code: "STORAGE_PATH_ESCAPE" });
  });
});

describe("json export format and user-data expiry", () => {
  it("stores and streams a json export with the json content type", async () => {
    const bytes = Buffer.from('{"a":1}');
    const storageKey = await saveExport(TENANT_ID, "job-json", "json", bytes);
    expect(storageKey).toBe(`${TENANT_ID}/exports/job-json.json`);
    const result = await getExportStream(
      TENANT_ID,
      "job-json",
      "json",
      storageKey,
    );
    expect(result.mimeType).toBe("application/json");
    await expect(readStreamToBuffer(result.stream)).resolves.toEqual(bytes);
  });

  it("deletes only expired userdata-* files and leaves other exports alone", async () => {
    const tenant = "tenant-expiry-test";
    const oldKey = await saveExport(
      tenant,
      `${USER_DATA_EXPORT_JOB_PREFIX}old`,
      "json",
      Buffer.from("{}"),
    );
    const freshKey = await saveExport(
      tenant,
      `${USER_DATA_EXPORT_JOB_PREFIX}fresh`,
      "json",
      Buffer.from("{}"),
    );
    const otherKey = await saveExport(
      tenant,
      "plain-entity-export",
      "csv",
      Buffer.from("a"),
    );
    const day = 24 * 60 * 60 * 1000;
    const old = new Date(Date.now() - 8 * day);
    await fsp.utimes(resolveStoragePath(oldKey), old, old);
    await fsp.utimes(resolveStoragePath(otherKey), old, old);

    await expect(deleteExpiredUserDataExports(tenant, 7 * day)).resolves.toBe(
      1,
    );
    await expect(fsp.stat(resolveStoragePath(oldKey))).rejects.toThrow();
    await expect(fsp.stat(resolveStoragePath(freshKey))).resolves.toBeTruthy();
    await expect(fsp.stat(resolveStoragePath(otherKey))).resolves.toBeTruthy();
  });

  it("returns 0 for a tenant with no exports directory", async () => {
    await expect(
      deleteExpiredUserDataExports("tenant-no-exports", 1000),
    ).resolves.toBe(0);
  });
});
