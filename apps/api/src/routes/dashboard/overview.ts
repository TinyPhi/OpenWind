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
const NEEDS_ATTENTION = 5;
const RECENT_RECORDS = 8;

/**
 * A record's title: `subject`, `title` or `name`, only when the stored value is text, so a line-items table
 * that carries one of those names is never read. Needs `ei` (entity_instances) in the query. Not redacted
 * by field sensitivity (docs/specs/metric-definitions.md).
 */
const TITLE_SQL = sql.raw(`COALESCE(
  CASE WHEN jsonb_typeof(ei.fields->'subject') = 'string' THEN ei.fields->>'subject' END,
  CASE WHEN jsonb_typeof(ei.fields->'title') = 'string' THEN ei.fields->>'title' END,
  CASE WHEN jsonb_typeof(ei.fields->'name') = 'string' THEN ei.fields->>'name' END
)`);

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
           ws.sla_hours AS sla_hours,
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

/**
 * Open records past their state's SLA (docs/specs/metric-definitions.md). Hours in the state run from the
 * latest transition into the current state, or from creation when there has been none; only states with a
 * positive `sla_hours` count. Not the same as overdue, which is the due date.
 *
 * A transition is an event whose `from_state` differs from its `to_state` (a creation event has none, so it
 * counts). Comments, tags, severity changes, attachments, file downloads and field edits are stored in the
 * same table with both states equal to the current one: they must not restart the clock, or a breached
 * ticket would drop out of the figures the moment someone comments on it.
 */
