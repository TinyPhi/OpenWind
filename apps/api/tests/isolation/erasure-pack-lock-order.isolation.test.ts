/**
 * #1722: erasure takes the tenant's pack locks before its first write to a table pack apply
 * writes. Otherwise an apply holding a lock and updating a team, and an erasure holding that team
 * and waiting for the lock, deadlock. Real Postgres, two concurrent transactions.
 */
import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { eq, sql } from "drizzle-orm";
import {
  db,
  teams,
  tenantPackVersions,
  tenants,
  withTenantContext,
} from "@platform/db";
import { lockTenantPacks } from "../../src/services/erase-template-assignee.js";
import { eraseUserFromTenant } from "../../src/services/user-erasure.js";

const TENANT = "aaaaaaaa-1722-4000-a000-0000000000e1";
const ERASED = "u-1722-erased";

async function cleanup(): Promise<void> {
  await db.delete(teams).where(eq(teams.tenantId, TENANT));
  await db
    .delete(tenantPackVersions)
    .where(eq(tenantPackVersions.tenantId, TENANT));
}

beforeAll(async () => {
  await db
    .insert(tenants)
    .values({ id: TENANT, name: "#1722", slug: `lock-1722-${TENANT}` })
    .onConflictDoNothing();
  await cleanup();
  await db
    .insert(tenantPackVersions)
    .values({ tenantId: TENANT, packId: "a", appliedVersion: 1 });
  await db
    .insert(teams)
    .values({ tenantId: TENANT, name: "Pack team", createdBy: ERASED });
});

afterAll(cleanup);

describe("erasure against a pack apply (#1722)", () => {
  it("waits for the pack lock before touching a team the apply updates", async () => {
    let erasure: Promise<unknown> = Promise.resolve();

    await withTenantContext(TENANT, async (apply) => {
      await lockTenantPacks(apply, TENANT);
      erasure = withTenantContext(TENANT, (tx) =>
        eraseUserFromTenant(tx, TENANT, ERASED),
      ).catch((err: unknown) => err);
      await new Promise((resolve) => setTimeout(resolve, 500));
      // Fails at once if the erasure already holds the row.
      await apply.execute(sql`SET LOCAL lock_timeout = '2s'`);
      await apply
        .update(teams)
        .set({ description: "updated by the pack" })
        .where(eq(teams.tenantId, TENANT));
    });

    await expect(erasure).resolves.not.toBeInstanceOf(Error);
    const [team] = await db
      .select({ createdBy: teams.createdBy })
      .from(teams)
      .where(eq(teams.tenantId, TENANT));
    expect(team?.createdBy).toBe("[REDACTED]");
  });
});
