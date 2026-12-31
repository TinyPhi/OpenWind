import { describe, it, expect, afterEach, vi } from "vitest";
import {
  validateCronExpr,
  computeNextFireAt,
  computePreviousFireAt,
  getNextFires,
  describeCronExpr,
  minimumFireGapMs,
  assertMinFireInterval,
  fireSearchStart,
  InvalidCronExpressionError,
  CronIntervalTooShortError,
} from "./cron.js";

describe("validateCronExpr", () => {
  it("accepts a valid 5-field cron expression", () => {
    expect(() => validateCronExpr("0 9 25 * *")).not.toThrow();
  });

  it("throws InvalidCronExpressionError for a malformed expression", () => {
    expect(() => validateCronExpr("not a cron")).toThrow(
      InvalidCronExpressionError,
    );
  });

  // ADR-017 addendum 2026-11-30, condition C2: cron-parser accepts a leading seconds field and
  // @macros, which the spec never supported. Anything but exactly 5 fields is refused, at any floor.
  it.each([
    [
      "0 0 * * * *",
      "a 6-field expression that fires hourly, so it passes a 60-minute floor",
    ],
    ["* * * * * *", "every second"],
    ["*/30 * * * * *", "every 30 seconds"],
    ["0 0 9 * * *", "daily at 09:00:00"],
    ["@daily", "a macro"],
    ["@hourly", "a macro"],
    ["* * * *", "only four fields"],
    ["", "an empty string"],
    // The database constraint (migration 0101) splits on single spaces, so these would reach the
    // insert and fail there as a 500.
    ["0  9 25 * *", "a doubled space between fields"],
    ["0\t9 25 * *", "a tab between fields"],
    [
      "0 0 9 *\t* *",
      "a tab inside what looks like one field (cron-parser reads it as a seconds field)",
    ],
    ["0 9 25 * *\n", "a trailing newline"],
    [
      "0 9 25 * * \n",
      "a trailing space and newline, which the database constraint would not trim",
    ],
  ])("rejects %s (%s)", (expr) => {
    expect(() => validateCronExpr(expr)).toThrow(InvalidCronExpressionError);
  });

  it("says what is expected when the field count is wrong", () => {
    expect(() => validateCronExpr("0 0 * * * *")).toThrow(
      /expected 5 fields separated by single spaces .* but found 6, or whitespace other than single spaces; seconds-level expressions and @macros are not supported/,
    );
  });

  it("refuses a 6-field hourly expression at validation although the interval check lets it through", () => {
    // The point of C2: assertMinFireInterval alone would store `0 0 * * * *` at a 60-minute floor.
    expect(() =>
      assertMinFireInterval("0 0 * * * *", "UTC", 60, FROM),
    ).not.toThrow();
    expect(() => validateCronExpr("0 0 * * * *")).toThrow(
      InvalidCronExpressionError,
    );
  });

  it("is linear on a long run of spaces (js/polynomial-redos)", () => {
    const started = Date.now();
    expect(() => validateCronExpr(" ".repeat(200_000) + "x")).toThrow(
      InvalidCronExpressionError,
    );
    expect(() =>
      validateCronExpr("0 9 25 * *" + " ".repeat(200_000)),
    ).not.toThrow();
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("tolerates whitespace around the expression, as the database constraint does (it trims first)", () => {
    expect(() => validateCronExpr("  0 9 25 * * ")).not.toThrow();
  });

  it("computes fires for a padded expression longer than cron-parser's 1024-character limit", () => {
    const padded = " ".repeat(2_000) + "0 9 25 * *" + " ".repeat(2_000);
    const from = new Date("2026-10-01T00:00:00Z");
    expect(computeNextFireAt(padded, "UTC", from)).toEqual(
      new Date("2026-10-25T09:00:00Z"),
    );
    expect(computePreviousFireAt(padded, "UTC", from)).toEqual(
      new Date("2026-09-25T09:00:00Z"),
    );
    expect(minimumFireGapMs(padded, "UTC", from)).toBe(
      minimumFireGapMs("0 9 25 * *", "UTC", from),
    );
    expect(getNextFires(padded, "UTC", 2)).toHaveLength(2);
  });

  it("throws for a six-field expression with an out-of-range field", () => {
    expect(() => validateCronExpr("99 99 99 99 99")).toThrow(
      InvalidCronExpressionError,
    );
  });
});

describe("computeNextFireAt", () => {
  it("computes the next fire strictly after the given instant", () => {
    const from = new Date("2026-10-01T00:00:00Z");
    const next = computeNextFireAt("0 9 25 * *", "UTC", from);
    expect(next.toISOString()).toBe("2026-10-25T09:00:00.000Z");
  });

  it("respects the IANA timezone when computing the fire instant", () => {
    const from = new Date("2026-10-01T00:00:00Z");
    // 9am Asia/Kolkata (UTC+5:30) on the 25th = 03:30 UTC.
    const next = computeNextFireAt("0 9 25 * *", "Asia/Kolkata", from);
    expect(next.toISOString()).toBe("2026-10-25T03:30:00.000Z");
  });
});

describe("getNextFires", () => {
  it("returns the requested number of upcoming fires in order", () => {
    const fires = getNextFires("0 9 * * 1", "UTC", 3);
    expect(fires).toHaveLength(3);
    const utcDates = fires.map((f) => new Date(f.utc).getTime());
    expect(utcDates[0]).toBeLessThan(utcDates[1]!);
    expect(utcDates[1]).toBeLessThan(utcDates[2]!);
  });

  describe("local: the fire in the rule's timezone (#1227)", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("carries the zone's offset and changes it across a daylight-saving end", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-10-30T12:00:00Z"));
      const fires = getNextFires("0 12 * * *", "America/New_York", 4);
      expect(fires).toEqual([
        {
          utc: "2026-10-30T16:00:00.000Z",
          local: "2026-10-30T12:00:00.000-04:00",
        },
        {
          utc: "2026-10-31T16:00:00.000Z",
          local: "2026-10-31T12:00:00.000-04:00",
        },
        {
          utc: "2026-11-01T17:00:00.000Z",
          local: "2026-11-01T12:00:00.000-05:00",
        },
        {
          utc: "2026-11-02T17:00:00.000Z",
          local: "2026-11-02T12:00:00.000-05:00",
        },
      ]);
    });

    it("renders a half-hour offset", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-10-24T00:00:00Z"));
      const [fire] = getNextFires("0 9 25 10 *", "Asia/Kolkata", 1);
      expect(fire).toEqual({
        utc: "2026-10-25T03:30:00.000Z",
        local: "2026-10-25T09:00:00.000+05:30",
      });
    });

    it("renders UTC as +00:00, and midnight as 00 and not 24", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-10-24T12:00:00Z"));
      const [fire] = getNextFires("0 0 * * *", "UTC", 1);
      expect(fire).toEqual({
        utc: "2026-10-25T00:00:00.000Z",
        local: "2026-10-25T00:00:00.000+00:00",
      });
    });

    it("renders the stored next fire, which is listed first, in the zone too", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-10-30T12:00:00Z"));
      const stored = new Date("2026-11-01T17:00:00Z");
      const [first] = getNextFires(
        "0 12 * * *",
        "America/New_York",
        2,
        1,
        stored,
      );
      expect(first).toEqual({
        utc: "2026-11-01T17:00:00.000Z",
        local: "2026-11-01T12:00:00.000-05:00",
      });
    });
  });

  describe("minimum interval (ADR-017 Decision A2)", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    const gapsMinutes = (fires: { utc: string }[]): number[] =>
      fires
        .slice(1)
        .map(
          (f, i) => (Date.parse(f.utc) - Date.parse(fires[i]!.utc)) / 60_000,
        );

    it("lists every slot with the default floor of one minute", () => {
      const fires = getNextFires("*/5 * * * *", "UTC", 4);
      expect(gapsMinutes(fires)).toEqual([5, 5, 5]);
    });

    it("thins a rule below the floor to what the tick will fire", () => {
      const fires = getNextFires("*/5 * * * *", "UTC", 4, 60);
      expect(fires).toHaveLength(4);
      expect(gapsMinutes(fires)).toEqual([60, 60, 60]);
    });

    it("leaves a rule that is already at or above the floor unchanged", () => {
      expect(getNextFires("0 9 * * 1", "UTC", 3, 60)).toEqual(
        getNextFires("0 9 * * 1", "UTC", 3),
      );
    });

    it("starts an active rule's list at its stored next fire and phases the rest from it", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-11-30T10:30:00Z"));
      // The last fire was 10:00, so the tick will fire 11:00, then 12:00, then 13:00.
      const stored = new Date("2026-11-30T11:00:00Z");

      const fires = getNextFires("*/5 * * * *", "UTC", 3, 60, stored);

      expect(fires.map((f) => f.utc)).toEqual([
        "2026-11-30T11:00:00.000Z",
        "2026-11-30T12:00:00.000Z",
        "2026-11-30T13:00:00.000Z",
      ]);
    });

    it("lists from now, out of step with a stored fire, when no stored next fire is given", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-11-30T10:30:00Z"));

      const fires = getNextFires("*/5 * * * *", "UTC", 3, 60);

      expect(fires.map((f) => f.utc)).toEqual([
        "2026-11-30T10:35:00.000Z",
        "2026-11-30T11:35:00.000Z",
        "2026-11-30T12:35:00.000Z",
      ]);
    });

    it("lists every slot after the stored next fire at a one-minute floor, and nothing for a count of 0", () => {
      const stored = new Date("2026-11-30T11:00:00Z");

      expect(
        getNextFires("*/5 * * * *", "UTC", 3, 1, stored).map((f) => f.utc),
      ).toEqual([
        "2026-11-30T11:00:00.000Z",
        "2026-11-30T11:05:00.000Z",
        "2026-11-30T11:10:00.000Z",
      ]);
      expect(getNextFires("*/5 * * * *", "UTC", 0, 60, stored)).toEqual([]);
    });

    it("steps in real time across a DST change and stays on the rule's own clock", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-10-31T12:00:00Z"));
      const fires = getNextFires("0 * * * *", "America/New_York", 24, 120);
      expect(gapsMinutes(fires).every((g) => g >= 120)).toBe(true);
      // The clocks went back on 2026-11-01: the list spans both offsets and every fire is on the hour there.
      const minutes = new Intl.DateTimeFormat("en-US", {
        timeZone: "America/New_York",
        minute: "numeric",
      });
      expect(fires.every((f) => minutes.format(new Date(f.utc)) === "0")).toBe(
        true,
      );
    });
  });
});

