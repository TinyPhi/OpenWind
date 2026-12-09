/**
 * Issue #1311 (debt batch 1, #1288 G1): a tenant cannot delete or edit a platform field.
 *
 * A platform entity type and its fields (tenant_id NULL, from module seed SQL) are visible to every
 * tenant, but the row security policy lets a tenant write only its own rows. Before this check the
 * delete matched nothing and still answered success, and the edit reported "not found". Real
 * Postgres; the platform rows are made as the table owner, as seed SQL makes them.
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
import {
  deleteEntityField,
  updateEntityField,
  listEntityFields,
} from "@platform/entity-engine";

const TENANT = "aaaaaaaa-1288-4000-a000-000000000001";
let typeId = "";
let platformFieldId = "";
let ownFieldId = "";

beforeAll(async () => {
  await db
    .insert(tenants)
    .values({ id: TENANT, name: "#1288", slug: `platform-field-${TENANT}` })
    .onConflictDoNothing();
  const [type] = await db
    .insert(entityTypes)
    .values({
      tenantId: null,
      name: `platform_field_immutable_${Date.now()}`,
      plural: "platform_field_immutables",
      allowCustomFields: true,
    })
    .returning({ id: entityTypes.id });
  if (!type) throw new Error("type insert failed");
  typeId = type.id;
  const [platform] = await db
    .insert(entityFields)
    .values({
      entityTypeId: typeId,
      tenantId: null,
      name: "platform_note",
      label: "Platform note",
      fieldType: "text",
      config: {},
    })
    .returning({ id: entityFields.id });
  const [own] = await db
    .insert(entityFields)
    .values({
      entityTypeId: typeId,
      tenantId: TENANT,
      name: "own_note",
      label: "Own note",
      fieldType: "text",
      config: {},
    })
    .returning({ id: entityFields.id });
  if (!platform || !own) throw new Error("field insert failed");
  platformFieldId = platform.id;
  ownFieldId = own.id;
});

afterAll(async () => {
  await db.delete(entityFields).where(eq(entityFields.entityTypeId, typeId));
  await db.delete(entityTypes).where(eq(entityTypes.id, typeId));
  await db.delete(tenants).where(eq(tenants.id, TENANT));
});

const names = async (): Promise<string[]> =>
  (
    await withTenantContext(TENANT, (tx) =>
      listEntityFields(tx, TENANT, typeId),
    )
  ).map((f) => f.name);

describe("platform fields are immutable for a tenant (#1311)", () => {
  it("refuses to delete a platform field, and it is still there", async () => {
    await expect(
      withTenantContext(TENANT, (tx) =>
        deleteEntityField(tx, TENANT, typeId, platformFieldId),
      ),
    ).rejects.toMatchObject({
      code: "SYSTEM_FIELD_IMMUTABLE",
      meta: { platformField: true },
    });
    expect(await names()).toContain("platform_note");
  });

  it("refuses to edit a platform field, with the same error rather than 'not found'", async () => {
    await expect(
      withTenantContext(TENANT, (tx) =>
        updateEntityField(tx, TENANT, typeId, platformFieldId, {
          label: "Renamed",
        }),
      ),
    ).rejects.toMatchObject({ code: "SYSTEM_FIELD_IMMUTABLE" });
    const [row] = await db
      .select({ label: entityFields.label })
      .from(entityFields)
      .where(eq(entityFields.id, platformFieldId));
    expect(row?.label).toBe("Platform note");
  });

  it("still lets the tenant edit and delete a field of its own on the same type", async () => {
    await expect(
      withTenantContext(TENANT, (tx) =>
        updateEntityField(tx, TENANT, typeId, ownFieldId, { label: "Mine" }),
      ),
    ).resolves.toMatchObject({ label: "Mine" });
    await withTenantContext(TENANT, (tx) =>
      deleteEntityField(tx, TENANT, typeId, ownFieldId),
    );
    expect(await names()).toEqual(["platform_note"]);
  });
});
