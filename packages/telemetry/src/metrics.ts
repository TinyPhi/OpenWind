import { metrics } from "@opentelemetry/api";
import { Queue } from "./bullmq.js";
import {
  getRedis,
  readSupersetSelfcheck,
  readSupersetSweptAt,
  readSupersetUnreconciledCount,
  readSupersetUnreconciledEntries,
} from "@platform/redis";
import { env } from "@platform/config";
import { logger } from "@platform/logger";
import { prometheusExporter } from "./instrumentation.js";
import { PrometheusSerializer } from "@opentelemetry/exporter-prometheus";
import { SCHEDULE_DURATION_BUCKETS_MS } from "./schedule-duration-buckets.js";
import {
  NOTIFICATION_DISPATCH_BUCKETS_SECONDS,
  ONCALL_RESOLUTION_BUCKETS_SECONDS,
} from "./oncall-duration-buckets.js";

const meter = metrics.getMeter("openwind-metrics");

// 1. HTTP Request Latency (Histogram)
export const httpRequestDuration = meter.createHistogram(
  "http_request_duration_seconds",
  {
    description: "HTTP request duration in seconds",
  },
);

// 2. HTTP Requests Total (Counter)
export const httpRequestsTotal = meter.createCounter("http_requests_total", {
  description: "Total number of HTTP requests",
});

// 2b. Outbound Delivery Attempts Total (ADR-010 OQ-5, event-subscriptions Q-1)
export const outboundDeliveryAttemptsTotal = meter.createCounter(
  "outbound_delivery_attempts_total",
  {
    description:
      "Total outbound delivery attempts across automation_webhook, connector_outbound, and event_subscription (no tenant label)",
  },
);

// 3. Queue Depths (Observable Gauge)
const queueNames = [
  "automation",
  "sla",
  "av-scan",
  "file-cleanup",
  "tenant-purge",
  "export",
  "notify",
  "ticket-alerts",
  "due-date",
  "due-date-approaching",
  "notify-outbound",
  "connector-outbound",
  "connector-inbound",
  "connector-poll",
  "event-subscription",
  "mention-resolution",
  "superset-erasure",
  "superset-erasure-reconcile",
];

// Cache Queue instances to avoid re-creating them on every scrape
const queueCache = new Map<string, Queue>();

function getQueue(name: string): Queue {
  let q = queueCache.get(name);
  if (!q) {
    q = new Queue(name, { connection: getRedis() });
    queueCache.set(name, q);
  }
  return q;
}

const queueDepthGauge = meter.createObservableGauge("bullmq_queue_depth", {
  description: "BullMQ queue depths",
});

queueDepthGauge.addCallback(async (observableResult) => {
  for (const name of queueNames) {
    try {
      const q = getQueue(name);
      const counts = await q.getJobCounts();

      observableResult.observe(counts.active ?? 0, {
        queue_name: name,
        status: "active",
      });
      observableResult.observe(counts.waiting ?? 0, {
        queue_name: name,
        status: "waiting",
      });
      observableResult.observe(counts.delayed ?? 0, {
        queue_name: name,
        status: "delayed",
      });
      observableResult.observe(counts.failed ?? 0, {
        queue_name: name,
        status: "failed",
      });
    } catch {
      // Don't crash metric collection if one queue fails
    }
  }
});

const degradedTenantsGauge = meter.createObservableGauge(
  "billing_degraded_tenants",
  {
    description: "Number of currently degraded tenants by reason",
  },
);

degradedTenantsGauge.addCallback(async (observableResult) => {
  try {
    const redis = getRedis();
    const keys = await redis.keys("degraded:*");

    let apiCallsCount = 0;
    let storageCount = 0;
    let aiTokensCount = 0;

    for (const key of keys) {
      const members = await redis.smembers(key);
      if (members.includes("api_calls")) apiCallsCount++;
      if (members.includes("storage")) storageCount++;
      if (members.includes("ai_tokens")) aiTokensCount++;
    }

    observableResult.observe(apiCallsCount, { reason: "api_calls" });
    observableResult.observe(storageCount, { reason: "storage" });
    observableResult.observe(aiTokensCount, { reason: "ai_tokens" });
  } catch {
    // Ignore redis/telemetry errors during scrape callbacks
  }
});

