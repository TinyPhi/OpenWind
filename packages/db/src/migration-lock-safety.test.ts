import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  LARGE_TABLES,
  LAST_UNCHECKED_MIGRATION,
  heavyStatements,
  lockSafetyProblems,
} from "./migration-lock-safety.js";

const migrations = join(__dirname, "../migrations");
const files = readdirSync(migrations)
  .filter((f) => /^\d{4}_.*\.sql$/.test(f))
  .sort();

describe("the lock rule for migrations (#1311)", () => {
  it("every migration after the last unchecked one that locks a large table says so and sets a lock timeout", () => {
    const problems: string[] = [];
    for (const file of files) {
      if (Number(file.slice(0, 4)) <= LAST_UNCHECKED_MIGRATION) continue;
      for (const p of lockSafetyProblems(
        readFileSync(join(migrations, file), "utf8"),
      )) {
        problems.push(`${file}: ${p}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("would have flagged the two migrations that caused the incidents", () => {
    const incident = (prefix: string): string =>
      readFileSync(
        join(migrations, files.find((f) => f.startsWith(prefix)) ?? ""),
        "utf8",
      );
    // 0172 dropped and re-added a CHECK on admin_audit_log; 0173 dropped an index on it (#1218, #1234).
    expect(lockSafetyProblems(incident("0172_")).length).toBeGreaterThan(0);
    expect(lockSafetyProblems(incident("0173_")).length).toBeGreaterThan(0);
  });

  it("names every large table that actually exists", () => {
    // A rename or a typo in the list would silently stop the check from seeing that table.
    const all = files
      .map((f) => readFileSync(join(migrations, f), "utf8"))
      .join("\n");
    for (const table of LARGE_TABLES) {
      expect(all, table).toMatch(
        new RegExp(
          `create\\s+table\\s+(?:if\\s+not\\s+exists\\s+)?(?:public\\.)?"?${table}"?\\b`,
          "i",
        ),
      );
    }
  });

  describe("what counts as a strong lock", () => {
    const sqls = {
      checkRewrite:
        "ALTER TABLE admin_audit_log DROP CONSTRAINT x, ADD CONSTRAINT y CHECK (a > 0);",
      addConstraint:
        "alter table public.workflow_events add constraint c check (true);",
      columnType: "ALTER TABLE entity_instances ALTER COLUMN title TYPE text;",
      setNotNull: "ALTER TABLE outbox_events ALTER COLUMN x SET NOT NULL;",
      index: "CREATE INDEX IF NOT EXISTS i ON notifications (tenant_id);",
      uniqueIndex: 'CREATE UNIQUE INDEX u ON "dead_letter_events" (id);',
      drop: "DROP INDEX IF EXISTS some_index;",
    };
    for (const [name, sql] of Object.entries(sqls)) {
      it(`flags ${name}`, () => {
        expect(heavyStatements(sql).length).toBeGreaterThan(0);
      });
    }

    it("leaves alone a new table, an added nullable column, a small table and a grant", () => {
      for (const sql of [
        "CREATE TABLE new_thing (id uuid);",
        "ALTER TABLE workflow_events ADD COLUMN note text;",
        "ALTER TABLE tenants ADD CONSTRAINT c CHECK (true);",
        "CREATE INDEX i ON tenants (id);",
        "GRANT SELECT ON admin_audit_log TO app_user;",
      ]) {
        expect(heavyStatements(sql), sql).toEqual([]);
      }
    });

    it("is not thrown off by an apostrophe in a comment before the statement", () => {
      expect(
        heavyStatements(
          "-- the check can't scan, it's a rewrite\nALTER TABLE admin_audit_log ADD CONSTRAINT c CHECK (true);",
        ),
      ).toHaveLength(1);
    });

    it("ignores a table named in a comment or a string", () => {
      expect(
        heavyStatements(
          "-- ALTER TABLE admin_audit_log ADD CONSTRAINT x CHECK (true);\nSELECT 'ALTER TABLE admin_audit_log DROP CONSTRAINT y';",
        ),
      ).toEqual([]);
    });
  });

  describe("what satisfies the rule", () => {
    const heavy = "ALTER TABLE admin_audit_log ADD CONSTRAINT c CHECK (true);";

    it("needs both a lock timeout and a Locking comment", () => {
      expect(lockSafetyProblems(heavy)).toHaveLength(2);
      expect(
        lockSafetyProblems(`SET LOCAL lock_timeout = '5s';\n${heavy}`),
      ).toHaveLength(1);
      expect(
        lockSafetyProblems(
          `-- Locking: admin_audit_log, ACCESS EXCLUSIVE, about 2 s on 10M rows.\n${heavy}`,
        ),
      ).toHaveLength(1);
    });

    it("passes with both", () => {
      expect(
        lockSafetyProblems(
          `-- Locking: admin_audit_log, ACCESS EXCLUSIVE, about 2 s on 10M rows.\nSET LOCAL lock_timeout = '5s';\n${heavy}`,
        ),
      ).toEqual([]);
    });

    it("does not count a lock timeout that is only in a comment", () => {
      expect(
        lockSafetyProblems(
          `-- Locking: x.\n-- SET LOCAL lock_timeout = '5s';\n${heavy}`,
        ),
      ).toHaveLength(1);
    });
  });
});
