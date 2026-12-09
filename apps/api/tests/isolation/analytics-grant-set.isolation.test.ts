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

/**
 * #1311 (#1291 G1): the checks above read the role's own ACL entries. Four ways a privilege can still
 * reach it unseen, closed here by asking Postgres what the role can actually do, which resolves
 * PUBLIC and inherited grants: a grant to PUBLIC, a grant to a role the analytics role is a member of,
 * EXECUTE on a SECURITY DEFINER function, and anything outside the public schema.
 */

/** SECURITY DEFINER functions the reporting role may call: Superset's login and its audit write. */
const ALLOWED_DEFINER_FUNCTIONS = [
  "public.record_reporting_audit(p_tenant_id uuid, p_actor_id text, p_action text, p_metadata jsonb)",
  "public.reporting_bound_tenant()",
  "public.tenant_for_org(p_org_id text)",
];

const RELATION_KINDS = sql`ARRAY['r','p','v','m','f']`;
const NOT_SYSTEM_SCHEMA = sql`n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'`;

async function rows<T extends Record<string, unknown>>(
  query: ReturnType<typeof sql>,
): Promise<T[]> {
  return [...(await db.execute<T>(query))];
}

describe("analytics_user can do nothing more than documented, whatever route the privilege takes (#1311)", () => {
  it("can read exactly the documented columns, counting PUBLIC and inherited grants", async () => {
    const effective = await rows<{ k: string }>(sql`
      SELECT c.relname || '.' || a.attname AS k
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid
      WHERE ${NOT_SYSTEM_SCHEMA}
        AND c.relkind = ANY(${RELATION_KINDS})
        AND a.attnum > 0 AND NOT a.attisdropped
        AND has_column_privilege('analytics_user', c.oid, a.attnum, 'SELECT')
      ORDER BY 1
    `);
    const everyColumn = await rows<{ rel: string; col: string }>(sql`
      SELECT c.relname AS rel, a.attname AS col
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid
      WHERE n.nspname = 'public' AND c.relkind = ANY(${RELATION_KINDS})
        AND a.attnum > 0 AND NOT a.attisdropped
    `);
    const documented = new Set<string>();
    for (const [relation, columns] of Object.entries(DOCUMENTED)) {
      if (columns === "*") {
        for (const r of everyColumn.filter((x) => x.rel === relation)) {
          documented.add(`${relation}.${r.col}`);
        }
      } else {
        for (const col of columns) documented.add(`${relation}.${col}`);
      }
    }
    const got = effective.map((r) => r.k);
    expect(got.filter((k) => !documented.has(k))).toEqual([]);
    expect([...documented].filter((k) => !got.includes(k))).toEqual([]);
  });

  it("can write, truncate, reference or trigger nothing, on any relation or column or sequence", async () => {
    const tablePrivs = await rows<{ rel: string; priv: string }>(sql`
      SELECT n.nspname || '.' || c.relname AS rel, p.priv
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN unnest(ARRAY['INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p(priv)
      WHERE ${NOT_SYSTEM_SCHEMA} AND c.relkind = ANY(${RELATION_KINDS})
        AND has_table_privilege('analytics_user', c.oid, p.priv)
    `);
    const columnPrivs = await rows<{ rel: string; priv: string }>(sql`
      SELECT n.nspname || '.' || c.relname || '.' || a.attname AS rel, p.priv
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid
      CROSS JOIN unnest(ARRAY['INSERT','UPDATE','REFERENCES']) AS p(priv)
      WHERE ${NOT_SYSTEM_SCHEMA} AND c.relkind = ANY(${RELATION_KINDS})
        AND a.attnum > 0 AND NOT a.attisdropped
        AND has_column_privilege('analytics_user', c.oid, a.attnum, p.priv)
    `);
    const sequencePrivs = await rows<{ rel: string; priv: string }>(sql`
      SELECT n.nspname || '.' || c.relname AS rel, p.priv
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN unnest(ARRAY['USAGE','SELECT','UPDATE']) AS p(priv)
      WHERE ${NOT_SYSTEM_SCHEMA} AND c.relkind = 'S'
        AND has_sequence_privilege('analytics_user', c.oid, p.priv)
    `);
    expect([...tablePrivs, ...columnPrivs, ...sequencePrivs]).toEqual([]);
  });

  it("is a member of no role, and has no superuser, row-security bypass or creation attribute", async () => {
    const [flags] = await rows<{
      rolsuper: boolean;
      rolbypassrls: boolean;
      rolcreaterole: boolean;
      rolcreatedb: boolean;
      rolreplication: boolean;
    }>(sql`
      SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication
      FROM pg_roles WHERE rolname = 'analytics_user'
    `);
    expect(flags).toEqual({
      rolsuper: false,
      rolbypassrls: false,
      rolcreaterole: false,
      rolcreatedb: false,
      rolreplication: false,
    });
    const memberships = await rows<{ rolname: string }>(sql`
      SELECT r.rolname
      FROM pg_auth_members m
      JOIN pg_roles r ON r.oid = m.roleid
      JOIN pg_roles u ON u.oid = m.member
      WHERE u.rolname = 'analytics_user'
    `);
    expect(memberships).toEqual([]);
  });

  it("can use only the public schema, and create objects in none", async () => {
    const schemas = await rows<{
      nspname: string;
      usage: boolean;
      create: boolean;
    }>(sql`
      SELECT n.nspname,
             has_schema_privilege('analytics_user', n.oid, 'USAGE') AS usage,
             has_schema_privilege('analytics_user', n.oid, 'CREATE') AS "create"
      FROM pg_namespace n WHERE ${NOT_SYSTEM_SCHEMA}
    `);
    expect(schemas.filter((s) => s.create).map((s) => s.nspname)).toEqual([]);
    expect(schemas.filter((s) => s.usage).map((s) => s.nspname)).toEqual([
      "public",
    ]);
  });

  it("can run only the documented SECURITY DEFINER functions, which can return any row", async () => {
    const callable = await rows<{ f: string }>(sql`
      SELECT n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS f
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE p.prosecdef AND ${NOT_SYSTEM_SCHEMA}
        AND has_function_privilege('analytics_user', p.oid, 'EXECUTE')
      ORDER BY 1
    `);
    expect(callable.map((r) => r.f)).toEqual(ALLOWED_DEFINER_FUNCTIONS);
  });

  it("is named by no default privilege, and no default privilege reaches PUBLIC on tables or sequences", async () => {
    const defaults = await rows<{ objtype: string; grantee: string }>(sql`
      SELECT d.defaclobjtype AS objtype,
             CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE r.rolname END AS grantee
      FROM pg_default_acl d
      CROSS JOIN LATERAL aclexplode(d.defaclacl) a
      LEFT JOIN pg_roles r ON r.oid = a.grantee
      WHERE (a.grantee = 0 AND d.defaclobjtype IN ('r', 'S'))
         OR r.rolname = 'analytics_user'
    `);
    expect(defaults).toEqual([]);
  });
});
