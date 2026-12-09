/**
 * ADR-029 Q2 / issue #1262: per-user erasure on the org directory, against a real database.
 *
 * org_employees mirrors an external identity's own record, so erasing the user deletes the whole
 * row. Its direct reports move one level up first, so nobody is left detached from the tree
 * (docs/specs/org-directory.md R3 and R5). Tenant purge is covered by the every-table fixture in
 * apps/worker/tests/isolation/tenant-purge-full-coverage.isolation.test.ts.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { db, tenants, orgEmployees, withTenantContext } from "@platform/db";
import { eraseUserFromTenant } from "../../src/services/user-erasure.js";

const TENANT_A = "aaaaaaaa-1262-4000-a000-000000000001";
const TENANT_B = "bbbbbbbb-1262-4000-b000-000000000002";
const MANAGER = "u-org-manager";
const EMPLOYEE = "u-org-employee";
const REPORT_ONE = "u-org-report-one";
const REPORT_TWO = "u-org-report-two";
const PARENTLESS = "u-org-parentless";
const PARENTLESS_REPORT = "u-org-parentless-report";

type Ids = Record<string, string>;
let idsA: Ids = {};
let idsB: Ids = {};

async function insertEmployee(
  tenantId: string,
  values: {
    userId: string | null;
    parentId: string | null;
    name: string;
    isRoot?: boolean;
  },
): Promise<string> {
  const [row] = await db
    .insert(orgEmployees)
    .values({ tenantId, isRoot: false, ...values })
    .returning({ id: orgEmployees.id });
  if (!row) throw new Error("insert returned no row");
  return row.id;
}

async function rowOf(
  tenantId: string,
  userId: string,
): Promise<{ id: string; parentId: string | null } | undefined> {
  const [row] = await db
    .select({ id: orgEmployees.id, parentId: orgEmployees.parentId })
    .from(orgEmployees)
    .where(
      and(eq(orgEmployees.tenantId, tenantId), eq(orgEmployees.userId, userId)),
    );
  return row;
}

async function snapshot(tenantId: string): Promise<string> {
  const rows = await db
    .select({
      id: orgEmployees.id,
      userId: orgEmployees.userId,
      parentId: orgEmployees.parentId,
    })
    .from(orgEmployees)
    .where(eq(orgEmployees.tenantId, tenantId));
  return JSON.stringify(rows.sort((x, y) => x.id.localeCompare(y.id)));
}

async function erase(tenantId: string, userId: string): Promise<void> {
  await withTenantContext(tenantId, (tx) =>
    eraseUserFromTenant(tx, tenantId, userId),
  );
}

async function seedTenant(tenantId: string): Promise<Ids> {
  await db
    .insert(tenants)
    .values({ id: tenantId, name: "#1262", slug: `org-erasure-${tenantId}` })
    .onConflictDoNothing();
  const root = await insertEmployee(tenantId, {
    userId: null,
    parentId: null,
    name: "Company",
    isRoot: true,
  });
  const manager = await insertEmployee(tenantId, {
    userId: MANAGER,
    parentId: root,
    name: "Manager",
  });
  const employee = await insertEmployee(tenantId, {
    userId: EMPLOYEE,
    parentId: manager,
    name: "Employee",
  });
  const reportOne = await insertEmployee(tenantId, {
    userId: REPORT_ONE,
    parentId: employee,
    name: "Report One",
  });
  const reportTwo = await insertEmployee(tenantId, {
    userId: REPORT_TWO,
    parentId: employee,
    name: "Report Two",
  });
  const parentless = await insertEmployee(tenantId, {
    userId: PARENTLESS,
    parentId: null,
    name: "Parentless",
  });
  const parentlessReport = await insertEmployee(tenantId, {
    userId: PARENTLESS_REPORT,
    parentId: parentless,
    name: "Parentless Report",
  });
  return {
    root,
    manager,
    employee,
    reportOne,
    reportTwo,
    parentless,
    parentlessReport,
  };
}

beforeAll(async () => {
  idsA = await seedTenant(TENANT_A);
  // The same user id in a second tenant: erasing it in tenant A must not reach this row.
  idsB = await seedTenant(TENANT_B);
});

afterAll(async () => {
  const tables = await db.execute<{ table_name: string }>(sql`
    SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables t
      ON t.table_name = c.table_name AND t.table_schema = c.table_schema
    WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id'
      AND t.table_type = 'BASE TABLE' AND c.table_name <> 'tenants'
  `);
  for (const tenantId of [TENANT_A, TENANT_B]) {
    for (let pass = 0; pass < 4; pass++) {
      for (const { table_name } of tables) {
        await db
          .execute(
            sql`DELETE FROM ${sql.identifier(table_name)} WHERE tenant_id = ${tenantId}`,
          )
          .catch(() => undefined);
      }
    }
    await db.delete(tenants).where(eq(tenants.id, tenantId));
  }
});

describe("org directory — per-user erasure (ADR-029 Q2)", () => {
  it("deletes the erased employee's row and moves the direct reports to the former manager", async () => {
    await erase(TENANT_A, EMPLOYEE);

    expect(await rowOf(TENANT_A, EMPLOYEE)).toBeUndefined();
    expect((await rowOf(TENANT_A, REPORT_ONE))?.parentId).toBe(idsA["manager"]);
    expect((await rowOf(TENANT_A, REPORT_TWO))?.parentId).toBe(idsA["manager"]);
    // The manager and the root are untouched.
    expect((await rowOf(TENANT_A, MANAGER))?.parentId).toBe(idsA["root"]);
  });

  it("moves the reports of a parentless employee to the tenant root, never leaves them detached", async () => {
    await erase(TENANT_A, PARENTLESS);

    expect(await rowOf(TENANT_A, PARENTLESS)).toBeUndefined();
    expect((await rowOf(TENANT_A, PARENTLESS_REPORT))?.parentId).toBe(
      idsA["root"],
    );
  });

  it("leaves every other employee reachable from the root", async () => {
    const rows = await db
      .select({
        id: orgEmployees.id,
        parentId: orgEmployees.parentId,
        isRoot: orgEmployees.isRoot,
      })
      .from(orgEmployees)
      .where(eq(orgEmployees.tenantId, TENANT_A));
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const row of rows) {
      let cursor = row;
      for (let hops = 0; !cursor.isRoot; hops++) {
        expect(hops).toBeLessThan(rows.length);
        expect(cursor.parentId).not.toBeNull();
        const next = byId.get(cursor.parentId ?? "");
        expect(next).toBeDefined();
        if (!next) break;
        cursor = next;
      }
    }
  });

  it("does not touch another tenant's row for the same user id", async () => {
    const other = await rowOf(TENANT_B, EMPLOYEE);
    expect(other?.id).toBe(idsB["employee"]);
    expect(other?.parentId).toBe(idsB["manager"]);
    expect((await rowOf(TENANT_B, REPORT_ONE))?.parentId).toBe(
      idsB["employee"],
    );
    expect(await rowOf(TENANT_B, PARENTLESS)).toBeDefined();
  });

  it("is idempotent, and erasing a user with no org row changes nothing", async () => {
    const before = await snapshot(TENANT_A);
    await erase(TENANT_A, EMPLOYEE);
    await erase(TENANT_A, "u-not-in-the-org-directory");
    expect(await snapshot(TENANT_A)).toBe(before);
  });
});
