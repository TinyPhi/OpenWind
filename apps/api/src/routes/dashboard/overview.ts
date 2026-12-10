import { z } from "zod";
import { sql, type SQL } from "drizzle-orm";
import { requireAuth, requireRole } from "@platform/auth";
import { withTenantContext } from "@platform/db";
import { zValidator } from "../../lib/validator.js";
import { handleEntityError } from "../../lib/handle-entity-error.js";
import { factory } from "./factory.js";

/**
 * GET /dashboard/overview -- the staff overview (docs/specs/overview-dashboard.md): one tenant-wide
 * picture of the work, for the people who run it (admin and agent), with every number computed here
 * so the page never downloads records to count them.
 *
 * "Open" means the record's current state is not a terminal state of its workflow. A "resolution" is a
 * transition into a terminal state. Records with no workflow are not tickets and are left out. Days are
 * UTC days.
 *
 * Raw SQL on purpose (db-conventions allows it for hot paths with a reason): these are aggregates with
 * FILTER, a generated day series and a join on state names, which the query builder cannot express
 * without pulling rows into the process. Every query filters on `tenant_id` explicitly and runs under
 * withTenantContext, so row-level security is the second layer.
 */

export const OVERVIEW_DAYS = [7, 14, 30, 90] as const;
const TOP_ASSIGNEES = 8;

const QuerySchema = z.object({
  days: z.coerce
    .number()
    .int()
    .refine((n) => (OVERVIEW_DAYS as readonly number[]).includes(n), {
      message: "days must be 7, 14, 30 or 90",
    })
    .default(30),
  workflowId: z.guid().optional(),
});

export const OVERVIEW_AGING_BUCKETS = [
  "under_1d",
  "1_to_3d",
  "3_to_7d",
  "7_to_14d",
  "over_14d",
] as const;

