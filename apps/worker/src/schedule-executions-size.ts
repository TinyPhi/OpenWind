/**
 * Hourly size check of `schedule_executions` (ADR-017 addendum 2026-11-30, revisit trigger 1,
 * #1205). The table is never swept, so its size is what says when to revisit that. Each run reads
 * the table's total size and the planner's row estimate from the catalog (no table read, nothing
 * tenant-scoped) and leaves them in Redis for the gauges in packages/telemetry/src/metrics.ts.
 */
import { sql } from "drizzle-orm";
import { db } from "@platform/db";
import { getRedis } from "@platform/redis";
import { logger } from "@platform/logger";
import { Worker, Queue } from "@platform/telemetry";
import { connection } from "./queues.js";

const QUEUE_NAME = "schedule-executions-size";

/** Read by the telemetry gauges (packages/telemetry/src/metrics.ts). */
export const SCHEDULE_EXECUTIONS_SIZE_REPORT_KEY =
  "ops:schedule-executions-size:report";
// A process that starts after the checks have stopped finds nothing and exposes no size, rather
// than a stale one.
const REPORT_TTL_SECONDS = 6 * 60 * 60;

export interface ScheduleExecutionsSize {
  bytes: number;
  /** The planner's estimate, null until Postgres has analyzed the table (reltuples is -1). */
  rows: number | null;
}

// reltuples is an estimate kept fresh by autovacuum; a count(*) over a table this size is what
// the check must not do. The 50 million row trigger is far above its error.
// Null when the table does not exist yet (a database the migration has not reached).
export async function measureScheduleExecutionsSize(): Promise<ScheduleExecutionsSize | null> {
  const result = await db.execute<{
    bytes: string;
    estimated_rows: string;
  }>(sql`
    SELECT pg_total_relation_size(c.oid)::bigint AS bytes,
           c.reltuples::bigint AS estimated_rows
    FROM pg_class c
    WHERE c.oid = to_regclass('schedule_executions')
  `);
  const row = result[0];
  if (!row) return null;
  const rows = Number(row.estimated_rows);
  return { bytes: Number(row.bytes), rows: rows >= 0 ? rows : null };
}

export async function runScheduleExecutionsSizeCheck(
  now: Date = new Date(),
): Promise<ScheduleExecutionsSize | null> {
  const size = await measureScheduleExecutionsSize();
  if (!size) {
    logger.warn(
      {},
      "schedule-executions-size: schedule_executions is not in the catalog, nothing measured (has the database been migrated?)",
    );
    return null;
  }
  await getRedis().set(
    SCHEDULE_EXECUTIONS_SIZE_REPORT_KEY,
    JSON.stringify({ measuredAt: now.toISOString(), ...size }),
    "EX",
    REPORT_TTL_SECONDS,
  );
  logger.debug(size, "schedule-executions-size: measured");
  return size;
}

export const scheduleExecutionsSizeWorker = new Worker(
  QUEUE_NAME,
  async () => {
    await runScheduleExecutionsSizeCheck();
  },
  { connection },
);

scheduleExecutionsSizeWorker.on("failed", (_job, err) => {
  logger.error(
    { err: String(err) },
    "schedule-executions-size: worker job failed",
  );
});

/** Hourly, plus once at worker start so the gauge is there straight after a deploy. */
export async function scheduleScheduleExecutionsSizeCheck(): Promise<void> {
  const queue = new Queue(QUEUE_NAME, { connection });
  await queue.add(
    "check",
    {},
    {
      repeat: { pattern: "0 * * * *" },
      jobId: "schedule-executions-size-recurring",
    },
  );
  await queue.add(
    "check-on-start",
    {},
    { removeOnComplete: true, removeOnFail: 50 },
  );
  await queue.close();
  logger.info({}, "schedule-executions-size: scheduled (hourly and on start)");
}

export async function stopScheduleExecutionsSizeWorker(): Promise<void> {
  await scheduleExecutionsSizeWorker.close();
}
