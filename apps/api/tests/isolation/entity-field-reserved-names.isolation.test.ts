/**
 * Issue #1311 (#1306 G1): a field cannot be named like an engine key, by any writer.
 *
 * `fields.__rev` will hold each line-items table's revision, and `__accessUsers` holds access grants.
 * A field an admin defined with such a name would share the key. The engine refuses the names; module
 * seed SQL and any direct insert bypass the engine, so the database refuses them too. Real Postgres.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import {
  db,
  withTenantContext,
  tenants,
  entityTypes,
  entityFields,
} from "@platform/db";
import { addEntityField, listEntityFields } from "@platform/entity-engine";

const TENANT = "aaaaaaaa-1306-4000-a000-000000000001";
let typeId = "";

const input = (name: string) => ({
  entityTypeId: typeId,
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
});

beforeAll(async () => {
  await db
    .insert(tenants)
    .values({ id: TENANT, name: "#1306", slug: `reserved-names-${TENANT}` })
    .onConflictDoNothing();
  const [type] = await db
    .insert(entityTypes)
    .values({
      tenantId: TENANT,
      name: `reserved_names_${Date.now()}`,
      plural: "reserved_names",
      allowCustomFields: true,
    })
    .returning({ id: entityTypes.id });
  if (!type) throw new Error("type insert failed");
  typeId = type.id;
});

afterAll(async () => {
  await db.delete(entityFields).where(eq(entityFields.entityTypeId, typeId));
  await db.delete(entityTypes).where(eq(entityTypes.id, typeId));
  await db.delete(tenants).where(eq(tenants.id, TENANT));
});

const stored = async (): Promise<string[]> =>
  (
    await withTenantContext(TENANT, (tx) =>
      listEntityFields(tx, TENANT, typeId),
    )
  ).map((f) => f.name);

describe("reserved field names (#1311)", () => {
  it("the engine refuses __rev, __accessUsers, constructor and prototype, and stores nothing", async () => {
    for (const name of [
      "__rev",
      "__accessUsers",
      "__anything",
      "constructor",
      "prototype",
    ]) {
      await expect(
        withTenantContext(TENANT, (tx) =>
          addEntityField(tx, TENANT, typeId, input(name)),
        ),
        name,
      ).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        fields: [
          expect.objectContaining({ field: "name", code: "RESERVED_FIELD" }),
        ],
      });
    }
    expect(await stored()).toEqual([]);
  });

  it("the database refuses them for a writer that skips the engine, as module seed SQL does", async () => {
    for (const name of ["__rev", "__accessUsers", "constructor", "prototype"]) {
      await expect(
        db.insert(entityFields).values({
          entityTypeId: typeId,
          tenantId: TENANT,
          name,
          label: name,
          fieldType: "text",
          config: {},
        }),
        name,
      ).rejects.toMatchObject({
        cause: expect.objectContaining({
          constraint_name: "entity_fields_name_not_reserved",
        }),
      });
    }
    expect(await stored()).toEqual([]);
  });

  it("still accepts an ordinary name, one with a single leading underscore, and one that merely contains __", async () => {
    for (const name of ["notes", "_internal_note", "a__b", "rev"]) {
      await expect(
        withTenantContext(TENANT, (tx) =>
          addEntityField(tx, TENANT, typeId, input(name)),
        ),
        name,
      ).resolves.toMatchObject({ name });
    }
  });
});
