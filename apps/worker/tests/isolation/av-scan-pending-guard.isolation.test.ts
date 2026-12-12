/**
 * #1361: the scan worker records a verdict only while the file is still `pending`. Real Postgres, the real
 * processor and the real failure handler; only ClamAV (a scripted socket), the disk and the queue are
 * replaced. The file's status is changed while the scan is in flight, as the owner deleting the file, or
 * the hourly cleanup claiming it, would: the verdict must not overwrite it.
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  afterEach,
  vi,
} from "vitest";
import { EventEmitter } from "node:events";
import { eq, inArray } from "drizzle-orm";
import { db, files, outboxEvents, tenants } from "@platform/db";

const h = vi.hoisted(() => ({
  processor: undefined as ((job: unknown) => Promise<void>) | undefined,
  listeners: {} as Record<string, (...args: never[]) => unknown>,
  duringScan: undefined as (() => Promise<void>) | undefined,
  reply: "stream: OK\0",
  stream: undefined as EventEmitter | undefined,
}));

vi.mock("bullmq", () => ({
  Worker: vi.fn().mockImplementation(function (
    _queue: string,
    processor: (job: unknown) => Promise<void>,
  ) {
    h.processor = processor;
    return {
      on: (event: string, listener: (...args: never[]) => unknown) => {
        h.listeners[event] = listener;
      },
      close: vi.fn().mockResolvedValue(undefined),
    };
  }),
  Queue: vi.fn().mockImplementation(function () {
    return {
      add: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));

vi.mock("../../src/queues.js", () => ({ connection: {} }));

vi.mock("@platform/notifications", () => ({
  sendNotification: vi.fn().mockResolvedValue(undefined),
}));

// The disk: opening the file is the moment the scan starts, and the test changes the row there.
vi.mock("node:fs/promises", () => ({
  default: {
    open: vi.fn().mockImplementation(async () => {
      await h.duringScan?.();
      return {
        createReadStream: () => {
          h.stream = new EventEmitter();
          return Object.assign(h.stream, {
            destroy: vi.fn(),
            pause: vi.fn(),
            resume: vi.fn(),
          });
        },
        close: vi.fn().mockResolvedValue(undefined),
      };
    }),
  },
}));

// ClamAV: answers with h.reply as soon as the connection is made.
vi.mock("node:net", () => {
  const socket = {
    handlers: {} as Record<string, (arg?: Buffer) => void>,
    connect: vi.fn(),
    write: vi.fn(),
    setTimeout: vi.fn(),
    destroy: vi.fn(),
    on: vi.fn(),
  };
  socket.on.mockImplementation((event: string, cb: (arg?: Buffer) => void) => {
    socket.handlers[event] = cb;
    return socket;
  });
  socket.connect.mockImplementation(
    (_port: number, _host: string, cb: () => void) => {
      queueMicrotask(() => {
        cb();
        h.stream?.emit("data", Buffer.from("file bytes"));
        h.stream?.emit("end");
        socket.handlers["data"]?.(Buffer.from(h.reply));
        socket.handlers["end"]?.();
      });
    },
  );
  return {
    default: {
      Socket: vi.fn().mockImplementation(function () {
        return socket;
      }),
    },
  };
});

const TENANT = "dddddddd-1361-4000-d000-0000000000d1";
const STORAGE_KEY = `tenants/${TENANT}/files/guard.pdf`;

let fileId = "";

async function addFile(scanStatus: string): Promise<void> {
  const [row] = await db
    .insert(files)
    .values({
      tenantId: TENANT,
      moduleSlug: "helpdesk",
      originalName: "guard.pdf",
      storageKey: `${STORAGE_KEY}-${Date.now()}`,
      mimeType: "application/pdf",
      sizeBytes: 10,
      scanStatus,
      uploadedBy: "guard-user",
    })
    .returning({ id: files.id });
  if (!row) throw new Error("insert failed");
  fileId = row.id;
}

const setStatus = async (scanStatus: string): Promise<void> => {
  await db.update(files).set({ scanStatus }).where(eq(files.id, fileId));
};

const statusOf = async (): Promise<string | undefined> => {
  const [row] = await db
    .select({ s: files.scanStatus })
    .from(files)
    .where(eq(files.id, fileId));
  return row?.s;
};

const job = (attemptsMade = 1): unknown => ({
  id: "guard-job",
  data: { fileId, tenantId: TENANT, storageKey: `${STORAGE_KEY}-x` },
  attemptsMade,
  opts: { attempts: 5 },
});

const outboxCount = async (): Promise<number> =>
  (
    await db
      .select({ id: outboxEvents.id })
      .from(outboxEvents)
      .where(eq(outboxEvents.tenantId, TENANT))
  ).length;

async function until(check: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("condition not reached");
}

beforeAll(async () => {
  await db.delete(tenants).where(inArray(tenants.id, [TENANT]));
  await db.insert(tenants).values({
    id: TENANT,
    name: "scan guard",
    slug: `guard-${TENANT}`,
    status: "active",
  });
  await import("../../src/av-scan.js");
});

afterEach(async () => {
  h.duringScan = undefined;
  h.reply = "stream: OK\0";
  await db.delete(outboxEvents).where(eq(outboxEvents.tenantId, TENANT));
  await db.delete(files).where(eq(files.tenantId, TENANT));
});

afterAll(async () => {
  await db.delete(tenants).where(inArray(tenants.id, [TENANT]));
});

describe("av-scan records a verdict only while the file is pending (#1361)", () => {
  it("marks a pending file clean", async () => {
    await addFile("pending");
    await h.processor!(job());
    expect(await statusOf()).toBe("clean");
  });

  // `scan_failed` stands for "no longer pending" here, not `deleted`: the cleanup sweep test runs in a
  // parallel worker and purges every tenant's `deleted` rows, which would remove this row mid-test. The
  // condition under test (`scan_status = 'pending'`) is the same for any other status.
  it("does not overwrite a file that stopped being pending while it was scanned (clean verdict)", async () => {
    await addFile("pending");
    h.duringScan = () => setStatus("scan_failed");
    await h.processor!(job());
    expect(await statusOf()).toBe("scan_failed");
  });

  it("does not overwrite a file that stopped being pending while it was scanned (infected verdict)", async () => {
    await addFile("pending");
    h.reply = "stream: Eicar-Test FOUND\0";
    h.duringScan = () => setStatus("scan_failed");
    await h.processor!(job());
    expect(await statusOf()).toBe("scan_failed");
  });

  it("records nothing, and does not fail, when the file's row is gone by the time the verdict arrives", async () => {
    await addFile("pending");
    h.reply = "stream: Eicar-Test FOUND\0";
    h.duringScan = async () => {
      await db.delete(files).where(eq(files.id, fileId));
    };
    await expect(h.processor!(job())).resolves.toBeUndefined();
    expect(await statusOf()).toBeUndefined();
  });

  it("quarantines a pending infected file", async () => {
    await addFile("pending");
    h.reply = "stream: Eicar-Test FOUND\0";
    await h.processor!(job());
    expect(await statusOf()).toBe("quarantined");
  });

  it("a final failure marks a pending file scan_failed and raises the error event", async () => {
    await addFile("pending");
    (h.listeners["failed"] as unknown as (j: unknown, e: Error) => void)(
      job(5),
      new Error("ClamAV refused"),
    );
    await until(async () => (await statusOf()) === "scan_failed");
    expect(await outboxCount()).toBe(1);
  });

  it.each(["clean", "unscanned", "quarantined"])(
    "a final failure leaves a %s file alone and raises no error event",
    async (status) => {
      await addFile(status);
      (h.listeners["failed"] as unknown as (j: unknown, e: Error) => void)(
        job(5),
        new Error("ClamAV refused"),
      );
      // The handler is fire-and-forget: give it time to (wrongly) write, then look.
      await new Promise((r) => setTimeout(r, 400));
      expect(await statusOf()).toBe(status);
      expect(await outboxCount()).toBe(0);
    },
  );
});
