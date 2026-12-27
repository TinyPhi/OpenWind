/**
 * A tenant path cannot change a system template (tenant_id IS NULL), with the explicit filter alone
 * (#1678, ADR-001). The calls run on the plain `db` handle, so no RLS policy is helping.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db, entityTypes } from "@platform/db";
import { deleteEntityType, updateEntityType } from "@platform/entity-engine";

const TENANT = "ffffffff-1678-4000-a000-000000000001";
const NAME = `isolation_system_type_${Date.now()}`;
let typeId: string;

beforeAll(async () => {
  const [row] = await db
    .insert(entityTypes)
    .values({ tenantId: null, name: NAME, plural: `${NAME}s` })
    .returning({ id: entityTypes.id });
  if (!row) throw new Error("entity type insert failed");
  typeId = row.id;
});

afterAll(async () => {
  await db.delete(entityTypes).where(eq(entityTypes.id, typeId));
});

async function stored(): Promise<string | undefined> {
  const [row] = await db
    .select({ name: entityTypes.name })
    .from(entityTypes)
    .where(eq(entityTypes.id, typeId));
  return row?.name;
}

describe("system entity types and tenant writes", () => {
  it("refuses a tenant rename", async () => {
    await expect(
      updateEntityType(db, TENANT, typeId, { name: "renamed" }),
    ).rejects.toMatchObject({ code: "ENTITY_TYPE_NOT_FOUND" });
    expect(await stored()).toBe(NAME);
  });

  it("refuses a tenant delete", async () => {
    await expect(deleteEntityType(db, TENANT, typeId)).rejects.toMatchObject({
      code: "ENTITY_TYPE_NOT_FOUND",
    });
    expect(await stored()).toBe(NAME);
  });
});