const tenantUsageGauge = meter.createObservableGauge("billing_tenant_usage", {
  description: "Daily usage counters per tenant",
});

tenantUsageGauge.addCallback(async (observableResult) => {
  try {
    const redis = getRedis();
    const todayStr = new Date().toISOString().split("T")[0];
    const keys = await redis.keys("usage:*:*:*");

    for (const key of keys) {
      const parts = key.split(":");
      if (parts.length === 4) {
        const [, tenantId, dateStr, metricName] = parts;
        if (dateStr === todayStr && tenantId && metricName) {
          const valStr = await redis.get(key);
          if (valStr) {
            const value = parseInt(valStr, 10);
            if (!isNaN(value)) {
              observableResult.observe(value, {
                tenant_id: tenantId,
                metric: metricName,
              });
            }
          }
        }
      }
    }
  } catch {
    // Ignore redis/telemetry errors during scrape callbacks
  }
});

// docs/specs/oncall-routing.md T39-T41 — on-call routing observability.
// openwind_oncall_resolutions_total is incremented directly by
// packages/automation-engine/src/actions/resolve-oncall.ts at each outcome.
export const oncallResolutionsTotal = meter.createCounter(
  "openwind_oncall_resolutions_total",
  {
    description:
      "Outcomes of resolve_oncall action executions, by outcome and assigned tier",
  },
);

// docs/specs/oncall-routing.md T27-T31/T39 — severity-based notification
// dispatch observability. Incremented directly by
// packages/automation-engine/src/actions/dispatch-severity-notification.ts:
// one increment per (channel, outcome) pair per action execution, so a
// partial-failure run (one channel ok, one channel_failed) reports both.
export const notificationDispatchTotal = meter.createCounter(
  "openwind_notification_dispatch_total",
  {
    description:
      "Per-channel outcomes of dispatch_severity_notification action executions",
  },
);

// docs/oncall-routing-design.md §9.3 -- duration histograms and the policy
// match counter. Seconds, so the bucket boundaries are explicit (see
// oncall-duration-buckets.ts). The resolution histogram is labelled by
// `outcome` to match openwind_oncall_resolutions_total (the design says
// `result`); tenant is not a label.
export const oncallResolutionDurationSeconds = meter.createHistogram(
  "openwind_oncall_resolution_duration_seconds",
  {
    description:
      "Time for a resolve_oncall action to reach an outcome, in seconds, by outcome",
    advice: { explicitBucketBoundaries: ONCALL_RESOLUTION_BUCKETS_SECONDS },
  },
);
export const notificationDispatchDurationSeconds = meter.createHistogram(
  "openwind_notification_dispatch_duration_seconds",
  {
    description:
      "Time to dispatch one channel of a dispatch_severity_notification action, in seconds, by channel",
    advice: { explicitBucketBoundaries: NOTIFICATION_DISPATCH_BUCKETS_SECONDS },
  },
);
export const notificationPolicyMatchTotal = meter.createCounter(
  "openwind_notification_policy_match_total",
  {
    description:
      "Where in the specificity chain a dispatch_severity_notification policy match landed (matched_at)",
  },
);

// Coverage-gap gauge: resolve-oncall.ts maintains a per-tenant Redis SET of
// team ids currently in a coverage-gap state (oncall.no_schedule, including
// R8b's exhausted-cascade case) — added when a gap is detected, removed on
// the next successful auto-assign for that team. Same idiom as
// billing_degraded_tenants/billing_tenant_usage above (scrape-time
// redis.keys() scan — the redis.keys() perf fix tracked in issue #4 covers
// all of these together, not just this one).
const oncallCoverageGapGauge = meter.createObservableGauge(
  "openwind_oncall_coverage_gap_teams",
  {
    description:
      "Number of teams currently in an on-call coverage gap, per tenant",
  },
);

