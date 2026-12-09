/**
 * #1250 (ADR-003 EV-04): an entity type holds at most 200 fields. Adding the 201st is refused with
 * FIELD_LIMIT_EXCEEDED; removing one makes room; a type already over the limit keeps working; two
 * adds at the same moment cannot both slip through; other types and tenants are unaffected.
 * Real Postgres.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, sql } from "drizzle-orm";
import {
  db,
  withTenantContext,
  tenants,
  entityTypes,
  entityFields,
} from "@platform/db";
import {
  createEntityType,
  addEntityField,
  deleteEntityField,
  listEntityFields,
  MAX_FIELDS_PER_ENTITY_TYPE,
} from "@platform/entity-engine";

const TENANT = "aaaaaaaa-1250-4000-a000-000000000001";
const OTHER = "bbbbbbbb-1250-4000-b000-000000000002";

const typeIds: string[] = [];
const globalTypeIds: string[] = [];

/** A platform entity type (tenant_id NULL, as module seed SQL makes them) with `globalFields` platform fields. */
async function newGlobalType(globalFields: number): Promise<string> {
  const [type] = await db
    .insert(entityTypes)
    .values({
      tenantId: null,
      name: `global_field_limit_${globalTypeIds.length}_${Date.now()}`,
      plural: `global_field_limits_${globalTypeIds.length}`,
      allowCustomFields: true,
    })
    .returning({ id: entityTypes.id });
  if (!type) throw new Error("global type insert failed");
  globalTypeIds.push(type.id);
  const rows = [];
  for (let i = 0; i < globalFields; i++) {
    rows.push({
      entityTypeId: type.id,
      tenantId: null,
      name: `platform_${String(i).padStart(3, "0")}`,
      label: `Platform ${i}`,
      fieldType: "text",
      config: {},
    });
  }
  if (rows.length > 0) await db.insert(entityFields).values(rows);
  return type.id;
}

async function newType(
  tenantId: string,
  fieldsToHave: number,
): Promise<string> {
  const type = await createEntityType(db, tenantId, {
    name: `field_limit_${typeIds.length}_${Date.now()}`,
    plural: `field_limits_${typeIds.length}`,
    allowCustomFields: true,
  });
  typeIds.push(type.id);
  const have = await db
    .select({ id: entityFields.id })
    .from(entityFields)
    .where(eq(entityFields.entityTypeId, type.id));
  const rows = [];
  for (let i = have.length; i < fieldsToHave; i++) {
    rows.push({
      entityTypeId: type.id,
      tenantId,
      name: `filler_${String(i).padStart(3, "0")}`,
      label: `Filler ${i}`,
      fieldType: "text",
      config: {},
    });
  }
  if (rows.length > 0) await db.insert(entityFields).values(rows);
  return type.id;
}

function fieldInput(entityTypeId: string, name: string) {
  return {
    entityTypeId,
    name,
    label: name,
    fieldType: "text" as const,
    config: {},
    isRequired: false,
    isIndexed: false,
    isSystem: false,
    sortOrder: 0,
    sensitivity: "internal" as const,
    createdAt: new Date(),
  };
}

function add(tenantId: string, entityTypeId: string, name: string) {
  return withTenantContext(tenantId, (tx) =>
    addEntityField(tx, tenantId, entityTypeId, fieldInput(entityTypeId, name)),
  );
}

async function count(entityTypeId: string): Promise<number> {
  const rows = await db
    .select({ id: entityFields.id })
    .from(entityFields)
    .where(eq(entityFields.entityTypeId, entityTypeId));
  return rows.length;
}

async function sweepGlobal(): Promise<void> {
  for (const id of globalTypeIds) {
    await db.delete(entityFields).where(eq(entityFields.entityTypeId, id));
    await db.delete(entityTypes).where(eq(entityTypes.id, id));
  }
}

async function sweep(tenantId: string): Promise<void> {
  await db.execute(sql`
    DELETE FROM entity_fields WHERE entity_type_id IN
      (SELECT id FROM entity_types WHERE tenant_id = ${tenantId})
  `);
  await db.delete(entityTypes).where(eq(entityTypes.tenantId, tenantId));
}

beforeAll(async () => {
  for (const id of [TENANT, OTHER]) {
    await sweep(id);
    await db
      .insert(tenants)
      .values({ id, name: "#1250", slug: `field-limit-${id}` })
      .onConflictDoNothing();
  }
});

