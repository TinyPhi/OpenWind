/**
 * #1715: the backfill runs the current erasure again for people erased earlier, found from the
 * erasure's audit entry. Real database, real erasure function.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { auditResourceId, writeAuditEntry } from "@platform/audit";
import {
  db,
  tenantPackVersions,
  tenants,
  tenantUsers,
  withTenantContext,
} from "@platform/db";
import { reapplyPastErasures } from "../../src/services/reapply-erasure.js";

const TENANT = "aaaaaaaa-1715-4000-a000-0000000000e1";
const BYSTANDER = "bbbbbbbb-1715-4000-b000-0000000000e2";
const ERASED = "u-1715-erased";
const REJOINED = "u-1715-rejoined";
const EARLY = "u-1715-early";
const IDS = [TENANT, BYSTANDER];

async function recordErasure(
  tenantId: string,
  userId: string,
  metadata: Record<string, unknown> = { userId, wasMember: true },
): Promise<void> {
  await withTenantContext(tenantId, (tx) =>
    writeAuditEntry(tx, {
      tenantId,
      actorId: "u-1715-admin",
      actorType: "user",
      resourceType: "user",
      resourceId: auditResourceId(userId),
      action: "deleted",
      metadata,
    }),
  );
}

async function appliedBy(tenantId: string, packId: string): Promise<string> {
  const [row] = await db
    .select({ appliedBy: tenantPackVersions.appliedBy })
    .from(tenantPackVersions)
    .where(
      and(
        eq(tenantPackVersions.tenantId, tenantId),
        eq(tenantPackVersions.packId, packId),
      ),
    );
  return row!.appliedBy!;
}

const run = (apply: boolean) =>
  reapplyPastErasures({ apply, tenantId: TENANT });

beforeAll(async () => {
  for (const id of IDS) {
    await db
      .insert(tenants)
      .values({ id, name: `#1715 ${id}`, slug: `reapply-1715-${id}` })
      .onConflictDoNothing();
  }
  await db.insert(tenantPackVersions).values([
    { tenantId: TENANT, packId: "a", appliedVersion: 1, appliedBy: ERASED },
    { tenantId: TENANT, packId: "b", appliedVersion: 1, appliedBy: REJOINED },
    { tenantId: TENANT, packId: "c", appliedVersion: 1, appliedBy: EARLY },
    { tenantId: BYSTANDER, packId: "a", appliedVersion: 1, appliedBy: ERASED },
  ]);
  await db.insert(tenantUsers).values({
    tenantId: TENANT,
    userId: REJOINED,
    email: "rejoined@example.com",
    displayName: "Rejoined Person",
  });
  await recordErasure(TENANT, ERASED);
  await recordErasure(TENANT, REJOINED);
  // The shape the route wrote before it recorded wasMember.
  await recordErasure(TENANT, EARLY, { userId: EARLY });
});

// The audit entries stay: the application role cannot delete them.
afterAll(async () => {
  await db
    .delete(tenantPackVersions)
    .where(inArray(tenantPackVersions.tenantId, IDS));
  await db.delete(tenantUsers).where(inArray(tenantUsers.tenantId, IDS));
});

describe("re-applying past erasures (#1715)", () => {
  it("lists who it would cover on a dry run and changes nothing", async () => {
    const [report] = await run(false);

    expect(report?.reapplied.sort()).toEqual([EARLY, ERASED]);
    expect(report?.skippedMembers).toEqual([REJOINED]);
    expect(report?.failed).toEqual([]);
    expect(await appliedBy(TENANT, "a")).toBe(ERASED);
  });

  it("erases the earlier person's reference and leaves a member who came back alone", async () => {
    await run(true);

    expect(await appliedBy(TENANT, "a")).toBe("[REDACTED]");
    expect(await appliedBy(TENANT, "c")).toBe("[REDACTED]");
    expect(await appliedBy(TENANT, "b")).toBe(REJOINED);
  });

  it("does not touch another organisation that has no erasure entry for the id", async () => {
    await run(true);
    expect(
      await reapplyPastErasures({ apply: true, tenantId: BYSTANDER }),
    ).toEqual([]);
    expect(await appliedBy(BYSTANDER, "a")).toBe(ERASED);
  });

  it("is safe to run twice", async () => {
    const [report] = await run(true);

    expect(report?.reapplied.sort()).toEqual([EARLY, ERASED]);
    expect(await appliedBy(TENANT, "a")).toBe("[REDACTED]");
  });
});
