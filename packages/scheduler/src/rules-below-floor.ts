/**
 * Finding the schedule rules a minimum fire interval would thin (ADR-017 addendum 2026-11-30,
 * Decision A2, condition C1). Used by the operator script `rules:below-floor` before an upgrade, so
 * an admin is not surprised when a rule set to fire every 15 minutes starts firing hourly.
 */

import { minimumFireGapMs } from "./cron.js";

export const DEFAULT_FLOOR_MINUTES = 60;
export const MAX_FLOOR_MINUTES = 1380;

function parseFloorMinutes(raw: string | undefined, source: string): number {
  if (raw === undefined || raw === "") {
    throw new Error(`${source} needs a value`);
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > MAX_FLOOR_MINUTES) {
    throw new Error(
      `${source} must be a whole number of minutes from 1 to ${MAX_FLOOR_MINUTES}`,
    );
  }
  return value;
}

/**
 * The floor the operator script checks against: `--floor N` or `--floor=N`, else the
 * SCHEDULE_MIN_INTERVAL_MINUTES the app would run with, else the product default (60). A flag it does
 * not know, or a floor it cannot read, is an error, never a silent fallback: a report for the wrong
 * floor looks just like a right one.
 */
export function parseFloorArgs(
  argv: readonly string[],
  envValue: string | undefined,
): number {
  let floor: number | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--floor") {
      floor = parseFloorMinutes(argv[i + 1], "--floor");
      i++;
    } else if (arg.startsWith("--floor=")) {
      floor = parseFloorMinutes(arg.slice("--floor=".length), "--floor");
    } else {
      throw new Error(`unknown argument ${arg} (only --floor N is supported)`);
    }
  }
  if (floor !== null) return floor;
  return envValue === undefined || envValue === ""
    ? DEFAULT_FLOOR_MINUTES
    : parseFloorMinutes(envValue, "SCHEDULE_MIN_INTERVAL_MINUTES");
}

export interface RuleForFloorCheck {
  tenantId: string;
  id: string;
  name: string;
  cronExpr: string;
  timezone: string;
  /** Carried through to the result. A paused rule is listed (a resume would thin it) but is not firing now. */
  status?: "active" | "paused";
}

export interface RuleBelowFloor extends RuleForFloorCheck {
  /** The closest gap between two sampled fires, in minutes (rounded up to a whole second). */
  closestGapMinutes: number;
  /** "below": it would be thinned. "unparseable": the stored expression no longer parses. */
  reason: "below" | "unparseable";
}

/**
 * The rules whose closest sampled fires are nearer than `floorMinutes`, plus any whose stored
 * expression does not parse. Uses the same sample as the write-time check, so a rule this lists is
 * one the 422 would refuse today.
 */
export function findRulesBelowFloor(
  rules: readonly RuleForFloorCheck[],
  floorMinutes: number,
  from: Date = new Date(),
): RuleBelowFloor[] {
  const found: RuleBelowFloor[] = [];
  for (const rule of rules) {
    let gapMs: number | null;
    try {
      gapMs = minimumFireGapMs(rule.cronExpr, rule.timezone, from);
    } catch {
      found.push({ ...rule, closestGapMinutes: 0, reason: "unparseable" });
      continue;
    }
    if (gapMs !== null && gapMs < floorMinutes * 60_000) {
      found.push({
        ...rule,
        closestGapMinutes: Math.round((gapMs / 60_000) * 100) / 100,
        reason: "below",
      });
    }
  }
  return found;
}

/**
 * One tab-separated line of the operator script's report: tenant id, rule id, name, cron expression,
 * timezone, the closest gap (or UNPARSEABLE) and the rule's status (`unknown` when the caller did not
 * give one), so an operator can tell a paused rule from one that is firing and the column count never varies.
 */
export function formatBelowFloorLine(rule: RuleBelowFloor): string {
  return (
    [
      rule.tenantId,
      rule.id,
      JSON.stringify(rule.name),
      JSON.stringify(rule.cronExpr),
      rule.timezone,
      rule.reason === "below"
        ? `closest gap ${rule.closestGapMinutes} min`
        : "UNPARSEABLE",
      rule.status ?? "unknown",
    ].join("\t") + "\n"
  );
}
