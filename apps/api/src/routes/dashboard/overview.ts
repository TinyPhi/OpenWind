import { z } from "zod";
import { sql, type SQL } from "drizzle-orm";
import { requireAuth, requireRole } from "@platform/auth";
import { withTenantContext } from "@platform/db";
import { zValidator } from "../../lib/validator.js";
import { handleEntityError } from "../../lib/handle-entity-error.js";
import { factory } from "./factory.js";
import { cachedOverview } from "./overview-cache.js";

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
/** Workflows listed in the filter and in the per-workflow table; past this, the later names are left out. */
export const OVERVIEW_MAX_WORKFLOWS = 200;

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

/**
 * Records per state. With one workflow selected the scope is that workflow, so the bars are its states, one
 * each by state name, even if two states share a label. With none selected the same state of different
 * workflows is one bar when the label and the colour match, so the same label in two colours is two bars.
 */
function byStateCte(workflowId: string | undefined): SQL {
  if (workflowId !== undefined) {
    return sql`SELECT min(state_label) AS label, min(state_color) AS color, bool_or(is_terminal) AS is_terminal,
               count(*) AS count,
               row_number() OVER (ORDER BY min(sort_order), current_state) AS ord
          FROM scope
         GROUP BY current_state`;
  }
  return sql`SELECT state_label AS label, state_color AS color, bool_or(is_terminal) AS is_terminal,
               count(*) AS count,
               row_number() OVER (ORDER BY min(sort_order), state_label) AS ord
          FROM scope
         GROUP BY state_label, state_color`;
}

