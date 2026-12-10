/**
 * #1340: a file stored while SKIP_AV_SCAN was true is `unscanned`, never `clean`. Real Postgres.
 * Pins the files check constraint (migration 0180) and that an unscanned file is not served while this
 * process scans (SKIP_AV_SCAN is false in the test environment).
 */
import { describe, it, expect, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db, files, withTenantContext } from "@platform/db";
import { getFileStream, isServableScanStatus } from "@platform/files";

const TENANT = "aaaaaaaa-1340-4000-a000-000000000001";
const USER = "aaaaaaaa-1340-4000-a000-000000000010";

async function insertFile(scanStatus: string): Promise<string> {
  const [row] = await db
    .insert(files)
    .values({
      tenantId: TENANT,
      moduleSlug: "helpdesk",
      entityId: null,
      originalName: `${scanStatus}.pdf`,
      storageKey: `${TENANT}/helpdesk/${scanStatus}.pdf`,
      mimeType: "application/pdf",
      sizeBytes: 10,
      scanStatus,
      uploadedBy: USER,
    })
    .returning({ id: files.id });
  if (!row) throw new Error("insert failed");
  return row.id;
}

afterAll(async () => {
  await db.delete(files).where(eq(files.tenantId, TENANT));
});

describe("files.scan_status accepts unscanned (migration 0180)", () => {
  it("stores an unscanned file and still refuses an unknown status", async () => {
    const id = await insertFile("unscanned");
    const [row] = await db
      .select({ scanStatus: files.scanStatus })
      .from(files)
      .where(eq(files.id, id));
    expect(row?.scanStatus).toBe("unscanned");
    await expect(insertFile("bogus")).rejects.toThrow();
  });
});

describe("an unscanned file on a server that scans", () => {
  it("is not servable, and the engine refuses to stream it", async () => {
    expect(isServableScanStatus("unscanned")).toBe(false);
    const id = await insertFile("unscanned");
    await expect(
      withTenantContext(TENANT, (tx) => getFileStream(tx, TENANT, id)),
    ).rejects.toMatchObject({ code: "FILE_NOT_SCANNED" });
  });
});
