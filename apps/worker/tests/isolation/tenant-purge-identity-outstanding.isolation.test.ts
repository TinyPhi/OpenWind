/**
 * #1265: a purge says, in its audit row, whether the tenant's Zitadel organisation is still there.
 * Real Postgres; only BullMQ is mocked, as in the sibling tenant-purge isolation tests.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { adminAuditLog, db, tenants } from "@platform/db";

let capturedProcessor: ((job: unknown) => Promise<void>) | null = null;

vi.mock("bullmq", () => ({
  Queue: vi.fn(),
  Worker: vi.fn().mockImplementation(function (
    _queue: string,
    processor: (job: unknown) => Promise<void>,
  ) {
    capturedProcessor = processor;
    return { on: vi.fn(), close: vi.fn() };
  }),
}));
vi.mock("../../src/queues.js", () => ({ connection: {} }));

const RUN = Date.now();
const WITH_ORG = "ffffffff-1265-4000-b000-000000000001";
const NO_ORG = "ffffffff-1265-4000-b000-000000000002";
const CLEANED = "ffffffff-1265-4000-b000-000000000003";
const ALL = [WITH_ORG, NO_ORG, CLEANED];

async function purgeCompletedMetadata(tenantId: string): Promise<unknown> {
  await capturedProcessor!({
    id: `identity-outstanding-${tenantId}`,
    attemptsMade: 1,
    opts: { attempts: 3 },
    data: { tenantId },
  });
  const [row] = await db
    .select({ metadata: adminAuditLog.metadata })
    .from(adminAuditLog)
    .where(
      and(
        eq(adminAuditLog.tenantId, tenantId),
        eq(adminAuditLog.action, "purge.completed"),
      ),
    );
  return row?.metadata;
}

beforeAll(async () => {
  const row = (id: string, org: string | null, cleaned: Date | null) => ({
    id,
    name: `identity outstanding ${id.slice(-1)}`,
    slug: `identity-outstanding-${id.slice(-1)}-${RUN}`,
    status: "deleted",
    zitadelOrgId: org,
    identityCleanupAt: cleaned,
  });
  await db
    .insert(tenants)
    .values([
      row(WITH_ORG, `org-1265-purge-${RUN}`, null),
      row(NO_ORG, null, null),
      row(CLEANED, `org-1265-purge-cleaned-${RUN}`, new Date()),
    ]);
  await import("../../src/tenant-purge.js");
});

afterAll(async () => {
  await db.delete(adminAuditLog).where(inArray(adminAuditLog.tenantId, ALL));
  await db.delete(tenants).where(inArray(tenants.id, ALL));
});

describe("tenant-purge: identity cleanup in the purge.completed audit row (#1265)", () => {
  it("names the organisation and who must act when it is still there", async () => {
    expect(await purgeCompletedMetadata(WITH_ORG)).toMatchObject({
      identityCleanup: {
        outstanding: true,
        zitadelOrgId: `org-1265-purge-${RUN}`,
        actionBy: "operator",
      },
    });
  });

  it("says nothing is outstanding for a tenant with no organisation", async () => {
    expect(await purgeCompletedMetadata(NO_ORG)).toMatchObject({
      identityCleanup: { outstanding: false },
    });
  });

  it("says nothing is outstanding when the organisation was already deleted", async () => {
    expect(await purgeCompletedMetadata(CLEANED)).toMatchObject({
      identityCleanup: { outstanding: false },
    });
  });
});
