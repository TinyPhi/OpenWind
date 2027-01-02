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
 * `SET LOCAL lock_timeout` stays in force for every later file in the same run (they share the
 * transaction), so a later file could fail on a busy table it never asked about; put
 * `SET LOCAL lock_timeout = DEFAULT;` after the statement to hand the default back.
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
  "event_subscription_attempts",
  "event_subscription_deliveries",
  "notification_recipients",
  "notifications",
  "outbox_events",
  "platform_admin_audit_log",
  "schedule_executions",
  "tenant_usage_daily",
  "workflow_events",
  "work_item_event_sequences",
];

/**
 * Removes `--` and block comments and string literals, so a table named in a comment or a value does
 * not count. One left-to-right pass: a comment that contains an apostrophe is consumed as a comment
 * before the apostrophe is seen, and a `--` inside a string stays part of the string.
 */
function code(sql: string): string {
  return sql.replace(/'(?:[^']|'')*'|--[^\n]*|\/\*[\s\S]*?\*\//g, (m) =>
    m.startsWith("'") ? "''" : " ",
  );
}

/** A large table's name, optionally schema-qualified, each part optionally quoted. */
const TABLE = `(?:"?public"?\\.)?"?(${LARGE_TABLES.join("|")})"?`;
const ALTER = `\\balter\\s+table\\s+(?:only\\s+)?(?:if\\s+exists\\s+)?`;

type Rule = { label: (m: RegExpMatchArray) => string; re: RegExp };

/** Statements that take a strong lock on a large table (or validate against one). */
const RULES: readonly Rule[] = [
  {
    label: (m) =>
      `ALTER TABLE ${m[1]} … ${m[2]?.toUpperCase().replace(/\s+/g, " ")}`,
    re: new RegExp(
      `${ALTER}${TABLE}\\b[^;]*?\\b(add\\s+constraint|drop\\s+constraint|add\\s+(?:primary\\s+key|foreign\\s+key|unique|check|exclude)|alter\\s+column\\b[^;]*?\\b(?:type|set\\s+not\\s+null)|rename\\b|(?:enable|disable|force|no\\s+force)\\s+(?:row\\s+level\\s+security|trigger))`,
      "gi",
    ),
  },
  {
    label: (m) => `FOREIGN KEY added on any table referencing ${m[1]}`,
    re: new RegExp(
      `${ALTER}[^;]*?\\badd\\b[^;]*?\\breferences\\s+${TABLE}\\b`,
      "gi",
    ),
  },
  {
    label: (m) => `CREATE INDEX on ${m[1]}`,
    re: new RegExp(
      `\\bcreate\\s+(?:unique\\s+)?index\\s+(?:concurrently\\s+)?(?:if\\s+not\\s+exists\\s+)?[\\w"]+\\s+on\\s+(?:only\\s+)?${TABLE}\\b`,
      "gi",
    ),
  },
  {
    label: (m) => `${m[1]?.toUpperCase()} POLICY on ${m[2]}`,
    re: new RegExp(
      `\\b(create|alter|drop)\\s+policy\\s+(?:if\\s+exists\\s+)?[\\w"]+\\s+on\\s+${TABLE}\\b`,
      "gi",
    ),
  },
  {
    label: (m) => `${m[1]?.toUpperCase()} TRIGGER on ${m[2]}`,
    re: new RegExp(
      `\\b(create|drop)\\s+(?:or\\s+replace\\s+)?(?:constraint\\s+)?trigger\\s+(?:if\\s+exists\\s+)?[\\w"]+\\s+(?:[^;]*?\\s)?on\\s+${TABLE}\\b`,
      "gi",
    ),
  },
  {
    label: (m) => `LOCK TABLE ${m[1]}`,
    re: new RegExp(`\\block\\s+table\\s+(?:only\\s+)?${TABLE}\\b`, "gi"),
  },
  {
    label: (m) => `TRUNCATE ${m[1]}`,
    re: new RegExp(
      `\\btruncate\\s+(?:table\\s+)?(?:only\\s+)?${TABLE}\\b`,
      "gi",
    ),
  },
  {
    label: (m) => `${m[1]?.toUpperCase()} ${m[2]}`,
    re: new RegExp(
      `\\b(vacuum\\s+full|cluster|reindex\\s+table)\\s+(?:only\\s+)?${TABLE}\\b`,
      "gi",
    ),
  },
];

const DROP_INDEX = /\bdrop\s+index\b/gi;
const UPDATE_LARGE = new RegExp(
  `\\bupdate\\s+(?:only\\s+)?${TABLE}\\s+set\\b[^;]*`,
  "gi",
);

export type LockFinding = {
  statement: string;
  table: string | null;
  at: number;
};

/** The strong-lock statements a migration contains on a large table (a DROP INDEX names no table). */
export function heavyStatements(sql: string): LockFinding[] {
  const stripped = code(sql);
  const found: LockFinding[] = [];
  for (const rule of RULES) {
    for (const m of stripped.matchAll(rule.re)) {
      const table =
        [...m]
          .slice(1)
          .reverse()
          .find(
            (x: string | undefined) =>
              x !== undefined && LARGE_TABLES.includes(x.replace(/"/g, "")),
          ) ?? null;
      found.push({ statement: rule.label(m), table, at: m.index });
    }
  }
  for (const m of stripped.matchAll(DROP_INDEX)) {
    found.push({ statement: "DROP INDEX", table: null, at: m.index });
  }
  // A whole-table backfill: an UPDATE of a large table with no WHERE rewrites every row under a row lock.
  for (const m of stripped.matchAll(UPDATE_LARGE)) {
    if (!/\bwhere\b/i.test(m[0])) {
      found.push({
        statement: `UPDATE of all rows of ${m[1]}`,
        table: m.at(1) ?? null,
        at: m.index,
      });
    }
  }
  return found.sort((a, b) => a.at - b.at);
}

/** What a migration is missing, as one message per problem; empty when it follows the rule. */
export function lockSafetyProblems(sql: string): string[] {
  const heavy = heavyStatements(sql);
  const first = heavy[0];
  if (first === undefined) return [];
  const stripped = code(sql);
  const problems: string[] = [];
  const list = [...new Set(heavy.map((h) => h.statement))].join("; ");
  const timeout = /\bset\s+local\s+lock_timeout\b/i.exec(stripped);
  if (timeout === null) {
    problems.push(
      `takes a strong lock (${list}) but has no SET LOCAL lock_timeout before it`,
    );
  } else if (timeout.index > first.at) {
    problems.push(
      `sets lock_timeout after its first strong lock (${first.statement}), where it has no effect: move it above`,
    );
  }
  if (!/^\s*--\s*locking:/im.test(sql)) {
    problems.push(
      `takes a strong lock (${list}) but has no "-- Locking:" comment saying which table, which lock, how long and why that is acceptable`,
    );
  }
  return problems;
}
