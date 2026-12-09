/**
 * Issue #1311 (#1306 S3): does a tenant have any record that holds a value for a line-items field?
 * Soft-deleted records count, because a restore brings their rows back. Real Postgres.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { inArray } from "drizzle-orm";
import {
  db,
  withTenantContext,
  tenants,
  entityTypes,
  entityInstances,
} from "@platform/db";
import { lineItemsFieldHasData } from "@platform/entity-engine";

const TENANT = "aaaaaaaa-1306-4000-a000-0000000000b1";
const OTHER = "bbbbbbbb-1306-4000-b000-0000000000b2";
const typeIds: string[] = [];

async function newType(tenantId: string): Promise<string> {
  const [type] = await db
    .insert(entityTypes)
    .values({
      tenantId,
      name: `usage_${typeIds.length}_${Date.now()}`,
      plural: `usages_${typeIds.length}`,
    })
    .returning({ id: entityTypes.id });
  if (!type) throw new Error("type insert failed");
  typeIds.push(type.id);
  return type.id;
}

async function addRecord(
  tenantId: string,
  entityTypeId: string,
  fields: Record<string, unknown>,
  deleted = false,
): Promise<void> {
  await db.insert(entityInstances).values({
    tenantId,
    entityTypeId,
    fields,
    ...(deleted ? { deletedAt: new Date() } : {}),
  });
}

const has = (tenantId: string, typeId: string, field: string) =>
  withTenantContext(tenantId, (tx) =>
    lineItemsFieldHasData(tx, tenantId, typeId, field),
  );

beforeAll(async () => {
  for (const id of [TENANT, OTHER]) {
    await db
      .insert(tenants)
      .values({ id, name: "#1306", slug: `line-items-usage-${id}` })
      .onConflictDoNothing();
  }
});

afterAll(async () => {
  await db
    .delete(entityInstances)
    .where(inArray(entityInstances.entityTypeId, typeIds));
  await db.delete(entityTypes).where(inArray(entityTypes.id, typeIds));
  await db.delete(tenants).where(inArray(tenants.id, [TENANT, OTHER]));
});

describe("lineItemsFieldHasData (#1311)", () => {
  it("is false for a type with no records, and for records that hold no value for the field", async () => {
    const typeId = await newType(TENANT);
    expect(await has(TENANT, typeId, "used")).toBe(false);
    await addRecord(TENANT, typeId, { title: "x" });
    expect(await has(TENANT, typeId, "used")).toBe(false);
  });

  it("is false when the stored value is null, which is how an emptied table is stored", async () => {
    const typeId = await newType(TENANT);
    await addRecord(TENANT, typeId, { used: null });
    expect(await has(TENANT, typeId, "used")).toBe(false);
  });

  it("is true when a record holds rows", async () => {
    const typeId = await newType(TENANT);
    await addRecord(TENANT, typeId, { used: [{ id: "r1", code: "PL-1" }] });
    expect(await has(TENANT, typeId, "used")).toBe(true);
  });

  it("counts a soft-deleted record, because restoring it brings its rows back", async () => {
    const typeId = await newType(TENANT);
    await addRecord(
      TENANT,
      typeId,
      { used: [{ id: "r1", code: "PL-1" }] },
      true,
    );
    expect(await has(TENANT, typeId, "used")).toBe(true);
  });

  it("is about this field, this type and this tenant only", async () => {
    const typeId = await newType(TENANT);
    const otherType = await newType(TENANT);
    const theirs = await newType(OTHER);
    await addRecord(TENANT, otherType, { used: [{ id: "r1", code: "x" }] });
    await addRecord(OTHER, theirs, { used: [{ id: "r1", code: "x" }] });
    await addRecord(TENANT, typeId, { another_field: [{ id: "r1" }] });
    expect(await has(TENANT, typeId, "used")).toBe(false);
    expect(await has(TENANT, typeId, "another_field")).toBe(true);
  });

  it("treats the field name as a value, not as SQL", async () => {
    const typeId = await newType(TENANT);
    await addRecord(TENANT, typeId, { used: [{ id: "r1" }] });
    expect(await has(TENANT, typeId, "used' OR '1'='1")).toBe(false);
  });
});
