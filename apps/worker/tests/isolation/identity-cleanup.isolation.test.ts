/**
 * #1265: the operator's identity cleanup after a purge. Real Postgres; only Zitadel's deleteOrg is
 * mocked. Pins the guards (a purged tenant, a recorded organisation, the typed id equal to it) and
 * that the record of the deletion is written only when Zitadel agreed.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { adminAuditLog, db, tenants } from "@platform/db";
import type * as AuditModule from "@platform/audit";

const mockDeleteOrg = vi.fn<(orgId: string) => Promise<boolean>>();
vi.mock("@platform/auth", () => ({
  deleteOrg: (orgId: string) => mockDeleteOrg(orgId),
}));

let auditShouldFail = false;
vi.mock("@platform/audit", async (importOriginal) => {
  const actual = await importOriginal<AuditModule>();
  return {
    ...actual,
    writeAuditEntry: (...args: Parameters<typeof actual.writeAuditEntry>) =>
      auditShouldFail
        ? Promise.reject(new Error("audit store unavailable"))
        : actual.writeAuditEntry(...args),
  };
});

const {
  deleteTenantIdentityOrg,
  IdentityCleanupError,
  listOutstandingIdentityCleanups,
} = await import("../../src/identity-cleanup/identity-cleanup.js");

const RUN = Date.now();
const T = {
  purged: "ffffffff-1265-4000-a000-000000000001",
  purgedNoOrg: "ffffffff-1265-4000-a000-000000000002",
  active: "ffffffff-1265-4000-a000-000000000003",
  cleaned: "ffffffff-1265-4000-a000-000000000004",
  deleted: "ffffffff-1265-4000-a000-000000000005",
  auditFails: "ffffffff-1265-4000-a000-000000000006",
};
const ORG = {
  purged: `org-1265-purged-${RUN}`,
  active: `org-1265-active-${RUN}`,
  cleaned: `org-1265-cleaned-${RUN}`,
  deleted: `org-1265-deleted-${RUN}`,
  auditFails: `org-1265-audit-fails-${RUN}`,
};
const ALL = Object.values(T);

async function codeOf(work: Promise<unknown>): Promise<string> {
  const err: unknown = await work.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(IdentityCleanupError);
  return (err as { code: string }).code;
}

beforeAll(async () => {
  const row = (
    id: string,
    status: string,
    zitadelOrgId: string | null,
    identityCleanupAt: Date | null = null,
  ) => ({
    id,
    name: `identity cleanup ${id.slice(-1)}`,
    slug: `identity-cleanup-${id.slice(-1)}-${RUN}`,
    status,
    zitadelOrgId,
    identityCleanupAt,
  });
  await db
    .insert(tenants)
    .values([
      row(T.purged, "purged", ORG.purged),
      row(T.purgedNoOrg, "purged", null),
      row(T.active, "active", ORG.active),
      row(T.cleaned, "purged", ORG.cleaned, new Date()),
      row(T.deleted, "deleted", ORG.deleted),
      row(T.auditFails, "purged", ORG.auditFails),
    ]);
});

beforeEach(() => {
  auditShouldFail = false;
  mockDeleteOrg.mockReset();
});

afterAll(async () => {
  await db.delete(adminAuditLog).where(inArray(adminAuditLog.tenantId, ALL));
  await db.delete(tenants).where(inArray(tenants.id, ALL));
});

describe("listOutstandingIdentityCleanups", () => {
  it("lists a purged tenant that still has its organisation, and no other", async () => {
    const ids = (await listOutstandingIdentityCleanups())
      .map((r) => r.tenantId)
      .filter((id) => ALL.includes(id));
    expect(ids.sort()).toEqual([T.purged, T.auditFails].sort());
  });
});

describe("deleteTenantIdentityOrg guards", () => {
  const input = (tenantId: string, confirmOrgId: string) => ({
    tenantId,
    confirmOrgId,
    operator: "tester",
  });

  it.each([
    [
      "a tenant that does not exist",
      "ffffffff-1265-4000-a000-0000000000ff",
      "x",
      "NOT_FOUND",
    ],
    ["an active tenant", T.active, ORG.active, "NOT_PURGED"],
    ["a tenant waiting for its purge", T.deleted, ORG.deleted, "NOT_PURGED"],
    ["a purged tenant with no organisation", T.purgedNoOrg, "x", "NO_ORG"],
    [
      "an organisation already cleaned up",
      T.cleaned,
      ORG.cleaned,
      "ALREADY_DONE",
    ],
    [
      "an organisation id that does not match",
      T.purged,
      "org-typed-wrong",
      "ORG_MISMATCH",
    ],
  ])(
    "refuses %s, and never calls Zitadel",
    async (_name, tenantId, org, code) => {
      expect(await codeOf(deleteTenantIdentityOrg(input(tenantId, org)))).toBe(
        code,
      );
      expect(mockDeleteOrg).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["an empty operator", ""],
    ["a blank operator", "   "],
    ["an operator longer than 200 characters", "x".repeat(201)],
  ])("refuses %s, and never calls Zitadel", async (_name, operator) => {
    expect(
      await codeOf(
        deleteTenantIdentityOrg({
          tenantId: T.purged,
          confirmOrgId: ORG.purged,
          operator,
        }),
      ),
    ).toBe("OPERATOR_REQUIRED");
    expect(mockDeleteOrg).not.toHaveBeenCalled();
  });

  it("records nothing when Zitadel refuses", async () => {
    mockDeleteOrg.mockResolvedValue(false);
    expect(
      await codeOf(deleteTenantIdentityOrg(input(T.purged, ORG.purged))),
    ).toBe("ZITADEL_REFUSED");
    const [row] = await db
      .select({ at: tenants.identityCleanupAt })
      .from(tenants)
      .where(eq(tenants.id, T.purged));
    expect(row?.at).toBeNull();
  });

  it("records nothing when the call to Zitadel throws", async () => {
    mockDeleteOrg.mockRejectedValue(new Error("network"));
    expect(
      await codeOf(deleteTenantIdentityOrg(input(T.purged, ORG.purged))),
    ).toBe("ZITADEL_REFUSED");
  });
});

describe("deleteTenantIdentityOrg", () => {
  it("deletes the organisation, records when, audits it, and drops it from the list", async () => {
    mockDeleteOrg.mockResolvedValue(true);

    const result = await deleteTenantIdentityOrg({
      tenantId: T.purged,
      confirmOrgId: ORG.purged,
      operator: "tester",
    });
    expect(result).toEqual({
      tenantId: T.purged,
      zitadelOrgId: ORG.purged,
      auditWritten: true,
    });
    expect(mockDeleteOrg).toHaveBeenCalledExactlyOnceWith(ORG.purged);

    const [row] = await db
      .select({ at: tenants.identityCleanupAt, org: tenants.zitadelOrgId })
      .from(tenants)
      .where(eq(tenants.id, T.purged));
    expect(row?.at).toBeInstanceOf(Date);
    expect(row?.org).toBe(ORG.purged);

    const audit = await db
      .select({
        actorId: adminAuditLog.actorId,
        metadata: adminAuditLog.metadata,
      })
      .from(adminAuditLog)
      .where(
        and(
          eq(adminAuditLog.tenantId, T.purged),
          eq(adminAuditLog.resourceType, "tenant"),
        ),
      );
    expect(audit).toHaveLength(1);
    expect(audit[0]?.actorId).toBe("operator:tester");
    expect(audit[0]?.metadata).toMatchObject({
      event: "identity_org_deleted",
      zitadelOrgId: ORG.purged,
    });

    const ids = (await listOutstandingIdentityCleanups()).map(
      (r) => r.tenantId,
    );
    expect(ids).not.toContain(T.purged);
  });

  it("keeps the deletion recorded and reports it when the audit row cannot be written", async () => {
    mockDeleteOrg.mockResolvedValue(true);
    auditShouldFail = true;

    const result = await deleteTenantIdentityOrg({
      tenantId: T.auditFails,
      confirmOrgId: ORG.auditFails,
      operator: "  tester  ",
    });
    expect(result).toEqual({
      tenantId: T.auditFails,
      zitadelOrgId: ORG.auditFails,
      auditWritten: false,
    });
    const [row] = await db
      .select({ at: tenants.identityCleanupAt })
      .from(tenants)
      .where(eq(tenants.id, T.auditFails));
    expect(row?.at).toBeInstanceOf(Date);
    const audit = await db
      .select({ id: adminAuditLog.id })
      .from(adminAuditLog)
      .where(eq(adminAuditLog.tenantId, T.auditFails));
    expect(audit).toHaveLength(0);
  });

  it("refuses a second run for the same tenant", async () => {
    expect(
      await codeOf(
        deleteTenantIdentityOrg({
          tenantId: T.purged,
          confirmOrgId: ORG.purged,
          operator: "tester",
        }),
      ),
    ).toBe("ALREADY_DONE");
  });
});
