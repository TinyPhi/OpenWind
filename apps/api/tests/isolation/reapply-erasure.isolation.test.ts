/**
 * #1715: the backfill runs the current erasure again for people erased earlier, found from the
 * erasure's audit entry. Real database, real erasure function.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { auditResourceId, writeAuditEntry } from "@platform/audit";
import {
  adminAuditLog,
  db,
  tenantPackVersions,
  tenants,
  tenantUsers,
  withTenantContext,
} from "@platform/db";
import type * as UserErasure from "../../src/services/user-erasure.js";
import { reapplyPastErasures } from "../../src/services/reapply-erasure.js";

// The real erasure runs; a test can make it fail afterwards, or report a WhatsApp number.
const hooks = vi.hoisted(() => ({
  failFor: null as string | null,
  phoneFor: null as string | null,
  optOuts: [] as { userId: string; appliedByAtCall: string | null }[],
}));
vi.mock("../../src/services/user-erasure.js", async (importOriginal) => {
  const real = await importOriginal<typeof UserErasure>();
  return {
    ...real,
    eraseUserFromTenant: async (
      ...args: Parameters<typeof real.eraseUserFromTenant>
    ) => {
      const result = await real.eraseUserFromTenant(...args);
      if (args[2] === hooks.failFor) throw new Error("erasure failed");
      return args[2] === hooks.phoneFor
        ? { ...result, whatsappPhone: "+15550001724" }
        : result;
    },
  };
});
vi.mock("../../src/lib/whatsapp-opt-out.js", () => ({
  optOutWhatsAppNumber: async (
    tenantId: string,
    _phone: string,
    context: { userId: string },
  ) => {
    // A separate connection, so it sees only what has committed.
    hooks.optOuts.push({
      userId: context.userId,
      appliedByAtCall: await appliedBy(tenantId, "a"),
    });
  },
}));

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

  it("lists a failed erasure and changes nothing of that person (#1724)", async () => {
    hooks.failFor = ERASED;
    hooks.phoneFor = ERASED;
    const [report] = await run(true).finally(() => (hooks.failFor = null));

    expect(report?.failed).toEqual([ERASED]);
    expect(report?.reapplied).toEqual([EARLY]);
    expect(await appliedBy(TENANT, "a")).toBe(ERASED);
    expect(hooks.optOuts).toEqual([]);
  });

  it("opts the number out after the commit, and not on a dry run (#1724)", async () => {
    await run(false);
    expect(hooks.optOuts).toEqual([]);

    await run(true);
    expect(hooks.optOuts).toEqual([
      { userId: ERASED, appliedByAtCall: "[REDACTED]" },
    ]);
  });

  it("does not write the raw user id to the audit log again (#1723)", async () => {
    await run(true);

    const entries = await withTenantContext(TENANT, (tx) =>
      tx
        .select({ metadata: adminAuditLog.metadata })
        .from(adminAuditLog)
        .where(
          and(
            eq(adminAuditLog.tenantId, TENANT),
            eq(adminAuditLog.resourceId, auditResourceId(ERASED)),
            eq(adminAuditLog.action, "updated"),
          ),
        ),
    );
    expect(entries.length).toBeGreaterThan(0);
    expect(JSON.stringify(entries)).not.toContain(ERASED);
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
