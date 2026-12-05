import { env } from "@platform/config";
import type { SupersetErasureMode } from "@platform/config";
import { logger } from "@platform/logger";
import { getRedis } from "./index.js";

/**
 * The worker's last Superset erasure self-check (#1137), kept in Redis so the API and the tenant
 * purge can act on what Superset itself reports instead of on their own copy of
 * SUPERSET_OAUTH_CLIENT_ID. Written by the worker's repeatable self-check job
 * (apps/worker/src/superset-erasure-selfcheck.ts) every SUPERSET_SELFCHECK_INTERVAL_MINUTES (15); it
 * expires after SUPERSET_SELFCHECK_TTL_MINUTES (30), so a worker that stops checking leaves the answer
 * "unverified".
 */
export const SUPERSET_SELFCHECK_KEY = "ops:superset-erasure:selfcheck";
export const SUPERSET_UNRECONCILED_KEY =
  "ops:superset-erasure:unreconciled-older-1h";
export const SUPERSET_UNRECONCILED_ENTRIES_KEY =
  "ops:superset-erasure:unreconciled-entries";
export const SUPERSET_UNRECONCILED_TENANT_COUNTS_KEY =
  "ops:superset-erasure:unreconciled-tenant-counts";
export const SUPERSET_SWEPT_AT_KEY = "ops:superset-erasure:swept-at";
export const SUPERSET_UNRECONCILED_TTL_SECONDS = 15 * 60;
/**
 * How long the time of the last published sweep is kept. Far longer than the snapshot: a stopped
 * monitor must still read as stale (#1195 S-N1) well after the snapshot itself has expired. The
 * exporter holds the series at its last value while a process lives, and this key decides what a
 * restarted process reports: a monitor dead for longer than this reads as never published.
 */
export const SUPERSET_SWEPT_AT_TTL_SECONDS = 30 * 24 * 60 * 60;
/**
 * Most per-erasure entries kept for the age gauge: the oldest ones, so a backlog during an outage
 * cannot grow the label set without bound. The count key still holds the true total.
 */
export const SUPERSET_UNRECONCILED_ENTRY_CAP = 100;

export interface UnreconciledErasureEntry {
  tenantId: string;
  subjectHash: string;
  /** Epoch milliseconds of the audit row that recorded the erasure: the age comes from here, not from series uptime. */
  createdAt: number;
}

/** How long a stored result stays fresh (SUPERSET_SELFCHECK_TTL_MINUTES). */
export function supersetSelfcheckTtlSeconds(): number {
  return env.SUPERSET_SELFCHECK_TTL_MINUTES * 60;
}

export const SUPERSET_SELFCHECK_OUTCOMES = [
  "ok",
  "mismatch",
  "smoke_failed",
  "unreachable",
  "skipped",
] as const;
export type SupersetSelfcheckOutcome =
  (typeof SUPERSET_SELFCHECK_OUTCOMES)[number];

export interface SupersetSelfcheckResult {
  /** Epoch milliseconds. */
  checkedAt: number;
  outcome: SupersetSelfcheckOutcome;
  /** What Superset reported; null when it could not be asked. */
  stage2: boolean | null;
  /** Superset's report and this service's own setting (SUPERSET_DEPLOYMENT, SUPERSET_OAUTH_CLIENT_ID) disagree. */
  mismatch: boolean;
}

export async function writeSupersetSelfcheck(
  result: SupersetSelfcheckResult,
): Promise<void> {
  await getRedis().set(
    SUPERSET_SELFCHECK_KEY,
    JSON.stringify(result),
    "EX",
    supersetSelfcheckTtlSeconds(),
  );
}

/** Narrows untrusted Redis content; anything malformed is treated as no result. */
export function parseSupersetSelfcheck(
  raw: string | null,
): SupersetSelfcheckResult | null {
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  const outcome = SUPERSET_SELFCHECK_OUTCOMES.find((o) => o === v.outcome);
  if (
    typeof v.checkedAt !== "number" ||
    !Number.isFinite(v.checkedAt) ||
    !outcome ||
    typeof v.mismatch !== "boolean" ||
    (v.stage2 !== null && typeof v.stage2 !== "boolean")
  ) {
    return null;
  }
  return {
    checkedAt: v.checkedAt,
    outcome,
    stage2: v.stage2,
    mismatch: v.mismatch,
  };
}

/** The last self-check, or null when there is none or Redis cannot be read (never throws). */
export async function readSupersetSelfcheck(): Promise<SupersetSelfcheckResult | null> {
  try {
    return parseSupersetSelfcheck(await getRedis().get(SUPERSET_SELFCHECK_KEY));
  } catch (err) {
    logger.warn({ err }, "superset self-check result could not be read");
    return null;
  }
}

