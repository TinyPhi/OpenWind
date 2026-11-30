// This is a standalone CLI script -- direct process.env access is intentional
// (it cannot use @platform/config, which requires every app env var; this needs only DATABASE_URL).
/* eslint-disable no-restricted-syntax */

/**
 * Operator script: lists the active and paused schedule rules that SCHEDULE_MIN_INTERVAL_MINUTES would thin.
 * Run it before upgrading to a build with the floor (ADR-017 addendum 2026-11-30, Decision A2,
 * condition C1), against the application's database:
 *
 *   DATABASE_URL=postgres://... pnpm --filter @platform/scheduler rules:below-floor [--floor 60]
 *
 * `--floor` defaults to SCHEDULE_MIN_INTERVAL_MINUTES if that is set, else to the product default,
 * 60. Read-only. It reads across tenants the way the scheduler tick does, as the BYPASSRLS
 * `schedule_sweeper` role, so it needs no tenant context and no superuser. Exit code is 0 whether or
 * not it finds any: a list is information, not a failure.
 */

import postgres from "postgres";
import { findRulesBelowFloor, parseFloorArgs } from "./rules-below-floor.js";

interface RuleRow {
  tenant_id: string;
  id: string;
  name: string;
  cron_expr: string;
  timezone: string;
}

async function main(): Promise<void> {
  const url = process.env["DATABASE_URL"];
  if (!url) throw new Error("DATABASE_URL is required");
  const floor = parseFloorArgs(
    process.argv.slice(2),
    process.env["SCHEDULE_MIN_INTERVAL_MINUTES"],
  );

  const client = postgres(url, { max: 1, prepare: false });
  try {
    const rows = await client.begin(async (tx) => {
      await tx`SET LOCAL ROLE schedule_sweeper`;
      return tx<RuleRow[]>`
        SELECT tenant_id, id, name, cron_expr, timezone
        FROM schedule_rules
        WHERE status IN ('active', 'paused') AND deleted_at IS NULL
        ORDER BY tenant_id, name
      `;
    });
    const rules = rows.map((r) => ({
      tenantId: r.tenant_id,
      id: r.id,
      name: r.name,
      cronExpr: r.cron_expr,
      timezone: r.timezone,
    }));

    const below = findRulesBelowFloor(rules, floor);
    process.stdout.write(
      `${rules.length} active or paused schedule rule(s); floor ${floor} minute(s); ${below.length} would be thinned or are unparseable\n`,
    );
    for (const r of below) {
      process.stdout.write(
        [
          r.tenantId,
          r.id,
          JSON.stringify(r.name),
          JSON.stringify(r.cronExpr),
          r.timezone,
          r.reason === "below"
            ? `closest gap ${r.closestGapMinutes} min`
            : "UNPARSEABLE",
        ].join("\t") + "\n",
      );
    }
  } finally {
    await client.end();
  }
}

main()
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    // 42501: insufficient_privilege. SET ROLE schedule_sweeper needs the connecting user to be a
    // member of it (migration 0107 grants it to app_user, the application's own user).
    const denied = (err as { code?: string } | null)?.code === "42501";
    process.stderr.write(
      denied
        ? "permission denied: DATABASE_URL's user must be a member of the schedule_sweeper role (the application's app_user is); use the application's DATABASE_URL\n"
        : `${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
  });
