/**
 * Cron expression validation + next-fire computation.
 * docs/temporal-scheduler-design.md §3.2, docs/specs/temporal-scheduler.md.
 *
 * cron-parser v5 replaced the v4 `parseExpression` function export with
 * `CronExpressionParser.parse(expr, options)` -- verified against the
 * installed package's own .d.ts files before writing this (source-driven-
 * development), not assumed from older docs/training data.
 */

import {
  CronExpressionParser,
  type CronExpression,
  type CronExpressionOptions,
} from "cron-parser";
import { toString as cronToHuman } from "cronstrue";

export class InvalidCronExpressionError extends Error {
  constructor(
    public readonly cronExpr: string,
    cause: unknown,
  ) {
    super(
      `Invalid cron expression "${cronExpr}": ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
    );
    this.name = "InvalidCronExpressionError";
  }
}

/**
 * Removes leading and trailing spaces, and only spaces, as the database constraint's trim() does.
 * A loop, not a regular expression: `/^ +| +$/` backtracks quadratically on a long run of spaces, and
 * this runs on text a caller sends (CodeQL js/polynomial-redos).
 */
function trimSpaces(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && text[start] === " ") start++;
  while (end > start && text[end - 1] === " ") end--;
  return text.slice(start, end);
}

/**
 * Every parse goes through here. cron-parser 5.12 refuses text over 1024 characters, padding included,
 * so an expression the constraint accepts (it trims first) would otherwise fail on its spaces alone.
 */
function parseCron(
  cronExpr: string,
  options?: CronExpressionOptions,
): CronExpression {
  return CronExpressionParser.parse(trimSpaces(cronExpr), options);
}

/**
 * Validates a cron expression, throwing InvalidCronExpressionError if it
 * cannot be parsed, or if it does not have exactly 5 fields separated by
 * single spaces. cron-parser also accepts a 6-field expression with a
 * leading seconds field, and `@daily`-style macros, which the spec and
 * ADR-017 Decision 2 never supported (minute-level, 5-field only; ADR-017
 * addendum 2026-11-30, C2). The field check mirrors the database constraint
 * `schedule_rules_cron_expr_five_fields` (migration 0101), which splits the
 * trimmed text on single spaces: an expression that passed here but not
 * there reached the insert and failed as an unexplained 500.
 * Callers at the route layer catch this and map it to a
 * 422 with a human-readable message (docs/temporal-scheduler-design.md
 * §2.1's POST /admin/schedule-rules error contract).
 */
export function validateCronExpr(cronExpr: string): void {
  // Leading and trailing spaces are tolerated, as the constraint's trim() does. Any other
  // whitespace is refused: the constraint counts only spaces, so a tab inside a field passes it,
  // but cron-parser reads that tab as a separator, and `0 0 9 *<tab>* *` is a 6-field expression
  // with a seconds field to it.
  const fields = trimSpaces(cronExpr).split(" ");
  const valid =
    fields.length === 5 && fields.every((f) => f.length > 0 && !/\s/.test(f));
  if (!valid) {
    const found = cronExpr.split(/\s+/).filter(Boolean).length;
    throw new InvalidCronExpressionError(
      cronExpr,
      new Error(
        `expected 5 fields separated by single spaces (minute hour day-of-month month day-of-week) but found ${found}, or whitespace other than single spaces; seconds-level expressions and @macros are not supported`,
      ),
    );
  }
  try {
    parseCron(cronExpr);
  } catch (err) {
    throw new InvalidCronExpressionError(cronExpr, err);
  }
}

/** How many fires, and how far ahead, the minimum-gap check looks (ADR-017 addendum, Decision A2). */
export const MIN_GAP_SAMPLE_FIRES = 200;
export const MIN_GAP_SAMPLE_DAYS = 400;

const MINUTE_MS = 60_000;

/** "1 second", "30 seconds", "1 minute", "15 minutes" (a gap under a minute is a seconds-level expression). */
function describeGap(ms: number): string {
  if (ms < MINUTE_MS) {
    const seconds = Math.max(1, Math.round(ms / 1000));
    return `${seconds} second${seconds === 1 ? "" : "s"}`;
  }
  const minutes = Math.round(ms / MINUTE_MS);
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

export class CronIntervalTooShortError extends Error {
  readonly code = "CRON_INTERVAL_TOO_SHORT";
  constructor(
    public readonly cronExpr: string,
    public readonly gapMs: number,
    public readonly minMinutes: number,
  ) {
    super(
      `Cron expression "${cronExpr}" fires every ${describeGap(gapMs)} at its closest; the minimum interval is ${describeGap(minMinutes * MINUTE_MS)}`,
    );
    this.name = "CronIntervalTooShortError";
  }
}

/**
 * The smallest gap, in milliseconds, between two consecutive fires among the next
 * MIN_GAP_SAMPLE_FIRES fires or MIN_GAP_SAMPLE_DAYS days, whichever ends first. Looking at pairs, not
 * only the first gap, catches an irregular expression such as `0,5 * * * *`. Returns null when the
 * sample holds fewer than two fires (a sparse expression has no close pair to find). Throws
 * InvalidCronExpressionError for an expression that does not parse.
 */
export function minimumFireGapMs(
  cronExpr: string,
  timezone: string,
  from: Date = new Date(),
): number | null {
  let interval;
  try {
    interval = parseCron(cronExpr, {
      currentDate: from,
      tz: timezone,
    });
  } catch (err) {
    throw new InvalidCronExpressionError(cronExpr, err);
  }
  const horizon = from.getTime() + MIN_GAP_SAMPLE_DAYS * 24 * 60 * MINUTE_MS;
  let previous: number | null = null;
  let smallest: number | null = null;
  for (let i = 0; i < MIN_GAP_SAMPLE_FIRES; i++) {
    let at: number;
    try {
      at = interval.next().toDate().getTime();
    } catch {
      // cron-parser throws once an expression has no further fire in its search range.
      break;
    }
    if (at > horizon) break;
    if (previous !== null) {
      const gap = at - previous;
      if (smallest === null || gap < smallest) smallest = gap;
    }
    previous = at;
  }
  return smallest;
}

/**
 * Rejects an expression whose closest pair of sampled fires is nearer than `minMinutes`
 * (CronIntervalTooShortError). This is early feedback at write time: the sample can miss a pair that
 * only occurs beyond it, and the tick's own thinning (`fireSearchStart`) is the guarantee.
 */
export function assertMinFireInterval(
  cronExpr: string,
  timezone: string,
  minMinutes: number,
  from: Date = new Date(),
): void {
  const gap = minimumFireGapMs(cronExpr, timezone, from);
  if (gap !== null && gap < minMinutes * MINUTE_MS) {
    throw new CronIntervalTooShortError(cronExpr, gap, minMinutes);
  }
}

/**
 * Where to start looking for the next fire of a rule that has just fired slot `slot` at `tickTime`
 * (ADR-017 addendum, Decision A2): not before the tick, and not before the slot plus the minimum
 * interval, less 1 ms because computeNextFireAt is strictly-after. With a floor of one minute or
 * less the next fire found from here is the one found from `tickTime`, as before the floor existed:
 * slots are minute-aligned and the tick is never earlier than its slot.
 */
export function fireSearchStart(
  tickTime: Date,
  slot: Date,
  minMinutes: number,
): Date {
  return new Date(
    Math.max(tickTime.getTime(), slot.getTime() + minMinutes * MINUTE_MS - 1),
  );
}

/**
 * Computes the next fire time strictly after `from` (default: now), in the
 * given IANA timezone. Throws InvalidCronExpressionError for a malformed
 * cron_expr -- callers must validate with validateCronExpr first if they
 * need a dedicated 422 rather than this function's throw.
 */
export function computeNextFireAt(
  cronExpr: string,
  timezone: string,
  from: Date = new Date(),
): Date {
  try {
    const interval = parseCron(cronExpr, {
      currentDate: from,
      tz: timezone,
    });
    return interval.next().toDate();
  } catch (err) {
    if (err instanceof InvalidCronExpressionError) throw err;
    throw new InvalidCronExpressionError(cronExpr, err);
  }
}

/**
 * The last fire time at or before `from` (default: now), in the given IANA
 * timezone -- computeNextFireAt's mirror. Same error contract.
 */
export function computePreviousFireAt(
  cronExpr: string,
  timezone: string,
  from: Date = new Date(),
): Date {
  try {
    const interval = parseCron(cronExpr, {
      // +1 s so a fire exactly at `from` counts as the previous one.
      currentDate: new Date(from.getTime() + 1000),
      tz: timezone,
    });
    return interval.prev().toDate();
  } catch (err) {
    if (err instanceof InvalidCronExpressionError) throw err;
    throw new InvalidCronExpressionError(cronExpr, err);
  }
}

/**
 * `date` as an ISO-8601 string in the IANA `timeZone`, with that zone's offset at that instant
 * (`2026-11-01T12:00:00.000-05:00`). `CronDate.toISOString()` cannot be used for this: it is the
 * UTC instant whatever timezone the parser was given.
 */
function isoInTimeZone(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
    timeZoneName: "longOffset",
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? "";
  // longOffset renders "GMT-05:00", or plain "GMT" for a zone at +00:00.
  const offset = part("timeZoneName").replace("GMT", "") || "+00:00";
  return (
    `${part("year")}-${part("month")}-${part("day")}` +
    `T${part("hour")}:${part("minute")}:${part("second")}.${part("fractionalSecond")}` +
    offset
  );
}

/**
 * Dry-run: the next `count` fire times, both as UTC ISO strings and as the
 * rule's local timezone would render them: an ISO-8601 string with that zone's
 * offset, such as `2026-11-01T12:00:00.000-05:00` (design doc §2.3's
 * GET /admin/schedule-rules/:id/next-fires).
 *
 * `minIntervalMinutes` thins the list the way the tick does (ADR-017 addendum,
 * Decision A2): each search starts from `fireSearchStart`, so a rule set to fire
 * more often than the floor lists the fires that will actually happen. With the
 * default of 1 the list is every cron slot.
 *
 * `storedNextFire` is an active rule's stored `next_fire_at`. The tick fires that
 * slot, then searches from it, so the list starts there and is phased from it; from
 * "now" a thinned list would be out of step with the fires the tick makes. Leave it
 * out for a rule that is not active (a resume computes from now). A stored fire that is already
 * overdue (the tick is lagging) is still listed first: the tick fires it at its next run.
 */
export function getNextFires(
  cronExpr: string,
  timezone: string,
  count: number,
  minIntervalMinutes = 1,
  storedNextFire?: Date,
): { utc: string; local: string }[] {
  const fires: { utc: string; local: string }[] = [];
  let from = new Date();
  let listed = 0;
  if (storedNextFire !== undefined && count > 0) {
    fires.push({
      utc: storedNextFire.toISOString(),
      local: isoInTimeZone(storedNextFire, timezone),
    });
    from = fireSearchStart(storedNextFire, storedNextFire, minIntervalMinutes);
    listed = 1;
  }
  // Parsed afresh for every entry because the start moves each step; one parsed
  // `.next()` loop would list every slot and quietly undo the thinning.
  for (; listed < count; listed++) {
    const next = parseCron(cronExpr, {
      currentDate: from,
      tz: timezone,
    }).next();
    const date = next.toDate();
    fires.push({
      utc: date.toISOString(),
      local: isoInTimeZone(date, timezone),
    });
    from = fireSearchStart(date, date, minIntervalMinutes);
  }
  return fires;
}

/**
 * Human-readable description of a cron expression (e.g. "At 09:00 on
 * day-of-month 25"), for display alongside the raw cron_expr
 * (design doc §2.1's `cronHuman` field). Returns null for an expression
 * that fails to parse rather than throwing -- callers should already have
 * validated with validateCronExpr before storage, so this is a display-only
 * best-effort helper.
 */
export function describeCronExpr(cronExpr: string): string | null {
  try {
    return cronToHuman(cronExpr, { throwExceptionOnParseError: true });
  } catch {
    return null;
  }
}
