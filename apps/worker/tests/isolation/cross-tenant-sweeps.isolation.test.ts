/**
 * Issue #1078 -- connector-poll-scheduler, attachment-cleanup and file-cleanup are cross-tenant
 * sweeps. They used to query RLS-protected tables with the plain `db` client and no tenant
 * context, which as app_user either errors (`''::uuid`) or silently sees zero rows. They now
 * enumerate tenants and work inside withTenantContext.
 *
 * The pool is switched to the NOBYPASSRLS app_user role at session start (startup option
 * `-c role=app_user`, set before @platform/db loads), which is how the worker runs in production.
 * The test first proves that role is really in effect, then proves both tenants' rows are
 * processed and that nothing leaks across tenants. Seeding and verification briefly step back up
 * to the login role with SET LOCAL ROLE inside a transaction (see `adminRows`).
 */

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { sql } from "drizzle-orm";
import fsp from "node:fs/promises";

// Must run before @platform/db is imported: the worker pool is created from this URL.
vi.hoisted(() => {
  const base = (process.env["DATABASE_URL"] as string).split("?")[0];
  // %20 (not +): postgres.js passes the value as a startup parameter without decoding '+'.
  process.env["DATABASE_URL"] = `${base}?options=-c%20role%3Dapp_user`;
});

import { db } from "@platform/db";
import { registerConnector } from "@platform/connector-sdk";
import { runCleanup as runAttachmentCleanup } from "../../src/attachment-cleanup.js";
import { runCleanup as runFileCleanup } from "../../src/file-cleanup.js";
import { reconcile } from "../../src/connector-poll-scheduler.js";

const mockQueueAdd = vi.fn().mockResolvedValue(undefined);