/** The records in scope, with their state's terminal flag. Shared by every query below. */
function scopeCte(tenantId: string, workflowId: string | undefined): SQL {
  return sql`scope AS MATERIALIZED (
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
  // One grouped pass over the transitions of the open SLA records, not a subquery per record: on 200,000
  // records the subquery took 6 s, this about 1 s, and the same records are breached.
  return sql`sla_scope AS (
    SELECT s.* FROM scope s
     WHERE NOT s.is_terminal AND s.sla_hours IS NOT NULL AND s.sla_hours > 0
  ), entered AS (
    SELECT we.instance_id, we.to_state, max(we.created_at) AS entered_at
      FROM workflow_events we
     WHERE we.tenant_id = ${tenantId}
       AND we.from_state IS DISTINCT FROM we.to_state
       AND we.instance_id IN (SELECT id FROM sla_scope)
     GROUP BY we.instance_id, we.to_state
  ), past_sla AS (
    SELECT s.id, s.workflow_id, s.state_label, s.state_color, s.sla_hours,
           EXTRACT(EPOCH FROM (${nowTs} - COALESCE(e.entered_at, s.created_at))) / 3600 AS hours_in_state
      FROM sla_scope s
      LEFT JOIN entered e ON e.instance_id = s.id AND e.to_state = s.current_state
  ), breached AS MATERIALIZED (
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

/** What the one statement in buildOverview returns: counts arrive as JSON numbers, a few as text. */
type Num = number | string;
interface RawOverview {
  kpi: { open: Num; overdue: Num; created_now: Num; created_prev: Num };
  resolved: {
    resolved_now: Num;
    resolved_prev: Num;
    avg_hours: Num | null;
  };
  pastSlaTotal: Num;
  series: Array<{ day: string; created: Num; resolved: Num }>;
  byState: Array<{
    label: string;
    color: string | null;
    is_terminal: boolean;
    count: Num;
  }>;
  bySeverity: Array<{ severity: string; count: Num }>;
  aging: Array<{ bucket: string; count: Num }>;
  workload: Array<{ user_id: string | null; name: string | null; count: Num }>;
  workflows: Array<{ id: string; name: string }>;
  byWorkflow: Array<{
    workflow_id: string;
    name: string;
    is_active: boolean;
    total: Num;
    open: Num;
    closed: Num;
    overdue: Num;
    past_sla: Num | null;
  }>;
  needsAttention: Array<{
    id: string;
    title: string | null;
    workflow_id: string;
    workflow_name: string;
    state_label: string;
    state_color: string | null;
    hours_past: Num;
  }>;
  recent: Array<{
    id: string;
    title: string | null;
    workflow_id: string;
    workflow_name: string;
    state_label: string;
    state_color: string | null;
    created_at: string;
    assigned_to: string | null;
    assignee_name: string | null;
  }>;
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

  // In the query, not after it: the top-assignees limit would otherwise drop a viewer who is not among them.
  const onlyOwnRows =
    viewer && !viewer.isAdmin
      ? sql`AND (s.assigned_to = ${viewer.userId} OR s.assigned_to IS NULL)`
      : sql``;

  return withTenantContext(tenantId, async (tx) => {
    // One statement, not one per section: the records in scope and the breached set are each built once (the
    // sections used to rebuild them eight times, 10 s on 200,000 records). Every section comes back as JSON,
    // with its own `ord` where the order matters, so the mapping below is the same as when they were separate.
    const result =
      await tx.execute(sql`WITH ${scope}, ${pastSlaCte(tenantId, nowTs)}, ${resolutionsCte(tenantId, previousSince)},
      q_kpi AS (
        SELECT
          count(*) FILTER (WHERE NOT is_terminal) AS open,
          count(*) FILTER (WHERE NOT is_terminal AND due_date < ${nowTs}) AS overdue,
          count(*) FILTER (WHERE created_at >= ${sinceTs}) AS created_now,
          count(*) FILTER (WHERE created_at >= ${previousTs} AND created_at < ${sinceTs}) AS created_prev
        FROM scope
      ), q_resolved AS (
        SELECT
          count(*) FILTER (WHERE resolved_at >= ${sinceTs}) AS resolved_now,
          count(*) FILTER (WHERE resolved_at < ${sinceTs}) AS resolved_prev,
          avg(EXTRACT(EPOCH FROM (resolved_at - opened_at)) / 3600)
            FILTER (WHERE resolved_at >= ${sinceTs}) AS avg_hours
        FROM resolutions
      ), q_days AS (
        SELECT d AS start
          FROM generate_series(
            date_trunc('day', ${nowTs}::timestamptz AT TIME ZONE 'UTC') - ((${days}::int - 1) * interval '1 day'),
            date_trunc('day', ${nowTs}::timestamptz AT TIME ZONE 'UTC'),
            interval '1 day') AS d
      ), q_created_per_day AS (
        SELECT (created_at AT TIME ZONE 'UTC')::date AS day, count(*) AS n
          FROM scope
         WHERE created_at >= ${sinceTs}
         GROUP BY 1
      ), q_resolved_per_day AS (
        SELECT (resolved_at AT TIME ZONE 'UTC')::date AS day, count(*) AS n
          FROM resolutions WHERE resolved_at >= ${sinceTs} GROUP BY 1
      ), q_series AS (
        SELECT to_char(q_days.start, 'YYYY-MM-DD') AS day,
               COALESCE(c.n, 0) AS created,
               COALESCE(r.n, 0) AS resolved,
               q_days.start AS ord
          FROM q_days
          LEFT JOIN q_created_per_day c ON c.day = q_days.start::date
          LEFT JOIN q_resolved_per_day r ON r.day = q_days.start::date
      ), q_by_state AS (
        ${byStateCte(workflowId)}
      ), q_by_severity AS (
        SELECT COALESCE(severity, 'unset') AS severity, count(*) AS count
          FROM scope WHERE NOT is_terminal
         GROUP BY 1
      ), q_aging AS (
        SELECT CASE
                 WHEN ${nowTs} - created_at < interval '1 day' THEN 'under_1d'
                 WHEN ${nowTs} - created_at < interval '3 days' THEN '1_to_3d'
                 WHEN ${nowTs} - created_at < interval '7 days' THEN '3_to_7d'
                 WHEN ${nowTs} - created_at < interval '14 days' THEN '7_to_14d'
                 ELSE 'over_14d' END AS bucket,
               count(*) AS count
          FROM scope WHERE NOT is_terminal
         GROUP BY 1
      ), q_workload AS (
        SELECT * FROM (
          SELECT s.assigned_to AS user_id, max(tu.display_name) AS name, count(*) AS count,
                 row_number() OVER (ORDER BY count(*) DESC, s.assigned_to NULLS LAST) AS ord
            FROM scope s
            LEFT JOIN tenant_users tu
              ON tu.tenant_id = ${tenantId} AND tu.user_id = s.assigned_to
           WHERE NOT s.is_terminal ${onlyOwnRows}
           GROUP BY s.assigned_to
        ) t WHERE ord <= ${TOP_ASSIGNEES}
      ), q_workflow_list AS (
        SELECT * FROM (
          SELECT w.id, w.name, row_number() OVER (ORDER BY w.name, w.id) AS ord
            FROM workflows w
           WHERE w.tenant_id = ${tenantId} AND w.is_active
        ) t WHERE ord <= ${OVERVIEW_MAX_WORKFLOWS}
      ), q_breach_counts AS (
        SELECT workflow_id, count(*) AS n FROM breached GROUP BY workflow_id
      ), q_scope_per_workflow AS (
        SELECT workflow_id,
               count(*) AS total,
               count(*) FILTER (WHERE NOT is_terminal) AS open,
               count(*) FILTER (WHERE is_terminal) AS closed,
               count(*) FILTER (WHERE NOT is_terminal AND due_date < ${nowTs}) AS overdue
          FROM scope GROUP BY workflow_id
      ), q_by_workflow AS (
        SELECT * FROM (
          SELECT w.id AS workflow_id, w.name, w.is_active,
                 COALESCE(s.total, 0) AS total,
                 COALESCE(s.open, 0) AS open,
                 COALESCE(s.closed, 0) AS closed,
                 COALESCE(s.overdue, 0) AS overdue,
                 b.n AS past_sla,
                 row_number() OVER (ORDER BY w.name, w.id) AS ord
            FROM workflows w
            LEFT JOIN q_scope_per_workflow s ON s.workflow_id = w.id
            LEFT JOIN q_breach_counts b ON b.workflow_id = w.id
           WHERE w.tenant_id = ${tenantId}
             AND (${workflowId ?? null}::uuid IS NULL OR w.id = ${workflowId ?? null}::uuid)
        ) t WHERE ord <= ${OVERVIEW_MAX_WORKFLOWS}
      ), q_needs_attention AS (
        SELECT * FROM (
          SELECT b.id,
                 ${TITLE_SQL} AS title,
                 b.workflow_id, w.name AS workflow_name, b.state_label, b.state_color,
                 b.hours_in_state - b.sla_hours AS hours_past,
                 row_number() OVER (ORDER BY b.hours_in_state - b.sla_hours DESC, b.id) AS ord
            FROM (
              SELECT * FROM breached
               ORDER BY hours_in_state - sla_hours DESC, id
               LIMIT ${NEEDS_ATTENTION}
            ) b
            JOIN entity_instances ei ON ei.id = b.id AND ei.tenant_id = ${tenantId}
            JOIN workflows w ON w.id = b.workflow_id AND w.tenant_id = ${tenantId}
        ) t
      ), q_recent AS (
        SELECT * FROM (
          SELECT s.id,
                 ${TITLE_SQL} AS title,
                 s.workflow_id, w.name AS workflow_name, s.state_label, s.state_color,
                 to_char(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
                 s.assigned_to, tu.display_name AS assignee_name,
                 row_number() OVER (ORDER BY s.created_at DESC, s.id) AS ord
            FROM (
              SELECT * FROM scope
               ORDER BY created_at DESC, id
               LIMIT ${RECENT_RECORDS}
            ) s
            JOIN entity_instances ei ON ei.id = s.id AND ei.tenant_id = ${tenantId}
            JOIN workflows w ON w.id = s.workflow_id AND w.tenant_id = ${tenantId}
            LEFT JOIN tenant_users tu
              ON tu.tenant_id = ${tenantId} AND tu.user_id = s.assigned_to
        ) t
      )
      SELECT jsonb_build_object(
        'kpi', (SELECT to_jsonb(q_kpi) FROM q_kpi),
        'resolved', (SELECT to_jsonb(q_resolved) FROM q_resolved),
        'series', (SELECT COALESCE(jsonb_agg(to_jsonb(x) - 'ord' ORDER BY x.ord), '[]'::jsonb) FROM q_series x),
        'byState', (SELECT COALESCE(jsonb_agg(to_jsonb(x) - 'ord' ORDER BY x.ord), '[]'::jsonb) FROM q_by_state x),
        'bySeverity', (SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.severity), '[]'::jsonb) FROM q_by_severity x),
        'aging', (SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM q_aging x),
        'workload', (SELECT COALESCE(jsonb_agg(to_jsonb(x) - 'ord' ORDER BY x.ord), '[]'::jsonb) FROM q_workload x),
        'workflows', (SELECT COALESCE(jsonb_agg(to_jsonb(x) - 'ord' ORDER BY x.ord), '[]'::jsonb) FROM q_workflow_list x),
        'byWorkflow', (SELECT COALESCE(jsonb_agg(to_jsonb(x) - 'ord' ORDER BY x.ord), '[]'::jsonb) FROM q_by_workflow x),
        'pastSlaTotal', (SELECT count(*) FROM breached),
        'needsAttention', (SELECT COALESCE(jsonb_agg(to_jsonb(x) - 'ord' ORDER BY x.ord), '[]'::jsonb) FROM q_needs_attention x),
        'recent', (SELECT COALESCE(jsonb_agg(to_jsonb(x) - 'ord' ORDER BY x.ord), '[]'::jsonb) FROM q_recent x)
      ) AS data`);
    // execute() types a row as a loose record; the statement above states the shape of `data`.
    const data = ([...result][0] as unknown as { data: RawOverview }).data;
    const { kpi, resolved } = data;

    const avg = resolved.avg_hours;
    return {
      days,
      workflowId: workflowId ?? null,
      workflows: data.workflows,
      kpis: {
        open: n(kpi.open),
        overdue: n(kpi.overdue),
        pastSla: n(data.pastSlaTotal),
        created: {
          current: n(kpi.created_now),
          previous: n(kpi.created_prev),
        },
        resolved: {
          current: n(resolved.resolved_now),
          previous: n(resolved.resolved_prev),
        },
        avgResolutionHours: avg === null ? null : Math.round(n(avg) * 10) / 10,
      },
      series: data.series.map((r) => ({
        day: r.day,
        created: n(r.created),
        resolved: n(r.resolved),
      })),
      byState: data.byState.map((r) => ({
        label: r.label,
        color: r.color,
        isTerminal: r.is_terminal,
        count: n(r.count),
      })),
      bySeverity: data.bySeverity.map((r) => ({
        severity: r.severity,
        count: n(r.count),
      })),
      aging: OVERVIEW_AGING_BUCKETS.map((bucket) => ({
        bucket,
        count: n(data.aging.find((r) => r.bucket === bucket)?.count),
      })),
      workload: data.workload.map((r) => ({
        userId: r.user_id,
        name: r.name,
        count: n(r.count),
      })),
      byWorkflow: data.byWorkflow.map((r) => ({
        workflowId: r.workflow_id,
        name: r.name,
        isActive: r.is_active,
        total: n(r.total),
        open: n(r.open),
        closed: n(r.closed),
        overdue: n(r.overdue),
        pastSla: n(r.past_sla),
      })),
      recent: data.recent.map((r) => ({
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
      needsAttention: data.needsAttention.map((r) => ({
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
      // Who sees which workload rows decides the answer, so the viewer is part of the cache key: all admins
      // share one entry, and every other viewer has their own.
      const viewer = { userId, isAdmin: roles.includes("admin") };
      const data = await cachedOverview(
        {
          tenantId,
          days,
          workflowId,
          audience: viewer.isAdmin ? "admin" : `user:${userId}`,
        },
        () => buildOverview(tenantId, days, workflowId, new Date(), viewer),
      );
      return c.json({ data });
    } catch (err) {
      return handleEntityError(c, err);
    }
  },
);