oncallCoverageGapGauge.addCallback(async (observableResult) => {
  try {
    const redis = getRedis();
    const keys = await redis.keys("oncall:coverage_gap:*");
    for (const key of keys) {
      const tenantId = key.split(":")[2];
      if (!tenantId) continue;
      const count = await redis.scard(key);
      observableResult.observe(count, { tenant_id: tenantId });
    }
  } catch {
    // Ignore redis/telemetry errors during scrape callbacks
  }
});

// Zitadel machine-key expiry (docs/deployment-hardening.md, "Zitadel machine-key rotation").
// apps/worker/src/zitadel-key-expiry.ts leaves its latest result under this one key; reading it
// at scrape time keeps an alert possible even when the expiring key is the one email depends on.
const ZITADEL_KEY_EXPIRY_REPORT_KEY = "ops:zitadel-key-expiry:report";

const ZITADEL_KEY_NAMES = new Set([
  "management",
  "provisioning",
  "notification",
]);
const ZITADEL_KEY_STATUS_RE =
  /^(ok|warn_(30|14|7|3|1)|expired|long_lived|never_expires|missing|unknown)$/;

interface ZitadelKeyReport {
  checkedAt: number;
  rows: { name: string; status: string; expiresAt: string | null }[];
}

// Only well-formed rows count: a stray value in Redis must not invent label values.
async function readZitadelKeyReport(): Promise<ZitadelKeyReport | null> {
  const raw = await getRedis().get(ZITADEL_KEY_EXPIRY_REPORT_KEY);
  if (!raw) return null;
  // JSON.parse returns any; the shape is untrusted Redis content, so every field is
  // type-checked below before use.
  const parsed = JSON.parse(raw) as {
    checkedAt?: unknown;
    rows?: { name?: unknown; status?: unknown; expiresAt?: unknown }[];
  };
  const checkedAt =
    typeof parsed.checkedAt === "string" ? Date.parse(parsed.checkedAt) : NaN;
  if (Number.isNaN(checkedAt)) return null;
  const rows = (parsed.rows ?? []).flatMap((r) =>
    typeof r.name === "string" &&
    ZITADEL_KEY_NAMES.has(r.name) &&
    typeof r.status === "string" &&
    ZITADEL_KEY_STATUS_RE.test(r.status)
      ? [
          {
            name: r.name,
            status: r.status,
            expiresAt: typeof r.expiresAt === "string" ? r.expiresAt : null,
          },
        ]
      : [],
  );
  return { checkedAt, rows };
}

const zitadelKeyDaysGauge = meter.createObservableGauge(
  "openwind_zitadel_key_days_remaining",
  {
    description:
      "Days until each configured Zitadel machine key expires, computed at scrape time (absent when it never expires or could not be checked)",
  },
);

zitadelKeyDaysGauge.addCallback(async (observableResult) => {
  try {
    const report = await readZitadelKeyReport();
    for (const row of report?.rows ?? []) {
      const expiresAt = row.expiresAt ? Date.parse(row.expiresAt) : NaN;
      if (Number.isNaN(expiresAt)) continue;
      observableResult.observe((expiresAt - Date.now()) / 86_400_000, {
        key: row.name,
      });
    }
  } catch {
    // Ignore redis/telemetry errors during scrape callbacks
  }
});

const zitadelKeyStatusGauge = meter.createObservableGauge(
  "openwind_zitadel_key_status",
  {
    description:
      "1 for each configured Zitadel machine key's current status (ok, warn_N, expired, long_lived, never_expires, missing, unknown)",
  },
);

zitadelKeyStatusGauge.addCallback(async (observableResult) => {
  try {
    const report = await readZitadelKeyReport();
    for (const row of report?.rows ?? []) {
      observableResult.observe(1, { key: row.name, status: row.status });
    }
  } catch {
    // Ignore redis/telemetry errors during scrape callbacks
  }
});

// Alert when this grows past ~36 h: the daily check has stopped, so the two gauges above are
// no longer being refreshed (the report itself expires after 3 days).
const zitadelKeyCheckAgeGauge = meter.createObservableGauge(
  "openwind_zitadel_key_check_age_seconds",
  { description: "Seconds since the last Zitadel machine-key expiry check" },
);