export interface ResolvedSupersetErasureMode {
  /** What to do. "full" also when Superset reports Stage 2 on and this service's env says not. */
  mode: SupersetErasureMode;
  /**
   * False when this service's own setting is "cache-only" (deployment on, no Stage 2) and there is no
   * fresh answer from Superset that Stage 2 is off: a flushed cache is then not known to be enough.
   */
  verified: boolean;
  /** Superset reports Stage 2 on while this service's setting does not say "full". */
  overridden: boolean;
}

/**
 * Combines this service's own mode with the last self-check, failing closed (#1137):
 * - Superset reports Stage 2 on: "full", whatever the local env says.
 * - Local "full": "full"; the job is durable and retries until Superset answers.
 * - Local "off" (SUPERSET_DEPLOYMENT=off): no Superset expected, kept ("disabled" is not shown as
 *   success). A fresh report of Stage 2 on is the only thing that overrides it.
 * - Local "cache-only": verified only by a fresh answer that Stage 2 is off.
 */
export function resolveSupersetErasureMode(
  local: SupersetErasureMode,
  check: SupersetSelfcheckResult | null,
  now: number = Date.now(),
): ResolvedSupersetErasureMode {
  const fresh =
    check !== null &&
    now - check.checkedAt <= supersetSelfcheckTtlSeconds() * 1000 &&
    check.checkedAt <= now + 60_000
      ? check
      : null;
  if (fresh?.stage2 === true) {
    return { mode: "full", verified: true, overridden: local !== "full" };
  }
  if (local === "full")
    return { mode: "full", verified: true, overridden: false };
  if (local === "off")
    return { mode: "off", verified: true, overridden: false };
  return {
    mode: "cache-only",
    verified: fresh?.stage2 === false,
    overridden: false,
  };
}

/**
 * Whether a platform erasure leaves Superset owing one (#1212): Superset could hold the data (mode
 * "full"), or this service says Stage 2 is off but Superset has not confirmed it, so nothing is known
 * to be clean. Off, or cache-only confirmed by Superset, owes nothing; a request there would hold a
 * user id for no purpose. The one place that decides it, for the user route and the tenant purge.
 */
export function supersetErasureOwed(
  resolved: Pick<ResolvedSupersetErasureMode, "mode" | "verified">,
): boolean {
  return (
    resolved.mode === "full" ||
    (resolved.mode === "cache-only" && !resolved.verified)
  );
}

/**
 * Whether a request opened now is opened while Superset's Stage 2 state is unconfirmed (#1217): this
 * service says Stage 2 is off ("cache-only") and Superset has not confirmed that. Only such a request
 * may later be closed by the sweep when Superset reports Stage 2 off; one opened in mode "full" never
 * is, because Superset then really held the account.
 */
export function supersetErasureOpenedUnverified(
  resolved: Pick<ResolvedSupersetErasureMode, "mode" | "verified">,
): boolean {
  return resolved.mode === "cache-only" && !resolved.verified;
}

function isUnreconciledEntry(
  value: unknown,
): value is UnreconciledErasureEntry {
  if (typeof value !== "object" || value === null) return false;
  // Narrowing an unknown object to read its fields; each is checked below.
  const e = value as Record<string, unknown>;
  return (
    typeof e["tenantId"] === "string" &&
    typeof e["subjectHash"] === "string" &&
    typeof e["createdAt"] === "number" &&
    Number.isFinite(e["createdAt"])
  );
}

/**
 * Stores the unreconciled Superset erasures older than 1 hour for Prometheus scrape (#1138, #1141,
 * #1195): the true `count`, the count `tenantCounts` per tenant (so a tenant whose sweep failed can
 * carry only its own previous count), the oldest `entries`, capped at SUPERSET_UNRECONCILED_ENTRY_CAP,
 * and the time of this sweep (`sweptAtMs`, which outlives the snapshot, for the stalled-monitor
 * alert). All keys are written in one MULTI so a scrape never sees a count and a list from different
 * sweeps. A
 * subject listed twice keeps its oldest row. The cap never drops a tenant's oldest entry: the age
 * gauge reads only that one per tenant, so a tenant pushed out by older entries elsewhere would read
 * as having no open erasure. The list is therefore bounded by the cap plus one entry per tenant.
 */
