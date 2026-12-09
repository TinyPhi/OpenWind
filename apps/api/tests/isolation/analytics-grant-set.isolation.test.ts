/**
 * #1257 (ADR-001 Amendment 1, ADR-019): the reporting role's whole data surface, pinned.
 *
 * `analytics_user` reads through its own connection, outside every handler, so a grant added to it
 * by a migration changes what Superset can read and nothing else in the test suite would notice.
 * Migration 0113 withdrew every grant outside the seven relations below, and thirteen older
 * migrations still carry `-- analytics: included(...)` annotations for tables the role cannot read,
 * so those annotations do not describe live access. This test does.
 *
 * It reads every privilege the role holds on any relation or column straight from the catalog and
 * compares it with the list below. A new grant, a wider privilege or an extra column fails it.
 *
 * To change what the role can read: edit the migration and THIS LIST in the same pull request,
 * and review the new surface against ADR-001 Amendment 1 and docs/specs/reporting-metadata-masking-repair.md
 * (no payload column, no email address, no search vector).
 *
 * Real Postgres. Needs the migrated schema (the role is created by the migrations).
 */
import { describe, it, expect } from "vitest";
import { sql } from "drizzle-orm";
import { db } from "@platform/db";

/** relation -> "*" for a table-level SELECT, or the exact columns granted SELECT. */
const DOCUMENTED: Readonly<Record<string, "*" | readonly string[]>> = {
  entity_types: "*",
  reporting_instances: "*",
  workflow_states: "*",
  workflows: "*",
  entity_instances: [
    "assigned_to",
    "created_at",
    "created_by",
    "current_state",
    "deleted_at",
    "due_date",
    "entity_type_id",
    "id",
    "reporting_department",
    "reporting_priority",
    "reporting_title",
    "tenant_id",
    "updated_at",
    "workflow_id",
  ],
  tenant_users: ["display_name", "tenant_id", "user_id"],
  workflow_events: [
    "actor_id",
    "comment",
    "created_at",
    "event_type",
    "from_state",
    "id",
    "idempotency_key",
    "instance_id",
    "tenant_id",
    "to_state",
    "triggered_by",
    "workflow_id",
  ],
};

interface Grant {
  relation: string;
  privilege: string;
  column: string;
}

async function liveGrants(): Promise<Grant[]> {
  const rows = await db.execute<{
    relation: string;
    privilege: string;
    col: string;
  }>(sql`
    SELECT c.relname AS relation, a.privilege_type AS privilege, '' AS col
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL aclexplode(c.relacl) a
    JOIN pg_roles r ON r.oid = a.grantee
    WHERE r.rolname = 'analytics_user' AND n.nspname = 'public'
    UNION ALL
    SELECT c.relname, a.privilege_type, att.attname
    FROM pg_attribute att
    JOIN pg_class c ON c.oid = att.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL aclexplode(att.attacl) a
    JOIN pg_roles r ON r.oid = a.grantee
    WHERE r.rolname = 'analytics_user' AND n.nspname = 'public'
      AND NOT att.attisdropped
  `);
  return rows.map((r) => ({
    relation: r.relation,
    privilege: r.privilege,
    column: r.col,
  }));
}

function documentedGrants(): Grant[] {
  return Object.entries(DOCUMENTED).flatMap(([relation, columns]) =>
    columns === "*"
      ? [{ relation, privilege: "SELECT", column: "" }]
      : columns.map((column) => ({ relation, privilege: "SELECT", column })),
  );
}

const key = (g: Grant): string => `${g.relation}|${g.privilege}|${g.column}`;

describe("analytics_user holds exactly the documented grants (#1257)", () => {
  it("has the role, so the comparison below is not vacuous", async () => {
    const rows = await db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM pg_roles WHERE rolname = 'analytics_user'`,
    );
    expect(rows[0]?.n).toBe(1);
  });

  it("holds no privilege that the documented list does not name", async () => {
    const documented = new Set(documentedGrants().map(key));
    const extra = (await liveGrants())
      .map(key)
      .filter((k) => !documented.has(k));
    expect(extra).toEqual([]);
  });

  it("holds every privilege the documented list names", async () => {
    const live = new Set((await liveGrants()).map(key));
    const missing = documentedGrants()
      .map(key)
      .filter((k) => !live.has(k));
    expect(missing).toEqual([]);
  });

  it("only ever reads: SELECT is the one privilege in the list", () => {
    expect(new Set(documentedGrants().map((g) => g.privilege))).toEqual(
      new Set(["SELECT"]),
    );
  });

  it("lists seven relations, as ADR-001 Amendment 1 records", () => {
    expect(Object.keys(DOCUMENTED)).toHaveLength(7);
  });

  it("names no payload, search or e-mail column", () => {
    const forbidden = new Set(["fields", "search_vector", "metadata", "email"]);
    const named = Object.values(DOCUMENTED)
      .filter((c): c is readonly string[] => c !== "*")
      .flat();
    expect(named.filter((c) => forbidden.has(c))).toEqual([]);
  });
});
