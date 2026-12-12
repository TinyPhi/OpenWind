/**
 * #1353: queue a scan for a tenant's `unscanned` files. Real Postgres and Redis; the scan itself (ClamAV)
 * is not run, so the test checks what the command is responsible for: which files move, that each has a
 * job, that another tenant is untouched, and that a job that cannot be queued puts the file back instead
 * of leaving a `pending` file with no job (the hourly cleanup deletes those after 24 hours).
 *
 * The fixture tenants are active, so run this with no worker on the same Redis: a worker would take the
 * queued jobs and change the files' status under the assertions. (CI has none.)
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
import { db, files, tenants } from "@platform/db";
import { env } from "@platform/config";
import { Queue } from "@platform/telemetry";
import { requeueUnscannedFiles } from "@platform/files";

const TENANT = "aaaaaaaa-1353-4000-a000-0000000000a1";
const OTHER = "bbbbbbbb-1353-4000-b000-0000000000b2";
const INACTIVE = "cccccccc-1353-4000-c000-0000000000c3";
const USER = "rescan-user";

let redis: Redis;
const ids: Record<string, string> = {};

const HOUR = 60 * 60 * 1000;

async function jobsFor(fileId: string | undefined): Promise<string[]> {
  const queue = new Queue("av-scan", { connection: redis });
  try {
    const jobs = await queue.getJobs(["waiting", "delayed", "active"]);
    return jobs
      .filter((j) => (j.data as { fileId?: string }).fileId === fileId)
      .map((j) => j.id ?? "");
  } finally {
    await queue.close();
  }
}

async function add(
  tenantId: string,
  key: string,
  scanStatus: string,
  age = 0,
): Promise<void> {
  const at = new Date(Date.now() - age);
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
      createdAt: at,
      updatedAt: at,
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
  await db
    .delete(tenants)
    .where(inArray(tenants.id, [TENANT, OTHER, INACTIVE]));
  await db.insert(tenants).values(
    [
      [TENANT, "active"],
      [OTHER, "active"],
      [INACTIVE, "suspended"],
    ].map(([id, status]) => ({
      id: id as string,
      name: `rescan ${id}`,
      slug: `rescan-${id}`,
      status: status as string,
    })),
  );
});

afterEach(async () => {
  vi.restoreAllMocks();
  const queue = new Queue("av-scan", { connection: redis });
  await queue.obliterate({ force: true }).catch(() => undefined);
  await queue.close();
  await db
    .delete(files)
    .where(inArray(files.tenantId, [TENANT, OTHER, INACTIVE]));
  for (const k of Object.keys(ids)) delete ids[k];
});

afterAll(async () => {
  await db
    .delete(tenants)
    .where(inArray(tenants.id, [TENANT, OTHER, INACTIVE]));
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

    for (const key of ["u1", "u2"]) {
      const jobIds = await jobsFor(ids[key]);
      expect(jobIds).toHaveLength(1);
      // Not the upload's `av-scan-<id>`: a retained job with that id would swallow the add (#1359 G1).
      expect(jobIds[0]).toMatch(new RegExp(`^av-rescan-${ids[key]}-\\d+$`));
    }
    expect(await jobsFor(ids["otherUnscanned"])).toEqual([]);
    expect(await jobsFor(ids["clean"])).toEqual([]);
  });

  it("queues a scan even when a job with the upload's own id (`av-scan-<id>`) is still in the queue", async () => {
    await add(TENANT, "u1", "unscanned");
    const queue = new Queue("av-scan", { connection: redis });
    try {
      await queue.add(
        "scan",
        { fileId: ids["u1"], tenantId: TENANT, storageKey: "k" },
        { jobId: `av-scan-${ids["u1"]}`, removeOnComplete: false },
      );
    } finally {
      await queue.close();
    }
    const result = await requeueUnscannedFiles(db, redis, TENANT);
    expect(result.queued).toBe(1);
    const jobIds = await jobsFor(ids["u1"]);
    expect(jobIds).toHaveLength(2);
    expect(jobIds.some((id) => id.startsWith("av-rescan-"))).toBe(true);
  });

  it("restarts the cleanup's clock: a file uploaded days ago is not older than 24 hours once it is pending (#1359 M1)", async () => {
    await add(TENANT, "old", "unscanned", 72 * HOUR);
    await requeueUnscannedFiles(db, redis, TENANT);
    const [row] = await db
      .select({ c: files.createdAt, u: files.updatedAt, s: files.scanStatus })
      .from(files)
      .where(eq(files.id, ids["old"] as string));
    expect(row?.s).toBe("pending");
    // The hourly cleanup deletes a pending file whose updated_at is more than 24 hours old.
    expect(Date.now() - (row?.c.getTime() ?? 0)).toBeGreaterThan(24 * HOUR);
    expect(Date.now() - (row?.u.getTime() ?? 0)).toBeLessThan(60 * 1000);
  });

  it("stops between files when asked to, leaving the rest unscanned and none pending without a job", async () => {
    await seed();
    const stop = new AbortController();
    stop.abort();
    const result = await requeueUnscannedFiles(db, redis, TENANT, {
      signal: stop.signal,
    });
    expect(result).toEqual({ queued: 0, failed: 0, remaining: 2 });
    expect(await statusOf("u1")).toBe("unscanned");
    expect(await statusOf("u2")).toBe("unscanned");
    expect(await jobsFor(ids["u1"])).toEqual([]);
  });

  it("refuses a tenant that is not active, and moves nothing (#1359 M2)", async () => {
    await add(INACTIVE, "inactiveFile", "unscanned");
    await expect(
      requeueUnscannedFiles(db, redis, INACTIVE),
    ).rejects.toMatchObject({ code: "TENANT_INACTIVE" });
    expect(await statusOf("inactiveFile")).toBe("unscanned");
    expect(await jobsFor(ids["inactiveFile"])).toEqual([]);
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
