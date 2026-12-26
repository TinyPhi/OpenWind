/**
 * bindUploadedFiles (ADR-033 Decision 4), against real Postgres.
 *
 * A required file field is filled only by a clean file bound to that record. A file uploaded without an
 * entityId, then named in a PATCH, has to be bound by the update, or no later step can ever be taken.
 * Binding is guarded: only the caller's own unbound file in the caller's own tenant.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import {
  db,
  withTenantContext,
  entityFields,
  entityInstances,
  entityTypes,
  files,
} from "@platform/db";
import { fillStatus, loadFillContext } from "@platform/entity-engine";
import { bindUploadedFiles } from "../../src/lib/bind-uploaded-files.js";

type Bind = { userId?: string; fields: Record<string, unknown> | undefined };

// Runs the binding as the route does: inside the caller's tenant context, as app_user.
function bind(entityId: string, args: Bind, tenantId = TENANT): Promise<void> {
  return withTenantContext(tenantId, (tx) =>
    bindUploadedFiles(tx, {
      tenantId,
      userId: args.userId ?? ALICE,
      entityId,
      entityTypeId,
      fields: args.fields,
    }),
  );
}

const TENANT = "ffffffff-1634-4000-a000-000000000001";
const OTHER_TENANT = "ffffffff-1634-4000-b000-000000000002";
const ALICE = "u-1634-alice";
const BOB = "u-1634-bob";

let entityTypeId: string;

async function newRecord(
  tenantId = TENANT,
  fields: Record<string, unknown> = {},
): Promise<string> {
  const [row] = await db
    .insert(entityInstances)
    .values({
      tenantId,
      entityTypeId,
      currentState: "draft",
      fields,
      createdBy: ALICE,
    })
    .returning({ id: entityInstances.id });
  if (!row) throw new Error("instance insert failed");
  return row.id;
}

async function newFile(
  uploadedBy: string,
  opts: { tenantId?: string; entityId?: string | null } = {},
): Promise<string> {
  const [row] = await db
    .insert(files)
    .values({
      tenantId: opts.tenantId ?? TENANT,
      moduleSlug: "isolation-bind-files",
      entityId: opts.entityId ?? null,
      originalName: "evidence.pdf",
      storageKey: `isolation/${Math.random().toString(36).slice(2)}`,
      mimeType: "application/pdf",
      sizeBytes: 10,
      scanStatus: "clean",
      uploadedBy,
    })
    .returning({ id: files.id });
  if (!row) throw new Error("file insert failed");
  return row.id;
}

async function boundTo(fileId: string): Promise<string | null> {
  const [row] = await db
    .select({ entityId: files.entityId })
    .from(files)
    .where(eq(files.id, fileId));
  return row?.entityId ?? null;
}

async function cleanTenantData(): Promise<void> {
  for (const tenantId of [TENANT, OTHER_TENANT]) {
    await db.delete(files).where(eq(files.tenantId, tenantId));
    await db
      .delete(entityInstances)
      .where(eq(entityInstances.tenantId, tenantId));
  }
}

beforeAll(async () => {
  await cleanTenantData();
  const ts = Date.now();
  const [et] = await db
    .insert(entityTypes)
    .values({
      tenantId: null,
      name: `isolation_bind_files_${ts}`,
      plural: `isolation_bind_files_${ts}s`,
      allowCustomFields: true,
    })
    .returning({ id: entityTypes.id });
  if (!et) throw new Error("entity type insert failed");
  entityTypeId = et.id;
  await db.insert(entityFields).values([
    {
      entityTypeId,
      tenantId: null,
      name: "evidence",
      label: "Evidence",
      fieldType: "file",
    },
    {
      entityTypeId,
      tenantId: null,
      name: "photos",
      label: "Photos",
      fieldType: "files",
    },
    {
      entityTypeId,
      tenantId: null,
      name: "note",
      label: "Note",
      fieldType: "text",
    },
  ]);
});

afterAll(async () => {
  await cleanTenantData();
  await db
    .delete(entityFields)
    .where(eq(entityFields.entityTypeId, entityTypeId));
  await db.delete(entityTypes).where(eq(entityTypes.id, entityTypeId));
});

describe("bindUploadedFiles", () => {
  it("binds the caller's own unbound upload, so a required file field is then filled", async () => {
    const fileId = await newFile(ALICE);
    const recordId = await newRecord(TENANT, { evidence: fileId });

    const filled = async (): Promise<string> =>
      withTenantContext(TENANT, async (tx) => {
        const { types, context } = await loadFillContext(
          tx,
          TENANT,
          { id: recordId, entityTypeId, fields: { evidence: fileId } },
          ["evidence"],
          false,
        );
        return fillStatus(types.get("evidence") ?? "text", fileId, context);
      });

    expect(await filled()).not.toBe("filled");
    await bind(recordId, { fields: { evidence: fileId } });
    expect(await boundTo(fileId)).toBe(recordId);
    expect(await filled()).toBe("filled");
  });

  it("binds ids inside a files field too", async () => {
    const first = await newFile(ALICE);
    const second = await newFile(ALICE);
    const recordId = await newRecord();
    await bind(recordId, { fields: { photos: [first, second] } });
    expect(await boundTo(first)).toBe(recordId);
    expect(await boundTo(second)).toBe(recordId);
  });

  it("leaves another person's upload unbound", async () => {
    const bobs = await newFile(BOB);
    const recordId = await newRecord();
    await bind(recordId, { fields: { evidence: bobs } });
    expect(await boundTo(bobs)).toBeNull();
  });

  it("leaves a file already bound to another record alone", async () => {
    const other = await newRecord();
    const fileId = await newFile(ALICE, { entityId: other });
    const recordId = await newRecord();
    await bind(recordId, { fields: { evidence: fileId } });
    expect(await boundTo(fileId)).toBe(other);
  });

  it("leaves another tenant's file alone, even for the same uploader id", async () => {
    const foreign = await newFile(ALICE, { tenantId: OTHER_TENANT });
    const recordId = await newRecord();
    await bind(recordId, { fields: { evidence: foreign } });
    expect(await boundTo(foreign)).toBeNull();
  });

  it("never binds an id written into a field that is not a file field", async () => {
    const fileId = await newFile(ALICE);
    const recordId = await newRecord();
    await bind(recordId, { fields: { note: fileId, unknown_field: fileId } });
    expect(await boundTo(fileId)).toBeNull();
  });

  it("does nothing when the update carries no fields or no id-shaped value", async () => {
    const fileId = await newFile(ALICE);
    const recordId = await newRecord();
    await bind(recordId, { fields: undefined });
    await bind(recordId, { fields: { note: "not an id" } });
    expect(await boundTo(fileId)).toBeNull();
  });
});