describe("describeCronExpr", () => {
  it("returns a human-readable description for a valid expression", () => {
    const human = describeCronExpr("0 9 25 * *");
    expect(human).toBeTruthy();
    expect(human?.toLowerCase()).toContain("25");
  });

  it("returns null for an invalid expression instead of throwing", () => {
    expect(describeCronExpr("not a cron")).toBeNull();
  });
});

const MIN = 60_000;
const FROM = new Date("2026-11-30T10:00:00Z");

describe("minimumFireGapMs (ADR-017 Decision A2)", () => {
  it.each([
    ["* * * * *", 1],
    ["*/5 * * * *", 5],
    ["*/15 9-17 * * 1-5", 15],
    ["0 * * * *", 60],
    ["0 9 * * *", 24 * 60],
  ])("reads the closest gap of %s as %i minutes", (expr, minutes) => {
    expect(minimumFireGapMs(expr, "UTC", FROM)).toBe(minutes * MIN);
  });

  it("finds a close pair inside an irregular expression, not just the first gap", () => {
    expect(minimumFireGapMs("0,5 * * * *", "UTC", FROM)).toBe(5 * MIN);
    expect(minimumFireGapMs("0,59 0,23 * * *", "UTC", FROM)).toBe(1 * MIN);
  });

  it("finds a close pair across midnight", () => {
    expect(minimumFireGapMs("30 23,0 * * *", "UTC", FROM)).toBe(60 * MIN);
    expect(minimumFireGapMs("55 23 * * *", "UTC", FROM)).toBe(24 * 60 * MIN);
    expect(minimumFireGapMs("55 23,0 * * *", "UTC", FROM)).toBe(60 * MIN);
  });

  it("finds a burst that only occurs on some days of a sparse expression", () => {
    expect(minimumFireGapMs("*/10 9 1 1 *", "UTC", FROM)).toBe(10 * MIN);
  });

  it("does not see a close pair that only occurs beyond the 400-day sample (the tick's thinning covers it)", () => {
    // The next 29 February is more than 400 days after FROM.
    expect(minimumFireGapMs("0,5 9 29 2 *", "UTC", FROM)).toBeNull();
  });

  it("returns null when the sample holds fewer than two fires", () => {
    expect(minimumFireGapMs("0 9 29 2 *", "UTC", FROM)).toBeNull();
  });

  it("reads gaps as real time across a daylight-saving change", () => {
    const before = new Date("2026-03-07T00:00:00Z");
    expect(minimumFireGapMs("0 2,3 * * *", "America/New_York", before)).toBe(
      60 * MIN,
    );
  });

  it("throws InvalidCronExpressionError for an expression that does not parse", () => {
    expect(() => minimumFireGapMs("not a cron", "UTC", FROM)).toThrow(
      InvalidCronExpressionError,
    );
  });
});