function n(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** The records in scope, with their state's terminal flag. Shared by every query below. */
function scopeCte(tenantId: string, workflowId: string | undefined): SQL {
  return sql`scope AS (
    SELECT ei.id, ei.created_at, ei.due_date, ei.assigned_to, ei.severity, ei.workflow_id,
           ei.current_state,
           COALESCE(ws.is_terminal, false) AS is_terminal,
           COALESCE(ws.label, ei.current_state) AS state_label,
           ws.color AS state_color,
           COALESCE(ws.sort_order, 0) AS sort_order
      FROM entity_instances ei
      LEFT JOIN workflow_states ws
        ON ws.tenant_id = ei.tenant_id
       AND ws.workflow_id = ei.workflow_id
       AND ws.name = ei.current_state
     WHERE ei.tenant_id = ${tenantId}
       AND ei.deleted_at IS NULL
       AND ei.workflow_id IS NOT NULL
       AND (${workflowId ?? null}::uuid IS NULL OR ei.workflow_id = ${workflowId ?? null}::uuid)
  )`;
}

/** Transitions into a terminal state of a record in scope: one row per resolution. */
function resolutionsCte(tenantId: string, since: Date): SQL {
  return sql`resolutions AS (
    SELECT we.created_at AS resolved_at, s.created_at AS opened_at
      FROM workflow_events we
      JOIN scope s ON s.id = we.instance_id
      JOIN workflow_states ts
        ON ts.tenant_id = we.tenant_id
       AND ts.workflow_id = we.workflow_id
       AND ts.name = we.to_state
       AND ts.is_terminal
     WHERE we.tenant_id = ${tenantId}
       AND we.from_state IS DISTINCT FROM we.to_state
       AND we.created_at >= ${since.toISOString()}::timestamptz
  )`;
}

export interface OverviewData {
  days: number;
  workflowId: string | null;
  workflows: Array<{ id: string; name: string }>;
  kpis: {
    open: number;
    overdue: number;
    created: { current: number; previous: number };
    resolved: { current: number; previous: number };
    avgResolutionHours: number | null;
  };
  series: Array<{ day: string; created: number; resolved: number }>;
  byState: Array<{
    label: string;
    color: string | null;
    isTerminal: boolean;
    count: number;
  }>;
  bySeverity: Array<{ severity: string; count: number }>;
  aging: Array<{
    bucket: (typeof OVERVIEW_AGING_BUCKETS)[number];
    count: number;
  }>;
  workload: Array<{
    userId: string | null;
    name: string | null;
    count: number;
  }>;
}

export async function buildOverview(
  tenantId: string,
  days: number,
  workflowId: string | undefined,
  now: Date = new Date(),
): Promise<OverviewData> {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const since = new Date(now.getTime() - days * DAY_MS);
  const previousSince = new Date(now.getTime() - 2 * days * DAY_MS);
  const scope = scopeCte(tenantId, workflowId);
  // The driver takes timestamps as text in a raw template, so they are sent as ISO strings and cast.
  const nowTs = sql`${now.toISOString()}::timestamptz`;
  const sinceTs = sql`${since.toISOString()}::timestamptz`;
  const previousTs = sql`${previousSince.toISOString()}::timestamptz`;

  return withTenantContext(tenantId, async (tx) => {
    const rows = async <T extends Record<string, unknown>>(
      query: SQL,
    ): Promise<T[]> => {
      const result = await tx.execute(query);
      // execute() types a row as a loose record; each caller below states the columns its query selects.
      return [...result] as unknown as T[];
    };

    const [kpi] = await rows<{
      open: string;
      overdue: string;
      created_now: string;
      created_prev: string;
    }>(sql`WITH ${scope}
      SELECT
        count(*) FILTER (WHERE NOT is_terminal) AS open,
        count(*) FILTER (WHERE NOT is_terminal AND due_date < ${nowTs}) AS overdue,
        count(*) FILTER (WHERE created_at >= ${sinceTs}) AS created_now,
        count(*) FILTER (WHERE created_at >= ${previousTs} AND created_at < ${sinceTs}) AS created_prev
      FROM scope`);

    const [resolved] = await rows<{
      resolved_now: string;
      resolved_prev: string;
      avg_hours: string | null;
    }>(sql`WITH ${scope}, ${resolutionsCte(tenantId, previousSince)}
      SELECT
        count(*) FILTER (WHERE resolved_at >= ${sinceTs}) AS resolved_now,
        count(*) FILTER (WHERE resolved_at < ${sinceTs}) AS resolved_prev,
        avg(EXTRACT(EPOCH FROM (resolved_at - opened_at)) / 3600)
          FILTER (WHERE resolved_at >= ${sinceTs}) AS avg_hours
      FROM resolutions`);

    const series = await rows<{
      day: string;
      created: string;
      resolved: string;
    }>(sql`WITH ${scope}, ${resolutionsCte(tenantId, since)},
      days AS (
        SELECT d AS start
          FROM generate_series(
            date_trunc('day', ${nowTs}::timestamptz AT TIME ZONE 'UTC') - ((${days}::int - 1) * interval '1 day'),
            date_trunc('day', ${nowTs}::timestamptz AT TIME ZONE 'UTC'),
            interval '1 day') AS d
      )
      , created_per_day AS (
        SELECT (created_at AT TIME ZONE 'UTC')::date AS day, count(*) AS n
          FROM scope
         WHERE created_at >= ${sinceTs}
         GROUP BY 1
      ), resolved_per_day AS (
        SELECT (resolved_at AT TIME ZONE 'UTC')::date AS day, count(*) AS n
          FROM resolutions GROUP BY 1
      )
      SELECT to_char(days.start, 'YYYY-MM-DD') AS day,
             COALESCE(c.n, 0) AS created,
             COALESCE(r.n, 0) AS resolved
        FROM days
        LEFT JOIN created_per_day c ON c.day = days.start::date
        LEFT JOIN resolved_per_day r ON r.day = days.start::date
       ORDER BY days.start`);

    const byState = await rows<{
      label: string;
      color: string | null;
      is_terminal: boolean;
      count: string;
    }>(sql`WITH ${scope}
      SELECT state_label AS label, state_color AS color, bool_or(is_terminal) AS is_terminal,
             count(*) AS count
        FROM scope
       GROUP BY state_label, state_color
       ORDER BY min(sort_order), state_label`);

    const bySeverity = await rows<{
      severity: string;
      count: string;
    }>(sql`WITH ${scope}
      SELECT COALESCE(severity, 'unset') AS severity, count(*) AS count
        FROM scope WHERE NOT is_terminal
       GROUP BY 1`);

    const aging = await rows<{
      bucket: string;
      count: string;
    }>(sql`WITH ${scope}
      SELECT CASE
               WHEN ${nowTs} - created_at < interval '1 day' THEN 'under_1d'
               WHEN ${nowTs} - created_at < interval '3 days' THEN '1_to_3d'
               WHEN ${nowTs} - created_at < interval '7 days' THEN '3_to_7d'
               WHEN ${nowTs} - created_at < interval '14 days' THEN '7_to_14d'
               ELSE 'over_14d' END AS bucket,
             count(*) AS count
        FROM scope WHERE NOT is_terminal
       GROUP BY 1`);

    const workload = await rows<{
      user_id: string | null;
      name: string | null;
      count: string;
    }>(sql`WITH ${scope}
      SELECT s.assigned_to AS user_id, max(tu.display_name) AS name, count(*) AS count
        FROM scope s
        LEFT JOIN tenant_users tu
          ON tu.tenant_id = ${tenantId} AND tu.user_id = s.assigned_to
       WHERE NOT s.is_terminal
       GROUP BY s.assigned_to
       ORDER BY count(*) DESC, s.assigned_to NULLS LAST
       LIMIT ${TOP_ASSIGNEES}`);

    const workflowList = await rows<{ id: string; name: string }>(sql`
      SELECT w.id, w.name FROM workflows w
       WHERE w.tenant_id = ${tenantId} AND w.is_active
       ORDER BY w.name LIMIT 50`);

    const avg = resolved?.avg_hours;
    return {
      days,
      workflowId: workflowId ?? null,
      workflows: workflowList,
      kpis: {
        open: n(kpi?.open),
        overdue: n(kpi?.overdue),
        created: {
          current: n(kpi?.created_now),
          previous: n(kpi?.created_prev),
        },
        resolved: {
          current: n(resolved?.resolved_now),
          previous: n(resolved?.resolved_prev),
        },
        avgResolutionHours:
          avg === null || avg === undefined
            ? null
            : Math.round(n(avg) * 10) / 10,
      },
      series: series.map((r) => ({
        day: r.day,
        created: n(r.created),
        resolved: n(r.resolved),
      })),
      byState: byState.map((r) => ({
        label: r.label,
        color: r.color,
        isTerminal: r.is_terminal,
        count: n(r.count),
      })),
      bySeverity: bySeverity.map((r) => ({
        severity: r.severity,
        count: n(r.count),
      })),
      aging: OVERVIEW_AGING_BUCKETS.map((bucket) => ({
        bucket,
        count: n(aging.find((r) => r.bucket === bucket)?.count),
      })),
      workload: workload.map((r) => ({
        userId: r.user_id,
        name: r.name,
        count: n(r.count),
      })),
    };
  });
}

export const overviewHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin", "agent"),
  zValidator("query", QuerySchema),
  async (c) => {
    const { tenantId } = c.get("auth");
    const { days, workflowId } = c.req.valid("query");
    try {
      return c.json({ data: await buildOverview(tenantId, days, workflowId) });
    } catch (err) {
      return handleEntityError(c, err);
    }
  },
);
