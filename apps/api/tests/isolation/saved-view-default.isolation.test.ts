/**
 * PATCH /saved-views/:id with isDefault: true, through the real route and Postgres. It used to clear
 * the user's default for every entity type, and did so even when the id was not found.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import { eq, inArray } from "drizzle-orm";
import { db, entityTypes, savedViews } from "@platform/db";
import { createEntityType } from "@platform/entity-engine";
import type { AuthContext } from "@platform/auth";
import { updateSavedViewHandler } from "../../src/routes/saved-views/update.js";

const TENANT = "aaaaaaaa-1227-4000-a000-000000000006";
const USER = "saved-view-default-user";

let typeA: string;
let typeB: string;

beforeAll(async () => {
  for (const n of ["a", "b"]) {
    const type = await createEntityType(db, null, {
      name: `sv_default_type_${n}_${Date.now()}`,
      plural: `sv_default_types_${n}`,
      allowCustomFields: false,
    });
    if (n === "a") typeA = type.id;
    else typeB = type.id;
  }
});

beforeEach(async () => {
  await db.delete(savedViews).where(eq(savedViews.tenantId, TENANT));
});

afterAll(async () => {
  await db.delete(savedViews).where(eq(savedViews.tenantId, TENANT));
  await db.delete(entityTypes).where(inArray(entityTypes.id, [typeA, typeB]));
});

async function addView(
  entityTypeId: string,
  name: string,
  isDefault: boolean,
): Promise<string> {
  const [row] = await db
    .insert(savedViews)
    .values({ tenantId: TENANT, userId: USER, entityTypeId, name, isDefault })
    .returning({ id: savedViews.id });
  if (!row) throw new Error("insert returned no row");
  return row.id;
}

async function defaultNames(): Promise<string[]> {
  const rows = await db
    .select({ name: savedViews.name, isDefault: savedViews.isDefault })
    .from(savedViews)
    .where(eq(savedViews.tenantId, TENANT));
  return rows
    .filter((r) => r.isDefault)
    .map((r) => r.name)
    .sort();
}

async function makeDefault(id: string): Promise<number> {
  const app = new Hono<{ Variables: { auth: AuthContext } }>();
  app.use(
    "*",
    async (c: Context<{ Variables: { auth: AuthContext } }>, next: Next) => {
      c.set("auth", {
        tenantId: TENANT,
        userId: USER,
        roles: ["agent"],
      } as unknown as AuthContext); // only what the handler reads
      await next();
    },
  );
  app.patch("/:id", ...updateSavedViewHandler);
  const res = await app.request(`/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ isDefault: true }),
  });
  return res.status;
}

describe("making a saved view the default", () => {
  it("replaces the default of its own entity type and keeps the other type's", async () => {
    await addView(typeA, "A old", true);
    const next = await addView(typeA, "A new", false);
    await addView(typeB, "B", true);

    expect(await makeDefault(next)).toBe(200);
    expect(await defaultNames()).toEqual(["A new", "B"]);
  });

  it("changes nothing when the view does not exist", async () => {
    await addView(typeA, "A old", true);

    expect(await makeDefault("00000000-0000-4000-8000-0000000000ff")).toBe(404);
    expect(await defaultNames()).toEqual(["A old"]);
  });
});