function pastSlaCte(tenantId: string, nowTs: SQL): SQL {
  return sql`past_sla AS (
    SELECT s.id, s.workflow_id, s.state_label, s.state_color, s.sla_hours,
           EXTRACT(EPOCH FROM (${nowTs} - COALESCE(
             (SELECT max(we.created_at) FROM workflow_events we
               WHERE we.tenant_id = ${tenantId}
                 AND we.instance_id = s.id
                 AND we.to_state = s.current_state
                 AND we.from_state IS DISTINCT FROM we.to_state),
             s.created_at))) / 3600 AS hours_in_state
      FROM scope s
     WHERE NOT s.is_terminal AND s.sla_hours IS NOT NULL AND s.sla_hours > 0
  ), breached AS (
    SELECT * FROM past_sla WHERE hours_in_state > sla_hours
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
    pastSla: number;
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
  /**
   * One row per workflow of the tenant, by name (a workflow with no records has zeros), at most 200: past
   * that, the rows no longer add up to the headline figures. `kpis.pastSla` always counts every record.
   */
  byWorkflow: Array<{
    workflowId: string;
    name: string;
    isActive: boolean;
    total: number;
    open: number;
    closed: number;
    overdue: number;
    pastSla: number;
  }>;
  /** The newest records in scope (any state), newest first. */
  recent: Array<{
    id: string;
    title: string | null;
    workflowId: string;
    workflowName: string;
    stateLabel: string;
    stateColor: string | null;
    createdAt: string;
    assignedTo: string | null;
    assigneeName: string | null;
  }>;
  /** The open records furthest past their state's SLA, most overdue first. */
  needsAttention: Array<{
    id: string;
    title: string | null;
    workflowId: string;
    workflowName: string;
    stateLabel: string;
    stateColor: string | null;
    hoursPastSla: number;
  }>;
}

/**
 * Who is asking. "Workload by person" is for admins (owner decision on #1341, 2026-12-21): any other viewer
 * gets only their own row and the unassigned row. Left out, the figures are unrestricted.
 */
export interface OverviewViewer {
  userId: string;
  isAdmin: boolean;
}

export async function buildOverview(
  tenantId: string,
  days: number,
  workflowId: string | undefined,
  now: Date = new Date(),
  viewer?: OverviewViewer,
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

    // In the query, not after it: the LIMIT below would otherwise drop a viewer who is not among the top assignees.
    const onlyOwnRows =
      viewer && !viewer.isAdmin
        ? sql`AND (s.assigned_to = ${viewer.userId} OR s.assigned_to IS NULL)`
        : sql``;
    const workload = await rows<{
      user_id: string | null;
      name: string | null;
      count: string;
    }>(sql`WITH ${scope}
      SELECT s.assigned_to AS user_id, max(tu.display_name) AS name, count(*) AS count
        FROM scope s
        LEFT JOIN tenant_users tu
          ON tu.tenant_id = ${tenantId} AND tu.user_id = s.assigned_to
       WHERE NOT s.is_terminal ${onlyOwnRows}
       GROUP BY s.assigned_to
       ORDER BY count(*) DESC, s.assigned_to NULLS LAST
       LIMIT ${TOP_ASSIGNEES}`);

    const workflowList = await rows<{ id: string; name: string }>(sql`
      SELECT w.id, w.name FROM workflows w
       WHERE w.tenant_id = ${tenantId} AND w.is_active
       ORDER BY w.name LIMIT 50`);

    const slaTs = pastSlaCte(tenantId, nowTs);

    // The headline past-SLA figure comes from this same statement (the breached set is computed once for
    // it and for the rows), and it counts every breached record, not only those of the first 200 workflows.
    const byWorkflow = await rows<{
      workflow_id: string;
      name: string;
      is_active: boolean;
      total: string;
      open: string;
      closed: string;
      overdue: string;
      past_sla: string | null;
      past_sla_total: string;
    }>(sql`WITH ${scope}, ${slaTs},
      breach_counts AS (SELECT workflow_id, count(*) AS n FROM breached GROUP BY workflow_id)
      SELECT w.id AS workflow_id, w.name, w.is_active,
             count(s.id) AS total,
             count(s.id) FILTER (WHERE NOT s.is_terminal) AS open,
             count(s.id) FILTER (WHERE s.is_terminal) AS closed,
             count(s.id) FILTER (WHERE NOT s.is_terminal AND s.due_date < ${nowTs}) AS overdue,
             max(b.n) AS past_sla,
             (SELECT count(*) FROM breached) AS past_sla_total
        FROM workflows w
        LEFT JOIN scope s ON s.workflow_id = w.id
        LEFT JOIN breach_counts b ON b.workflow_id = w.id
       WHERE w.tenant_id = ${tenantId}
         AND (${workflowId ?? null}::uuid IS NULL OR w.id = ${workflowId ?? null}::uuid)
       GROUP BY w.id, w.name, w.is_active
       ORDER BY w.name
       LIMIT 200`);

    const needsAttention = await rows<{
      id: string;
      title: string | null;
      workflow_id: string;
      workflow_name: string;
      state_label: string;
      state_color: string | null;
      hours_past: string;
    }>(sql`WITH ${scope}, ${slaTs}
      SELECT b.id,
             ${TITLE_SQL} AS title,
             b.workflow_id, w.name AS workflow_name, b.state_label, b.state_color,
             b.hours_in_state - b.sla_hours AS hours_past
        FROM breached b
        JOIN entity_instances ei ON ei.id = b.id AND ei.tenant_id = ${tenantId}
        JOIN workflows w ON w.id = b.workflow_id AND w.tenant_id = ${tenantId}
       ORDER BY hours_past DESC, b.id
       LIMIT ${NEEDS_ATTENTION}`);

    const recent = await rows<{
      id: string;
      title: string | null;
      workflow_id: string;
      workflow_name: string;
      state_label: string;
      state_color: string | null;
      created_at: string;
      assigned_to: string | null;
      assignee_name: string | null;
    }>(sql`WITH ${scope}
      SELECT s.id,
             ${TITLE_SQL} AS title,
             s.workflow_id, w.name AS workflow_name, s.state_label, s.state_color,
             to_char(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
             s.assigned_to, tu.display_name AS assignee_name
        FROM scope s
        JOIN entity_instances ei ON ei.id = s.id AND ei.tenant_id = ${tenantId}
        JOIN workflows w ON w.id = s.workflow_id AND w.tenant_id = ${tenantId}
        LEFT JOIN tenant_users tu
          ON tu.tenant_id = ${tenantId} AND tu.user_id = s.assigned_to
       ORDER BY s.created_at DESC, s.id
       LIMIT ${RECENT_RECORDS}`);

    const avg = resolved?.avg_hours;
    return {
      days,
      workflowId: workflowId ?? null,
      workflows: workflowList,
      kpis: {
        open: n(kpi?.open),
        overdue: n(kpi?.overdue),
        pastSla: n(byWorkflow[0]?.past_sla_total),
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
      byWorkflow: byWorkflow.map((r) => ({
        workflowId: r.workflow_id,
        name: r.name,
        isActive: r.is_active,
        total: n(r.total),
        open: n(r.open),
        closed: n(r.closed),
        overdue: n(r.overdue),
        pastSla: n(r.past_sla),
      })),
      recent: recent.map((r) => ({
        id: r.id,
        title: r.title,
        workflowId: r.workflow_id,
        workflowName: r.workflow_name,
        stateLabel: r.state_label,
        stateColor: r.state_color,
        createdAt: r.created_at,
        assignedTo: r.assigned_to,
        assigneeName: r.assignee_name,
      })),
      needsAttention: needsAttention.map((r) => ({
        id: r.id,
        title: r.title,
        workflowId: r.workflow_id,
        workflowName: r.workflow_name,
        stateLabel: r.state_label,
        stateColor: r.state_color,
        hoursPastSla: Math.round(n(r.hours_past) * 10) / 10,
      })),
    };
  });
}

export const overviewHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin", "agent"),
  zValidator("query", QuerySchema),
  async (c) => {
    const { tenantId, userId, roles } = c.get("auth");
    const { days, workflowId } = c.req.valid("query");
    try {
      return c.json({
        data: await buildOverview(tenantId, days, workflowId, new Date(), {
          userId,
          isAdmin: roles.includes("admin"),
        }),
      });
    } catch (err) {
      return handleEntityError(c, err);
    }
  },
);