zitadelKeyCheckAgeGauge.addCallback(async (observableResult) => {
  try {
    const report = await readZitadelKeyReport();
    if (report) {
      observableResult.observe((Date.now() - report.checkedAt) / 1000);
    }
  } catch {
    // Ignore redis/telemetry errors during scrape callbacks
  }
});

const serializer = new PrometheusSerializer();

/** Retrieves current metrics in Prometheus exposition format. */
export async function getSerializedMetrics(): Promise<string> {
  if (!env.TELEMETRY_ENABLED || !prometheusExporter) {
    return "# Telemetry is disabled\n";
  }
  try {
    const collectionResult = await prometheusExporter.collect();
    return serializer.serialize(collectionResult.resourceMetrics);
  } catch {
    return "# Metrics not bound yet\n";
  }
}

// docs/specs/temporal-scheduler.md T9-T14 — scheduler-tick observability,
// incremented directly by apps/worker/src/schedule-tick-worker.ts.
export const scheduleTickTotal = meter.createCounter(
  "openwind_schedule_tick_total",
  {
    description:
      "Outcomes of the temporal scheduler tick (completed vs. failed)",
  },
);
export const scheduleExecutionTotal = meter.createCounter(
  "openwind_schedule_execution_total",
  {
    description:
      "Outcomes of individual schedule_rule fires (success/failed, with error_code)",
  },
);
// ADR-017 addendum 2026-11-30, condition C1: every time the minimum fire interval held a schedule rule
// back, so thinning is never silent. path="live": the tick pushed a rule's next fire later than its
// cron would have; path="catch_up": missed fires dropped to keep a catch-up window at the floor (one
// per step that skipped slots). No tenant or rule label (cardinality); the warning log has the ids.
// `floor_minutes` must stay config-derived (SCHEDULE_MIN_INTERVAL_MINUTES): never a per-tenant or per-rule
// value, or this counter's cardinality stops being bounded by the deployment's one setting.
export const scheduleFiresThinnedTotal = meter.createCounter(
  "openwind_schedule_fires_thinned_total",
  {
    description:
      "Times the schedule minimum fire interval held a rule back (live) or dropped missed fires (catch_up)",
  },
);
export const scheduleCatchUpTotal = meter.createCounter(
  "openwind_schedule_catch_up_total",
  {
    description:
      "Catch-up fires executed vs. skipped on an overdue schedule_rule",
  },
);

// docs/temporal-scheduler-design.md §9.4 -- the duration SLO alerts read these.
// Milliseconds, with the unit in the name rather than a unit option, matching
// how this file registers http_request_duration_seconds. Execution duration is
// labelled by status only: tenant and rule ids stay out of labels so the
// series count stays bounded (each label value multiplies every bucket).
export const scheduleTickDurationMs = meter.createHistogram(
  "openwind_schedule_tick_duration_ms",
  {
    description: "Wall-clock time of one temporal scheduler tick, in ms",
    advice: { explicitBucketBoundaries: SCHEDULE_DURATION_BUCKETS_MS },
  },
);
export const scheduleExecutionDurationMs = meter.createHistogram(
  "openwind_schedule_execution_duration_ms",
  {
    description:
      "Time to fire one schedule_rule (create the ticket and record it), in ms",
    advice: { explicitBucketBoundaries: SCHEDULE_DURATION_BUCKETS_MS },
  },
);

// ADR-017 addendum 2026-11-30, revisit trigger 1 (#1205): schedule_executions is never swept, so
// its size is what says when to revisit that. apps/worker/src/schedule-executions-size.ts leaves
// the latest measurement under this key every hour; reading it at scrape time puts the series on
// the API and the worker alike. A process that starts after the key has expired (6 hours)
// exposes nothing. A running one keeps the last value it exposed, which cannot hide a crossed
// limit because the table only grows, so the measurement time is exposed as well: it is what
// shows that the check has stopped.
const SCHEDULE_EXECUTIONS_SIZE_REPORT_KEY =
  "ops:schedule-executions-size:report";
// A persistent fault is logged, but not on every scrape.
const SCHEDULE_EXECUTIONS_WARN_EVERY_MS = 10 * 60 * 1000;
let scheduleExecutionsLastWarnAt = 0;

