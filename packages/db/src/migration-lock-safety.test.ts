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
      addCheckNoKeyword: "ALTER TABLE admin_audit_log ADD CHECK (a > 0);",
      addUnique: "ALTER TABLE notifications ADD UNIQUE (tenant_id, id);",
      addPrimaryKey: "ALTER TABLE outbox_events ADD PRIMARY KEY (id);",
      addForeignKey:
        "ALTER TABLE workflow_events ADD FOREIGN KEY (instance_id) REFERENCES entity_instances(id);",
      foreignKeyFromSmallTable:
        "ALTER TABLE tenants ADD CONSTRAINT fk FOREIGN KEY (x) REFERENCES entity_instances(id);",
      columnType: "ALTER TABLE entity_instances ALTER COLUMN title TYPE text;",
      setNotNull: "ALTER TABLE outbox_events ALTER COLUMN x SET NOT NULL;",
      rename: "ALTER TABLE notifications RENAME TO notifications_old;",
      enableRls: "ALTER TABLE admin_audit_log ENABLE ROW LEVEL SECURITY;",
      forceRls: "ALTER TABLE entity_instances FORCE ROW LEVEL SECURITY;",
      enableTrigger: "ALTER TABLE outbox_events DISABLE TRIGGER ALL;",
      index: "CREATE INDEX IF NOT EXISTS i ON notifications (tenant_id);",
      uniqueIndex: 'CREATE UNIQUE INDEX u ON "dead_letter_events" (id);',
      drop: "DROP INDEX IF EXISTS some_index;",
      createPolicy:
        "CREATE POLICY p ON entity_instances FOR SELECT USING (true);",
      alterPolicy: "ALTER POLICY p ON workflow_events USING (true);",
      dropPolicy: "DROP POLICY IF EXISTS p ON admin_audit_log;",
      createTrigger:
        "CREATE TRIGGER t BEFORE INSERT ON entity_instances FOR EACH ROW EXECUTE FUNCTION f();",
      dropTrigger: "DROP TRIGGER IF EXISTS t ON workflow_events;",
      lockTable: "LOCK TABLE admin_audit_log IN ACCESS EXCLUSIVE MODE;",
      truncate: "TRUNCATE TABLE notifications;",
      vacuumFull: "VACUUM FULL entity_instances;",
      cluster: "CLUSTER workflow_events USING workflow_events_pkey;",
      reindex: "REINDEX TABLE notifications;",
      updateEveryRow: "UPDATE entity_instances SET title = lower(title);",
      quotedSchema:
        'ALTER TABLE "public"."entity_instances" ADD CONSTRAINT c CHECK (true);',
      quotedOnly:
        'ALTER TABLE ONLY "workflow_events" ADD CONSTRAINT c CHECK (true);',
    };
    for (const [name, sql] of Object.entries(sqls)) {
      it(`flags ${name}`, () => {
        expect(heavyStatements(sql).length).toBeGreaterThan(0);
      });
    }

    it("sees a statement inside a block comment's neighbour but not inside the comment", () => {
      expect(
        heavyStatements(
          "/* ALTER TABLE admin_audit_log ADD CONSTRAINT x CHECK (true); */\nSELECT 1;",
        ),
      ).toEqual([]);
      expect(
        heavyStatements(
          "/* note */ ALTER TABLE admin_audit_log ADD CONSTRAINT x CHECK (true);",
        ),
      ).toHaveLength(1);
    });

    it("leaves alone a new table, an added nullable column, a small table and a grant", () => {
      for (const sql of [
        "UPDATE entity_instances SET title = 'x' WHERE id = 'y';",
        "CREATE POLICY p ON tenants FOR SELECT USING (true);",
        "TRUNCATE TABLE tenants;",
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

    it("does not count a lock timeout that comes after the statement it should guard", () => {
      const problems = lockSafetyProblems(
        `-- Locking: x.\n${heavy}\nSET LOCAL lock_timeout = '5s';`,
      );
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain("after its first strong lock");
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