describe("assertMinFireInterval", () => {
  it("accepts an expression at or above the floor", () => {
    expect(() =>
      assertMinFireInterval("0 * * * *", "UTC", 60, FROM),
    ).not.toThrow();
    expect(() =>
      assertMinFireInterval("0 9 * * *", "UTC", 60, FROM),
    ).not.toThrow();
  });

  it("rejects every minute and every 15 minutes under a 60-minute floor", () => {
    expect(() => assertMinFireInterval("* * * * *", "UTC", 60, FROM)).toThrow(
      CronIntervalTooShortError,
    );
    expect(() =>
      assertMinFireInterval("*/15 * * * *", "UTC", 60, FROM),
    ).toThrow(
      /fires every 15 minutes at its closest; the minimum interval is 60 minutes/,
    );
  });

  it("rejects an irregular expression with one close pair", () => {
    expect(() => assertMinFireInterval("0,5 * * * *", "UTC", 60, FROM)).toThrow(
      CronIntervalTooShortError,
    );
  });

  // cron-parser accepts a 6-field (seconds) expression although the spec says 5-field only. Such a
  // rule cannot be stored (the database requires 5 fields), but the interval check refuses an
  // over-frequent one on its own terms, even at the smallest floor.
  it("rejects a seconds-level expression, even when the floor is one minute", () => {
    expect(() => assertMinFireInterval("* * * * * *", "UTC", 1, FROM)).toThrow(
      /fires every 1 second at its closest; the minimum interval is 1 minute/,
    );
    expect(() =>
      assertMinFireInterval("*/30 * * * * *", "UTC", 60, FROM),
    ).toThrow(/fires every 30 seconds at its closest/);
  });

  it("allows every minute when the floor is one minute", () => {
    expect(() =>
      assertMinFireInterval("* * * * *", "UTC", 1, FROM),
    ).not.toThrow();
  });

  it("carries a stable code and the numbers", () => {
    try {
      assertMinFireInterval("*/10 * * * *", "UTC", 30, FROM);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(CronIntervalTooShortError);
      expect((err as CronIntervalTooShortError).code).toBe(
        "CRON_INTERVAL_TOO_SHORT",
      );
      expect((err as CronIntervalTooShortError).gapMs).toBe(10 * MIN);
      expect((err as CronIntervalTooShortError).minMinutes).toBe(30);
    }
  });
});