interface ScheduleExecutionsSizeReport {
  measuredAtSeconds: number;
  bytes: number;
  rows: number | null;
}

// The shape is untrusted Redis content, so each field is type-checked before it becomes a sample;
// a report that does not pass throws, and the callback logs it.
async function readScheduleExecutionsSize(): Promise<ScheduleExecutionsSizeReport | null> {
  const raw = await getRedis().get(SCHEDULE_EXECUTIONS_SIZE_REPORT_KEY);
  if (!raw) return null;
  const parsed = JSON.parse(raw) as {
    measuredAt?: unknown;
    bytes?: unknown;
    rows?: unknown;
  };
  const measuredAt =
    typeof parsed.measuredAt === "string" ? Date.parse(parsed.measuredAt) : NaN;
  const count = (v: unknown): v is number =>
    typeof v === "number" && Number.isFinite(v) && v >= 0;
  const { bytes, rows } = parsed;
  if (
    Number.isNaN(measuredAt) ||
    !count(bytes) ||
    (rows !== null && !count(rows))
  ) {
    throw new Error("the stored report is not a valid size measurement");
  }
  return { measuredAtSeconds: measuredAt / 1000, bytes, rows };
}

const scheduleExecutionsBytesGauge = meter.createObservableGauge(
  "openwind_schedule_executions_bytes",
  {
    description:
      "Total size of the schedule_executions table with its indexes, in bytes (pg_total_relation_size)",
  },
);

const scheduleExecutionsRowsGauge = meter.createObservableGauge(
  "openwind_schedule_executions_rows",
  {
    description:
      "Estimated number of rows in schedule_executions (the planner's reltuples; absent until Postgres has analyzed the table)",
  },
);

const scheduleExecutionsMeasuredGauge = meter.createObservableGauge(
  "openwind_schedule_executions_measured_timestamp_seconds",
  {
    description:
      "Unix time at which the schedule_executions size was last measured by the worker",
  },
);

meter.addBatchObservableCallback(
  async (observableResult) => {
    try {
      const report = await readScheduleExecutionsSize();
      if (!report) return;
      observableResult.observe(
        scheduleExecutionsMeasuredGauge,
        report.measuredAtSeconds,
      );
      observableResult.observe(scheduleExecutionsBytesGauge, report.bytes);
      if (report.rows !== null) {
        observableResult.observe(scheduleExecutionsRowsGauge, report.rows);
      }
    } catch (err) {
      // A scrape never fails on this, but a Redis outage or a corrupt report must not be silent.
      const now = Date.now();
      if (
        now - scheduleExecutionsLastWarnAt >=
        SCHEDULE_EXECUTIONS_WARN_EVERY_MS
      ) {
        scheduleExecutionsLastWarnAt = now;
        logger.warn(
          { err: String(err) },
          "schedule_executions size gauges: could not read the stored measurement",
        );
      }
    }
  },
  [
    scheduleExecutionsBytesGauge,
    scheduleExecutionsRowsGauge,
    scheduleExecutionsMeasuredGauge,
  ],
);

// docs/specs/user-erasure-anonymization.md §B7 — a failed recordResolvedMention
// leaves a mention unrecorded, so a later erasure scrubs that comment
// incompletely. Deliberately unlabelled: tenantId stays in the log line.
export const mentionRecordFailureTotal = meter.createCounter(
  "openwind_mention_record_failure_total",
  {
    description:
      "Resolved mentions the mention-resolution worker failed to record on a comment",
  },
);

// #1356: how every antivirus scan ended (apps/worker/src/av-scan.ts). "failed" is counted once, when the
// last of a job's 5 tries is spent: the file is set to `scan_failed`, nothing scans it again, and the usual
// cause is ClamAV being down, so the AvScanFailing alert watches it. Deliberately unlabelled by tenant:
// the tenantId stays in the log line.
export const avScanTotal = meter.createCounter("openwind_av_scan_total", {
  description:
    "Antivirus scans by outcome (clean, quarantined, or failed after the last retry)",
});