afterAll(async () => {
  await sweepGlobal();
  await sweep(TENANT);
  await sweep(OTHER);
  await db.delete(tenants).where(eq(tenants.id, TENANT));
  await db.delete(tenants).where(eq(tenants.id, OTHER));
});

describe("fields per entity type are capped (#1250)", () => {
  it("is 200", () => {
    expect(MAX_FIELDS_PER_ENTITY_TYPE).toBe(200);
  });

  it("accepts the 200th field and refuses the 201st, naming the limit", async () => {
    const typeId = await newType(TENANT, 199);
    await expect(add(TENANT, typeId, "the_200th")).resolves.toMatchObject({
      name: "the_200th",
    });
    expect(await count(typeId)).toBe(200);

    await expect(add(TENANT, typeId, "the_201st")).rejects.toMatchObject({
      code: "FIELD_LIMIT_EXCEEDED",
      meta: { limit: 200, current: 200 },
    });
    expect(await count(typeId)).toBe(200);
  });

  it("makes room again when a field is deleted", async () => {
    const typeId = await newType(TENANT, 200);
    await expect(add(TENANT, typeId, "no_room")).rejects.toMatchObject({
      code: "FIELD_LIMIT_EXCEEDED",
    });

    const fields = await withTenantContext(TENANT, (tx) =>
      listEntityFields(tx, TENANT, typeId),
    );
    const removable = fields.find((f) => f.name === "filler_150");
    expect(removable).toBeDefined();
    await withTenantContext(TENANT, (tx) =>
      deleteEntityField(tx, TENANT, typeId, removable?.id ?? ""),
    );

    await expect(add(TENANT, typeId, "now_there_is")).resolves.toMatchObject({
      name: "now_there_is",
    });
    expect(await count(typeId)).toBe(200);
  });

  it("keeps a type that is already over the limit working, and still refuses to add", async () => {
    const typeId = await newType(TENANT, 205);
    const fields = await withTenantContext(TENANT, (tx) =>
      listEntityFields(tx, TENANT, typeId),
    );
    expect(fields).toHaveLength(205);

    await expect(add(TENANT, typeId, "more")).rejects.toMatchObject({
      code: "FIELD_LIMIT_EXCEEDED",
      meta: { current: 205 },
    });
    const removable = fields.find((f) => f.name === "filler_200");
    await withTenantContext(TENANT, (tx) =>
      deleteEntityField(tx, TENANT, typeId, removable?.id ?? ""),
    );
    expect(await count(typeId)).toBe(204);
  });

  it("lets exactly one of two simultaneous adds through at 199 fields", async () => {
    const typeId = await newType(TENANT, 199);
    const results = await Promise.allSettled([
      add(TENANT, typeId, "race_a"),
      add(TENANT, typeId, "race_b"),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected",
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toMatchObject({ code: "FIELD_LIMIT_EXCEEDED" });
    expect(await count(typeId)).toBe(200);
  });

  it("holds on a platform entity type too: two simultaneous adds by one tenant, one gets through (#1311, #1292 G1)", async () => {
    const typeId = await newGlobalType(199);
    const results = await Promise.allSettled([
      add(TENANT, typeId, "global_race_a"),
      add(TENANT, typeId, "global_race_b"),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected",
    );
    expect(rejected[0]?.reason).toMatchObject({ code: "FIELD_LIMIT_EXCEEDED" });
  });

  it("on a platform type each tenant counts the platform fields plus its own, so one tenant's fields never use up another's room", async () => {
    const typeId = await newGlobalType(199);
    await expect(add(TENANT, typeId, "mine")).resolves.toBeDefined();
    await expect(add(TENANT, typeId, "mine_too")).rejects.toMatchObject({
      code: "FIELD_LIMIT_EXCEEDED",
    });
    await expect(add(OTHER, typeId, "theirs")).resolves.toBeDefined();
  });

  it("counts only this type's fields, and another tenant's types are unaffected", async () => {
    const full = await newType(TENANT, 200);
    const small = await newType(TENANT, 3);
    const theirs = await newType(OTHER, 5);

    await expect(add(TENANT, full, "x")).rejects.toMatchObject({
      code: "FIELD_LIMIT_EXCEEDED",
    });
    await expect(add(TENANT, small, "fits")).resolves.toBeDefined();
    await expect(add(OTHER, theirs, "fits_too")).resolves.toBeDefined();
  });
});
