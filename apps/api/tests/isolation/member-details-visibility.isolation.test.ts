/**
 * #1687 -- the "members' details" setting is read per tenant: turning it off in one organisation
 * hides nothing in another. Requires a live Postgres (docker compose up -d).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inArray } from "drizzle-orm";
import { db, tenants, tenantSettings } from "@platform/db";
import { hidesMemberDetails } from "../../src/lib/member-details.js";

const TENANT_A = "aaaaaaaa-1687-4000-a000-000000000001";
const TENANT_B = "bbbbbbbb-1687-4000-b000-000000000002";

const plainUser = (tenantId: string) => ({
  userId: "user-1687",
  tenantId,
  roles: ["user"],
  email: "",
  displayName: "user-1687",
});

beforeAll(async () => {
  await db.insert(tenants).values(
    [TENANT_A, TENANT_B].map((id) => ({
      id,
      name: `Member details ${id}`,
      slug: `member-details-${id}`,
    })),
  );
  await db
    .insert(tenantSettings)
    .values({ tenantId: TENANT_A, memberDetailsVisible: false });
});

afterAll(async () => {
  await db
    .delete(tenantSettings)
    .where(inArray(tenantSettings.tenantId, [TENANT_A, TENANT_B]));
  await db.delete(tenants).where(inArray(tenants.id, [TENANT_A, TENANT_B]));
});

describe("member details visibility (#1687)", () => {
  it("hides details from a plain user only in the tenant that turned it off", async () => {
    expect(await hidesMemberDetails(plainUser(TENANT_A))).toBe(true);
    expect(await hidesMemberDetails(plainUser(TENANT_B))).toBe(false);
  });

  it("is visible by default for a tenant that saved other settings only", async () => {
    await db
      .insert(tenantSettings)
      .values({ tenantId: TENANT_B, defaultTimezone: "UTC" });
    expect(await hidesMemberDetails(plainUser(TENANT_B))).toBe(false);
  });
});