// docs/specs/superset-gdpr-erasure.md (#728) — the outcome of a Superset erasure job. "failed" is
// counted once, when the last retry is spent: that erasure never completed and needs an operator
// (docs/runbooks/superset-erasure.md). Deliberately unlabelled by tenant: the tenantId stays in the log.
export const supersetErasureTotal = meter.createCounter(
  "openwind_superset_erasure_total",
  {
    description:
      "Superset erasure jobs by outcome (completed, failed after the last retry, not_queued, unverified, reconciled, breached: still open 30 days after it was owed, or not_owed: closed because Superset reports Stage 2 off)",
  },
);

// #1137: the worker's Superset erasure self-check (apps/worker/src/superset-erasure-selfcheck.ts), one
// count per run. "mismatch": Superset and this platform disagree on whether Stage 2 is on;
// "smoke_failed": the status route or the no-op smoke erase failed; "unreachable": Superset could not
// be asked; "skipped": SUPERSET_DEPLOYMENT=off and Superset not reporting Stage 2 on, so nothing is expected.
export const supersetErasureSelfcheckTotal = meter.createCounter(
  "openwind_superset_erasure_selfcheck_total",
  { description: "Superset erasure self-check runs by outcome" },
);

// 1 while the last self-check found Superset and the platform disagreeing on Stage 2, else 0. Read from
// the result the worker keeps in Redis, so every process reports the same value and it is absent once
// the worker has stopped checking, after which the API and purge answer "unverified" (counted by
// outcome="unverified" when an erase or purge actually happens).
const supersetErasureConfigMismatchGauge = meter.createObservableGauge(
  "openwind_superset_erasure_config_mismatch",
  {
    description:
      "1 when Superset and the platform disagree on whether Stage 2 is on (last self-check), else 0",
  },
);

supersetErasureConfigMismatchGauge.addCallback(async (observableResult) => {
  try {
    const check = await readSupersetSelfcheck();
    if (check) observableResult.observe(check.mismatch ? 1 : 0);
  } catch (err) {
    // A scrape must not fail on a Redis error, but a broken callback should be diagnosable.
    logger.debug(
      { err: String(err) },
      "superset erasure config mismatch gauge callback failed",
    );
  }
});

// #1138: count of unreconciled Superset erasures (a deleted user or a purged tenant with no
// superset_erasure.completed record) older than 1 hour, computed by
// apps/worker/src/superset-erasure-reconcile.ts every 5 minutes and stored in Redis. One unlabelled
// series, so `max()`/`sum()` and `{{ $value }}` in the alerts read the real count.
const supersetErasureUnreconciledGauge = meter.createObservableGauge(
  "openwind_superset_erasure_unreconciled_older_than_1h",
  {
    description:
      "Count of Superset erasures (user or tenant) with no completed record that are older than 1 hour",
  },
);

supersetErasureUnreconciledGauge.addCallback(async (observableResult) => {
  try {
    const count = await readSupersetUnreconciledCount();
    if (count !== null) observableResult.observe(count);
  } catch (err) {
    logger.debug(
      { err: String(err) },
      "superset erasure unreconciled count gauge callback failed",
    );
  }
});

// #1141, #1195: how long a tenant's oldest unreconciled erasure has gone without a completed record.
// The age is read from the audit row's created_at (stored with the entry) and evaluated at scrape
// time, so it keeps growing between sweeps and does not depend on how long the series has existed:
// a missed sweep or a Prometheus restart delays an alert on it but cannot reset it.
// The only label is the tenant id. A per-erasure label would keep publishing a pseudonymous
// identifier of an erased person for as long as the process lives, so the subject is found in the
// audit log (runbook), not here.
//
// The SDK keeps exporting an observable gauge series at its last observed value after the callback
// stops observing it (cumulative temporality, verified on sdk-metrics 2.10), so a tenant whose last
// erasure completed would stay frozen at its last age and an alert on it could never clear. A tenant
// that leaves the list is therefore observed once as 0, which the exporter then holds until the
// process restarts. The series count is bounded by the number of tenants.
const supersetErasureOldestOpenAgeGauge = meter.createObservableGauge(
  "openwind_superset_erasure_oldest_open_age_seconds",
  {
    description:
      "Seconds since the audit row of the oldest unreconciled Superset erasure of a tenant; 0 once the tenant has none open",
  },
);