describe("fireSearchStart", () => {
  const slot = new Date("2026-11-30T10:00:00Z");

  it("starts at the tick when it is later than slot + floor", () => {
    const tick = new Date("2026-11-30T12:30:00Z");
    expect(fireSearchStart(tick, slot, 60)).toEqual(tick);
  });

  it("starts 1 ms before slot + floor when the tick is earlier, so the next slot at that time is found", () => {
    const tick = new Date("2026-11-30T10:00:20Z");
    const start = fireSearchStart(tick, slot, 60);
    expect(start.toISOString()).toBe("2026-11-30T10:59:59.999Z");
    expect(computeNextFireAt("0 * * * *", "UTC", start).toISOString()).toBe(
      "2026-11-30T11:00:00.000Z",
    );
  });

  it("thins a per-minute rule to the floor", () => {
    const tick = new Date("2026-11-30T10:00:20Z");
    const next = computeNextFireAt(
      "* * * * *",
      "UTC",
      fireSearchStart(tick, slot, 60),
    );
    expect(next.toISOString()).toBe("2026-11-30T11:00:00.000Z");
  });

  it("finds the same next fire as searching from the tick when the floor is one minute", () => {
    const tick = new Date("2026-11-30T10:00:20Z");
    const plain = computeNextFireAt("* * * * *", "UTC", tick);
    const floored = computeNextFireAt(
      "* * * * *",
      "UTC",
      fireSearchStart(tick, slot, 1),
    );
    expect(floored).toEqual(plain);
  });
});
