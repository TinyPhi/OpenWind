/**
 * Size of the tables whose growth nothing else bounds (ADR-017 addendum 2026-11-30, revisit trigger,
 * #1205): `schedule_executions` is append-only and never swept, so its rows and bytes are the signal
 * that the "do not sweep" decision needs another look. Reads the catalog only (pg_class), so it
 * needs no tenant context and no grant on the table.
 *
 * The gauges are read at every scrape (15 s); the catalog is read at most once per
 * TABLE_SIZE_CACHE_MS.
 */

import { sql } from "drizzle-orm";
import { db } from "@platform/db";
import { observeTableSizes, type TableSizeReading } from "@platform/telemetry";

export const TRACKED_TABLES = ["schedule_executions"] as const;
export const TABLE_SIZE_CACHE_MS = 5 * 60 * 1000;

type SizeRow = {
  rows: number | string;
  bytes: number | string;
};

let cached: { at: number; readings: TableSizeReading[] } | null = null;

export function clearTableSizeCache(): void {
  cached = null;
}

export async function readTrackedTableSizes(
  now: number = Date.now(),
): Promise<TableSizeReading[]> {
  if (cached && now - cached.at < TABLE_SIZE_CACHE_MS) return cached.readings;

  const readings: TableSizeReading[] = [];
  for (const table of TRACKED_TABLES) {
    const result = await db.execute<SizeRow>(sql`
      SELECT c.reltuples::float8 AS rows, pg_total_relation_size(c.oid)::float8 AS bytes
      FROM pg_class c
      WHERE c.oid = to_regclass(${table}::text)
    `);
    const row = result[0];
    if (!row) continue;
    const estimate = Number(row.rows);
    readings.push({
      table,
      // -1 is "never analysed" (Postgres 14 and later).
      rowsEstimate:
        Number.isFinite(estimate) && estimate >= 0 ? estimate : null,
      sizeBytes: Number(row.bytes),
    });
  }
  cached = { at: now, readings };
  return readings;
}

export function registerTableSizeMetrics(): void {
  observeTableSizes(() => readTrackedTableSizes());
}