let observedErasureTenants = new Set<string>();

supersetErasureOldestOpenAgeGauge.addCallback(async (observableResult) => {
  try {
    const entries = await readSupersetUnreconciledEntries();
    // No data (Redis down, or the snapshot expired): leave every series where it is.
    if (entries === null) return;
    const nowMs = Date.now();
    const oldestByTenant = new Map<string, number>();
    for (const entry of entries) {
      const seen = oldestByTenant.get(entry.tenantId);
      if (seen === undefined || entry.createdAt < seen) {
        oldestByTenant.set(entry.tenantId, entry.createdAt);
      }
    }
    for (const [tenantId, createdAt] of oldestByTenant) {
      observableResult.observe(Math.max(0, (nowMs - createdAt) / 1000), {
        tenant_id: tenantId,
      });
    }
    for (const tenantId of observedErasureTenants) {
      if (!oldestByTenant.has(tenantId)) {
        observableResult.observe(0, { tenant_id: tenantId });
      }
    }
    observedErasureTenants = new Set(oldestByTenant.keys());
  } catch (err) {
    logger.debug(
      { err: String(err) },
      "superset erasure oldest-open-age gauge callback failed",
    );
  }
});

// #1195 S-N1: when the reconcile sweep last published a snapshot, in epoch seconds. A stopped or
// failing monitor leaves this where it was, so `time() - this` grows and SupersetErasureMonitorStalled
// fires: otherwise a dead sweep would freeze the age gauges and no alert on them could ever fire.
// Read from Redis (the key outlives the snapshot), so the API and the worker report the same value;
// absent when nothing has been published, or after an operator set SUPERSET_DEPLOYMENT=off.
const supersetErasureLastSweepGauge = meter.createObservableGauge(
  "openwind_superset_erasure_last_sweep_timestamp_seconds",
  {
    description:
      "Unix time, in seconds, at which the Superset erasure reconcile sweep last published a snapshot",
  },
);

supersetErasureLastSweepGauge.addCallback(async (observableResult) => {
  try {
    const sweptAt = await readSupersetSweptAt();
    if (sweptAt !== null) observableResult.observe(sweptAt);
  } catch (err) {
    logger.debug(
      { err: String(err) },
      "superset erasure last-sweep gauge callback failed",
    );
  }
});

// docs/specs/retention-classes.md — rows removed by the retention sweep, so a
// sweep that deletes nothing (the pre-fix silent no-op) is visible on a dashboard.
export const retentionDeletedRowsTotal = meter.createCounter(
  "openwind_retention_deleted_rows_total",
  {
    description:
      "Rows deleted by the retention sweep, by table and retention class",
  },
);

// #641 (GDPR/security alerting): security-relevant signals beyond the
// third-party API surface. Bounded-cardinality labels only — tenant_id,
// user_id, and IP stay in structured logs/audit rows rather than Prometheus
// label values so unauthenticated floods or multi-tenant traffic never explode
// metric series.
export const securityAuthFailuresTotal = meter.createCounter(
  "openwind_auth_failures_total",
  {
    description:
      "Authentication and authorization rejections (401/403) across API surfaces",
  },
);

export const securityRlsDenialsTotal = meter.createCounter(
  "openwind_rls_denials_total",
  {
    description:
      "Access denials tracked by code: Postgres 42501 (rls_violation or permission_denied) and explicit app-layer cross-tenant resource denials (cross_tenant_not_found)",
  },
);

export const securityExportVolumeTotal = meter.createCounter(
  "openwind_export_volume_total",
  {
    description:
      "Data export operations (sync, async download, GDPR user-data export) by kind, format, and PII inclusion",
  },
);

export const securityExportRowsTotal = meter.createCounter(
  "openwind_export_rows_total",
  {
    description:
      "Rows exported across sync and async data exports by kind, format, and PII inclusion",
  },
);

export { meter };
