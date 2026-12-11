/**
 * #1353: queue a scan for a tenant's `unscanned` files. Real Postgres and Redis; the scan itself (ClamAV)
 * is not run, so the test checks what the command is responsible for: which files move, that each has a
 * job, that another tenant is untouched, and that a job that cannot be queued puts the file back instead
 * of leaving a `pending` file with no job (the hourly cleanup deletes those after 24 hours).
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
import { eq, inArray } from "drizzle-orm";
import Redis from "ioredis";
import { db, files } from "@platform/db";
import { env } from "@platform/config";
import { Queue } from "@platform/telemetry";
import { requeueUnscannedFiles } from "@platform/files";

const TENANT = "aaaaaaaa-1353-4000-a000-0000000000a1";
const OTHER = "bbbbbbbb-1353-4000-b000-0000000000b2";
const USER = "rescan-user";

let redis: Redis;
const ids: Record<string, string> = {};

async function add(
  tenantId: string,
  key: string,
  scanStatus: string,
): Promise<void> {
  const [row] = await db
    .insert(files)
    .values({
      tenantId,
      moduleSlug: "helpdesk",
      entityId: null,
      originalName: `${key}.pdf`,
      storageKey: `${tenantId}/helpdesk/${key}-${Date.now()}.pdf`,
      mimeType: "application/pdf",
      sizeBytes: 10,
      scanStatus,
      uploadedBy: USER,
    })
    .returning({ id: files.id });
  if (!row) throw new Error("insert failed");
  ids[key] = row.id;
}

const statusOf = async (key: string): Promise<string | undefined> => {
  const id = ids[key];
  if (id === undefined) return undefined;
  const [row] = await db
    .select({ s: files.scanStatus })
    .from(files)
    .where(eq(files.id, id));
  return row?.s;
};

beforeAll(async () => {
  redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
});

afterEach(async () => {
  vi.restoreAllMocks();
  const queue = new Queue("av-scan", { connection: redis });
  await queue.obliterate({ force: true }).catch(() => undefined);
  await queue.close();
  await db.delete(files).where(inArray(files.tenantId, [TENANT, OTHER]));
  for (const k of Object.keys(ids)) delete ids[k];
});

afterAll(async () => {
  await redis.quit();
});

async function seed(): Promise<void> {
  await add(TENANT, "u1", "unscanned");
  await add(TENANT, "u2", "unscanned");
  await add(TENANT, "clean", "clean");
  await add(TENANT, "quarantined", "quarantined");
  await add(TENANT, "pending", "pending");
  await add(OTHER, "otherUnscanned", "unscanned");
}

describe("requeueUnscannedFiles", () => {
  it("moves the tenant's unscanned files to pending with a job each, and leaves every other file alone", async () => {
    await seed();
    const result = await requeueUnscannedFiles(db, redis, TENANT);
    expect(result).toEqual({ queued: 2, failed: 0, remaining: 0 });

    expect(await statusOf("u1")).toBe("pending");
    expect(await statusOf("u2")).toBe("pending");
    expect(await statusOf("clean")).toBe("clean");
    expect(await statusOf("quarantined")).toBe("quarantined");
    expect(await statusOf("pending")).toBe("pending");
    // Another tenant's unscanned file is not this tenant's to scan.
    expect(await statusOf("otherUnscanned")).toBe("unscanned");

    const queue = new Queue("av-scan", { connection: redis });
    try {
      for (const key of ["u1", "u2"]) {
        const job = await queue.getJob(`av-scan-${ids[key]}`);
        expect(job?.data).toMatchObject({
          fileId: ids[key],
          tenantId: TENANT,
        });
      }
      expect(
        await queue.getJob(`av-scan-${ids["otherUnscanned"]}`),
      ).toBeUndefined();
      expect(await queue.getJob(`av-scan-${ids["clean"]}`)).toBeUndefined();
    } finally {
      await queue.close();
    }
  });

  it("takes at most the limit, oldest first, and says how many are left", async () => {
    await seed();
    const result = await requeueUnscannedFiles(db, redis, TENANT, { limit: 1 });
    expect(result).toEqual({ queued: 1, failed: 0, remaining: 1 });
    expect(await statusOf("u1")).toBe("pending");
    expect(await statusOf("u2")).toBe("unscanned");
  });

  it("puts a file back to unscanned when its job cannot be queued, never leaving a pending file with no job", async () => {
    await seed();
    // A Redis that nothing listens on: the file is moved in the database first, then its job cannot be
    // queued. (A spy on Queue.add does not reach the copy of the queue that @platform/files loads.)
    const dead = new Redis({
      port: 1,
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      retryStrategy: () => null,
    });
    dead.on("error", () => undefined);
    try {
      const result = await requeueUnscannedFiles(db, dead, TENANT);
      expect(result).toEqual({ queued: 0, failed: 2, remaining: 2 });
    } finally {
      dead.disconnect();
    }
    // Both went back: a pending file with no job would be deleted by the cleanup after 24 hours.
    expect(await statusOf("u1")).toBe("unscanned");
    expect(await statusOf("u2")).toBe("unscanned");
  });

  it("does not move a file that stopped being unscanned between the read and the update", async () => {
    await seed();
    // u1 is scanned and found clean by another path just before the rescan reaches it.
    await db
      .update(files)
      .set({ scanStatus: "clean" })
      .where(eq(files.id, ids["u1"] as string));
    const result = await requeueUnscannedFiles(db, redis, TENANT);
    expect(result.queued).toBe(1);
    expect(await statusOf("u1")).toBe("clean");
  });
});