export async function writeSupersetUnreconciled(
  count: number,
  entries: readonly UnreconciledErasureEntry[],
  tenantCounts: Readonly<Record<string, number>>,
  sweptAtMs: number = Date.now(),
): Promise<void> {
  const oldest = new Map<string, UnreconciledErasureEntry>();
  for (const entry of entries) {
    const key = `${entry.tenantId}:${entry.subjectHash}`;
    const seen = oldest.get(key);
    if (!seen || entry.createdAt < seen.createdAt) oldest.set(key, entry);
  }
  const sorted = [...oldest.values()].sort((a, b) => a.createdAt - b.createdAt);
  const tenantOldest = new Set<UnreconciledErasureEntry>();
  const tenantsSeen = new Set<string>();
  for (const entry of sorted) {
    if (tenantsSeen.has(entry.tenantId)) continue;
    tenantsSeen.add(entry.tenantId);
    tenantOldest.add(entry);
  }
  const kept = sorted.filter(
    (entry, i) =>
      i < SUPERSET_UNRECONCILED_ENTRY_CAP || tenantOldest.has(entry),
  );

  const results = await getRedis()
    .multi()
    .set(
      SUPERSET_UNRECONCILED_KEY,
      String(count),
      "EX",
      SUPERSET_UNRECONCILED_TTL_SECONDS,
    )
    .set(
      SUPERSET_UNRECONCILED_ENTRIES_KEY,
      JSON.stringify(kept),
      "EX",
      SUPERSET_UNRECONCILED_TTL_SECONDS,
    )
    .set(
      SUPERSET_UNRECONCILED_TENANT_COUNTS_KEY,
      JSON.stringify(tenantCounts),
      "EX",
      SUPERSET_UNRECONCILED_TTL_SECONDS,
    )
    .set(
      SUPERSET_SWEPT_AT_KEY,
      String(Math.floor(sweptAtMs / 1000)),
      "EX",
      SUPERSET_SWEPT_AT_TTL_SECONDS,
    )
    .exec();
  const failed = results?.find(([err]) => err !== null);
  if (results === null || failed) {
    throw new Error("superset unreconciled snapshot could not be written");
  }
}

/**
 * Reads the stored unreconciled erasure entries (#1141). Returns null if absent, on Redis failure,
 * or if any element is malformed (for example an older payload without `createdAt`).
 */
export async function readSupersetUnreconciledEntries(): Promise<
  UnreconciledErasureEntry[] | null
> {
  try {
    const raw = await getRedis().get(SUPERSET_UNRECONCILED_ENTRIES_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed.every(isUnreconciledEntry)) {
      return null;
    }
    return parsed;
  } catch (err) {
    logger.warn({ err }, "superset unreconciled entries could not be read");
    return null;
  }
}

/**
 * Reads the count of unreconciled deleted user audit rows older than 1 hour (#1138).
 * Returns null if not present or on Redis failure.
 */
export async function readSupersetUnreconciledCount(): Promise<number | null> {
  try {
    const raw = await getRedis().get(SUPERSET_UNRECONCILED_KEY);
    if (raw === null) return null;
    const n = parseInt(raw, 10);
    return Number.isFinite(n) ? n : null;
  } catch (err) {
    logger.warn({ err }, "superset unreconciled count could not be read");
    return null;
  }
}

/**
 * Reads the per-tenant counts stored with the last published snapshot (#1195 G-N5). Returns null if
 * absent (the snapshot expired, or it was written before this key existed), malformed, or on Redis
 * failure; a tenant with no open erasure has no entry.
 */
export async function readSupersetUnreconciledTenantCounts(): Promise<Record<
  string,
  number
> | null> {
  try {
    const raw = await getRedis().get(SUPERSET_UNRECONCILED_TENANT_COUNTS_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      logger.warn("superset unreconciled tenant counts are malformed");
      return null;
    }
    const counts: Record<string, number> = {};
    for (const [tenantId, value] of Object.entries(parsed)) {
      if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
        // Distinct from an absent key (an expired snapshot), which is silent.
        logger.warn("superset unreconciled tenant counts are malformed");
        return null;
      }
      counts[tenantId] = value;
    }
    return counts;
  } catch (err) {
    logger.warn(
      { err },
      "superset unreconciled tenant counts could not be read",
    );
    return null;
  }
}

/**
 * Reads when the last sweep published a snapshot, in epoch seconds (#1195 S-N1). Returns null if
 * absent or on Redis failure.
 */
export async function readSupersetSweptAt(): Promise<number | null> {
  try {
    const raw = await getRedis().get(SUPERSET_SWEPT_AT_KEY);
    if (raw === null) return null;
    const n = parseInt(raw, 10);
    return Number.isFinite(n) ? n : null;
  } catch (err) {
    logger.warn({ err }, "superset sweep time could not be read");
    return null;
  }
}
