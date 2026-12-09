/**
 * The lock rule for migrations (issue #1311, from the reviews of #1218 and #1234).
 *
 * The runner applies every pending migration in one transaction, so a statement that takes a strong
 * lock on a table keeps it until the whole run commits, and Postgres queues every later query on
 * that table behind the waiting statement. Two incidents showed the cost: a CHECK rewrite on
 * `admin_audit_log` scanned and locked the whole table (0172), and a `DROP INDEX` can wait behind a
 * long-running query while every write queues behind it (0173). `CREATE INDEX CONCURRENTLY` and
 * `NOT VALID` then `VALIDATE` do not help here: neither can be split into its own transaction by this
 * runner.
 *
 * So a migration that takes such a lock on a large table must say so and must not wait for it:
 *   - `SET LOCAL lock_timeout = '<n>s';` before the statement, so a blocked lock fails the migration
 *     quickly instead of queueing every write, and
 *   - a `-- Locking:` comment naming the table, the lock, how long it is held and why that is
 *     acceptable.
 *
 * Applies to migrations numbered above `LAST_UNCHECKED_MIGRATION`; earlier ones are applied and not edited.
 */

export const LAST_UNCHECKED_MIGRATION = 176;

/** Tables that grow with use, where a scan or a queued lock is felt. A new large table is added here. */
export const LARGE_TABLES: readonly string[] = [
  "admin_audit_log",
  "admin_audit_log_daily_rollup",
  "automation_executions",
  "connector_delivery_attempts",
  "dead_letter_events",
  "entity_instances",
  "notification_recipients",
  "notifications",
  "outbox_events",
  "platform_admin_audit_log",
  "schedule_executions",
  "tenant_usage_daily",
  "workflow_events",
];

/**
 * Removes `--` comments and string literals, so a table named in a comment or a value does not
 * count. One left-to-right pass: a comment that contains an apostrophe is consumed as a comment
 * before the apostrophe is seen, and a `--` inside a string stays part of the string.
 */
function code(sql: string): string {
  return sql.replace(/'(?:[^']|'')*'|--[^\n]*/g, (m) =>
    m.startsWith("'") ? "''" : "",
  );
}

const TABLE = `(?:public\\.)?"?(${LARGE_TABLES.join("|")})"?`;
const ALTER_HEAVY = new RegExp(
  `\\balter\\s+table\\s+(?:only\\s+)?(?:if\\s+exists\\s+)?${TABLE}\\b[^;]*?\\b(add\\s+constraint|drop\\s+constraint|alter\\s+column\\b[^;]*?\\b(?:type|set\\s+not\\s+null))`,
  "gi",
);
const CREATE_INDEX = new RegExp(
  `\\bcreate\\s+(?:unique\\s+)?index\\s+(?:concurrently\\s+)?(?:if\\s+not\\s+exists\\s+)?[\\w"]+\\s+on\\s+(?:only\\s+)?${TABLE}\\b`,
  "gi",
);
const DROP_INDEX = /\bdrop\s+index\b/gi;

export type LockFinding = { statement: string; table: string | null };

/** The strong-lock statements a migration contains on a large table (a DROP INDEX names no table). */
export function heavyStatements(sql: string): LockFinding[] {
  const stripped = code(sql);
  const found: LockFinding[] = [];
  for (const m of stripped.matchAll(ALTER_HEAVY)) {
    found.push({
      statement: `ALTER TABLE ${m[1]} … ${m[2]?.toUpperCase().replace(/\s+/g, " ")}`,
      table: m[1] ?? null,
    });
  }
  for (const m of stripped.matchAll(CREATE_INDEX)) {
    found.push({ statement: `CREATE INDEX on ${m[1]}`, table: m[1] ?? null });
  }
  for (const _ of stripped.matchAll(DROP_INDEX)) {
    found.push({ statement: "DROP INDEX", table: null });
  }
  return found;
}

/** What a migration is missing, as one message per problem; empty when it follows the rule. */
export function lockSafetyProblems(sql: string): string[] {
  const heavy = heavyStatements(sql);
  if (heavy.length === 0) return [];
  const problems: string[] = [];
  const list = [...new Set(heavy.map((h) => h.statement))].join("; ");
  if (!/\bset\s+local\s+lock_timeout\b/i.test(code(sql))) {
    problems.push(
      `takes a strong lock (${list}) but has no SET LOCAL lock_timeout before it`,
    );
  }
  if (!/^\s*--\s*locking:/im.test(sql)) {
    problems.push(
      `takes a strong lock (${list}) but has no "-- Locking:" comment saying which table, which lock, how long and why that is acceptable`,
    );
  }
  return problems;
}