// vitest 4.x: mockImplementation must use a regular function (not arrow) when used with `new`.
vi.mock("bullmq", () => ({
  Worker: vi.fn().mockImplementation(function () {
    return { on: vi.fn(), close: vi.fn().mockResolvedValue(undefined) };
  }),
  Queue: vi.fn().mockImplementation(function () {
    return {
      add: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));

vi.mock("../../src/queues.js", () => ({
  connection: {},
  connectorPollQueue: {
    getRepeatableJobs: vi.fn().mockResolvedValue([]),
    removeRepeatableByKey: vi.fn().mockResolvedValue(undefined),
    add: (...args: unknown[]) => mockQueueAdd(...args),
  },
}));

vi.mock("node:fs/promises", () => ({
  default: {
    unlink: vi
      .fn()
      .mockRejectedValue(
        Object.assign(new Error("ENOENT"), { code: "ENOENT" }),
      ),
    // The storage root exists (file-cleanup checks it once per run when it has something to delete).
    stat: vi.fn().mockResolvedValue({ isDirectory: () => true }),
  },
}));

const TENANT_A = "ffffffff-1078-4000-a000-00000000000a";
const TENANT_B = "ffffffff-1078-4000-a000-00000000000b";
const TENANT_IDS = [TENANT_A, TENANT_B];
// A suspended tenant (#1361): av-scan skips its jobs, so its stale pending upload must not be swept.
const TENANT_OFF = "ffffffff-1078-4000-a000-0000000000f1";
const CONNECTOR_DEF_ID = "ffffffff-1078-4000-a000-0000000000c1";

const HOUR = 60 * 60 * 1000;
const ago = (ms: number): Date => new Date(Date.now() - ms);

/**
 * Runs raw SQL as the login (superuser) role. The pool's session role is app_user, so
 * RLS-protected tables would otherwise read as empty and refuse test-fixture inserts.
 */
async function adminRows(rawSql: string): Promise<Record<string, unknown>[]> {
  return db.transaction(async (tx) => {
    const [row] = await tx.execute(sql`SELECT session_user AS u`);
    const login = String((row as { u: string }).u).replace(/"/g, '""');
    await tx.execute(sql.raw(`SET LOCAL ROLE "${login}"`));
    return [...(await tx.execute(sql.raw(rawSql)))];
  });
}

async function seedTenant(tenantId: string, tag: string): Promise<void> {
  await adminRows(
    `INSERT INTO tenants (id, name, slug) VALUES ('${tenantId}', 'sweep-1078-${tag}', 'sweep-1078-${tag}-${Date.now()}')`,
  );

  const slot = (
    suffix: string,
    status: string,
    expiresAt: Date,
    updatedAt: Date,
  ): string =>
    `('${tenantId}', 'u', 'u', 'f.txt', 1, 'text/plain', 'hash-${tag}-${suffix}', '${expiresAt.toISOString()}', '${status}', '${updatedAt.toISOString()}')`;
  await adminRows(`INSERT INTO attachments (tenant_id, uploaded_by, acting_person_id,
    declared_filename, declared_size_bytes, declared_mime_type, upload_token_hash,
    upload_expires_at, status, updated_at) VALUES
    ${slot("stale", "pending", ago(HOUR), ago(HOUR))},
    ${slot("stale-uploading", "uploading", ago(HOUR), ago(HOUR))},
    ${slot("old-expired", "expired", ago(5 * HOUR), ago(3 * HOUR))},
    ${slot("fresh", "pending", new Date(Date.now() + HOUR), new Date())}`);

  const file = (
    suffix: string,
    scan: string,
    createdAt: Date,
    updatedAt: Date = createdAt,
  ): string =>
    `('${tenantId}', 'm', 'n.txt', 'tenants/${tenantId}/files/${suffix}.txt', 'text/plain', 1, '${scan}', 'u', '${createdAt.toISOString()}', '${updatedAt.toISOString()}')`;
  await adminRows(`INSERT INTO files (tenant_id, module_slug, original_name, storage_key,
    mime_type, size_bytes, scan_status, uploaded_by, created_at, updated_at) VALUES
    ${file("stale-pending", "pending", ago(48 * HOUR))},
    ${file("soft-deleted", "deleted", ago(HOUR))},
    ${file("fresh-pending", "pending", new Date())},
    ${file("rescanned-pending", "pending", ago(48 * HOUR), new Date())},
    ${file("clean", "clean", ago(72 * HOUR))}`);

  await adminRows(
    `INSERT INTO connector_credentials (tenant_id, connector_id) VALUES ('${tenantId}', '${CONNECTOR_DEF_ID}')`,
  );
}

async function cleanup(): Promise<void> {
  const ids = [...TENANT_IDS, TENANT_OFF].map((id) => `'${id}'`).join(", ");
  for (const table of ["attachments", "files", "connector_credentials"]) {
    await adminRows(`DELETE FROM ${table} WHERE tenant_id IN (${ids})`);
  }
  await adminRows(`DELETE FROM tenants WHERE id IN (${ids})`);
  await adminRows(
    `DELETE FROM connector_definitions WHERE id = '${CONNECTOR_DEF_ID}'`,
  );
}

beforeAll(async () => {
  await cleanup();
  await adminRows(`INSERT INTO connector_definitions (id, slug, name, version, category, allowed_hosts)
    VALUES ('${CONNECTOR_DEF_ID}', 'sweep-1078', 'Sweep 1078', '1.0.0', 'other', ARRAY['example.com'])`);
  await seedTenant(TENANT_A, "a");
  await seedTenant(TENANT_B, "b");
  await adminRows(
    `INSERT INTO tenants (id, name, slug, status) VALUES ('${TENANT_OFF}', 'sweep-1078-off', 'sweep-1078-off-${Date.now()}', 'suspended')`,
  );
  const old = ago(48 * HOUR).toISOString();
  await adminRows(`INSERT INTO files (tenant_id, module_slug, original_name, storage_key,
    mime_type, size_bytes, scan_status, uploaded_by, created_at, updated_at) VALUES
    ('${TENANT_OFF}', 'm', 'n.txt', 'tenants/${TENANT_OFF}/files/stale-pending.txt', 'text/plain', 1, 'pending', 'u', '${old}', '${old}')`);

  registerConnector({
    meta: {
      id: CONNECTOR_DEF_ID,
      name: "Sweep 1078",
      version: "1.0.0",
      description: "test",
      iconUrl: "https://example.com/icon.png",
      category: "other",
    },
    allowedHosts: ["example.com"],
    auth: { type: "apiKey", headerName: "X-Api-Key", credentialKey: "k" },
    triggers: [
      {
        id: "poll",
        name: "Poll",
        description: "test",
        type: "polling",
        polling: { intervalMinutes: 5, fetch: async () => ({ events: [] }) },
      },
    ],
    actions: [],
  });
});

afterAll(async () => {
  await cleanup();
});

describe("cross-tenant sweeps as NOBYPASSRLS app_user (#1078)", () => {
  it("the sweep pool really is app_user, and a context-free query sees no rows (the original bug)", async () => {
    const role = await db.execute(
      sql`SELECT current_user AS u, (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypass`,
    );
    expect(role[0]).toEqual({ u: "app_user", bypass: false });

    // Either zero rows (setting never set) or a uuid cast error (setting reads '') -- never rows.
    const seen = await db
      .execute(sql`SELECT count(*)::int AS n FROM attachments`)
      .catch((err: unknown) => err);
    if (seen instanceof Error) {
      expect(String(seen)).toContain("uuid");
    } else {
      expect((seen as Array<{ n: number }>)[0]?.n).toBe(0);
    }
  });

  it("attachment-cleanup expires and purges rows for both tenants, touching nothing else", async () => {
    await runAttachmentCleanup();

    for (const tenantId of TENANT_IDS) {
      // old-expired purged; the two stale slots flipped to expired; fresh pending untouched.
      const rows = await adminRows(
        `SELECT upload_token_hash AS h, status FROM attachments WHERE tenant_id = '${tenantId}' ORDER BY upload_token_hash`,
      );
      const tag = tenantId === TENANT_A ? "a" : "b";
      expect(rows).toEqual([
        { h: `hash-${tag}-fresh`, status: "pending" },
        { h: `hash-${tag}-stale`, status: "expired" },
        { h: `hash-${tag}-stale-uploading`, status: "expired" },
      ]);
    }
  });

  it("file-cleanup purges stale pending and deleted files for both tenants, keeping the rest", async () => {
    await runFileCleanup();

    // A suspended tenant's stale pending file was never scanned: it is kept and set aside as `unscanned`, so
    // `files:rescan` scans it after reactivation and the cleanup never deletes it (#1361).
    const offRemaining = await adminRows(
      `SELECT storage_key, scan_status FROM files WHERE tenant_id = '${TENANT_OFF}'`,
    );
    expect(offRemaining).toEqual([
      {
        storage_key: `tenants/${TENANT_OFF}/files/stale-pending.txt`,
        scan_status: "unscanned",
      },
    ]);
    expect(vi.mocked(fsp.unlink)).not.toHaveBeenCalledWith(
      expect.stringContaining(TENANT_OFF),
    );

    for (const tenantId of TENANT_IDS) {
      const remaining = await adminRows(
        `SELECT storage_key FROM files WHERE tenant_id = '${tenantId}' ORDER BY storage_key`,
      );
      expect(remaining.map((r) => r["storage_key"])).toEqual([
        `tenants/${tenantId}/files/clean.txt`,
        `tenants/${tenantId}/files/fresh-pending.txt`,
        // Uploaded 48 hours ago, made pending just now by files:rescan (#1359): the clock is updated_at.
        `tenants/${tenantId}/files/rescanned-pending.txt`,
      ]);
    }
  });

  it("file-cleanup keeps the row of a claimed file whose bytes could not be deleted, and finishes it on the next run (#1361)", async () => {
    const key = `tenants/${TENANT_A}/files/claimed-stuck.txt`;
    const old = ago(48 * HOUR).toISOString();
    await adminRows(`INSERT INTO files (tenant_id, module_slug, original_name, storage_key,
      mime_type, size_bytes, scan_status, uploaded_by, created_at, updated_at) VALUES
      ('${TENANT_A}', 'm', 'n.txt', '${key}', 'text/plain', 1, 'pending', 'u', '${old}', '${old}')`);
    const stuck = (): Promise<Record<string, unknown>[]> =>
      adminRows(
        `SELECT scan_status FROM files WHERE tenant_id = '${TENANT_A}' AND storage_key = '${key}'`,
      );

    vi.mocked(fsp.unlink).mockRejectedValueOnce(
      Object.assign(new Error("EACCES"), { code: "EACCES" }),
    );
    await runFileCleanup();
    // Claimed (pending -> deleted) and kept: it no longer counts toward quota, and the retry is not lost.
    expect(await stuck()).toEqual([{ scan_status: "deleted" }]);

    await runFileCleanup();
    expect(await stuck()).toEqual([]);
  });

  it("file-cleanup moves a file whose bytes cannot be deleted behind the others, so it cannot block them (review of #1385, G1)", async () => {
    const stuckKey = `tenants/${TENANT_A}/files/never-deletable.txt`;
    const old = ago(100 * HOUR).toISOString();
    await adminRows(`INSERT INTO files (tenant_id, module_slug, original_name, storage_key,
      mime_type, size_bytes, scan_status, uploaded_by, created_at, updated_at) VALUES
      ('${TENANT_A}', 'm', 'n.txt', '${stuckKey}', 'text/plain', 1, 'deleted', 'u', '${old}', '${old}')`);
    vi.mocked(fsp.unlink).mockImplementation(async (path) => {
      if (String(path).endsWith(stuckKey)) {
        throw Object.assign(new Error("EACCES"), { code: "EACCES" });
      }
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });
    try {
      await runFileCleanup();
    } finally {
      vi.mocked(fsp.unlink).mockRejectedValue(
        Object.assign(new Error("ENOENT"), { code: "ENOENT" }),
      );
    }

    // Still there (the bytes could not be deleted), but no longer the oldest row: it was touched, so the next
    // batch reaches the files behind it first.
    const rows = await adminRows(
      `SELECT scan_status, updated_at > now() - interval '5 minutes' AS touched FROM files WHERE tenant_id = '${TENANT_A}' AND storage_key = '${stuckKey}'`,
    );
    expect(rows).toEqual([{ scan_status: "deleted", touched: true }]);
    // The healthy files of the same tenant were purged in the same run.
    const others = await adminRows(
      `SELECT storage_key FROM files WHERE tenant_id = '${TENANT_A}' AND scan_status = 'deleted' AND storage_key <> '${stuckKey}'`,
    );
    expect(others).toEqual([]);
  });

  it("file-cleanup leaves alone a file whose scan finishes after it was selected (#1361)", async () => {
    const keys = ["race-x", "race-y"].map(
      (n) => `tenants/${TENANT_A}/files/${n}.txt`,
    );
    const old = ago(48 * HOUR).toISOString();
    await adminRows(`INSERT INTO files (tenant_id, module_slug, original_name, storage_key,
      mime_type, size_bytes, scan_status, uploaded_by, created_at, updated_at) VALUES
      ${keys.map((k) => `('${TENANT_A}', 'm', 'n.txt', '${k}', 'text/plain', 1, 'pending', 'u', '${old}', '${old}')`).join(",")}`);

    // Both rows are selected as stale. While the first one's bytes are being deleted, the scan
    // worker finishes the other: its claim must then match nothing, and its bytes stay.
    const unlinked: string[] = [];
    vi.mocked(fsp.unlink).mockImplementationOnce(async (path) => {
      const first = keys.find((k) => String(path).endsWith(k));
      unlinked.push(String(first));
      const other = keys.find((k) => k !== first);
      await adminRows(
        `UPDATE files SET scan_status = 'clean' WHERE tenant_id = '${TENANT_A}' AND storage_key = '${other}'`,
      );
    });
    await runFileCleanup();

    const rows = await adminRows(
      `SELECT storage_key, scan_status FROM files WHERE tenant_id = '${TENANT_A}' AND storage_key IN (${keys.map((k) => `'${k}'`).join(",")})`,
    );
    expect(rows).toEqual([
      {
        storage_key: keys.find((k) => k !== unlinked[0]),
        scan_status: "clean",
      },
    ]);
    expect(vi.mocked(fsp.unlink)).not.toHaveBeenCalledWith(
      expect.stringContaining(String(rows[0]?.["storage_key"])),
    );
  });

  it("connector-poll-scheduler schedules each tenant's installation under its own tenant id", async () => {
    mockQueueAdd.mockClear();
    await reconcile();

    const scheduled = mockQueueAdd.mock.calls
      .map((c) => c[1] as { tenantId: string; connectorId: string })
      .filter((p) => TENANT_IDS.includes(p.tenantId))
      .sort((x, y) => x.tenantId.localeCompare(y.tenantId));
    expect(scheduled).toEqual([
      { tenantId: TENANT_A, connectorId: CONNECTOR_DEF_ID },
      { tenantId: TENANT_B, connectorId: CONNECTOR_DEF_ID },
    ]);
  });
});
