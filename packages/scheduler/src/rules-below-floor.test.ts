import { describe, it, expect } from "vitest";
import {
  findRulesBelowFloor,
  formatBelowFloorLine,
  parseFloorArgs,
  type RuleForFloorCheck,
} from "./rules-below-floor.js";

const FROM = new Date("2026-11-30T10:00:00Z");

const rule = (id: string, cronExpr: string): RuleForFloorCheck => ({
  tenantId: "t-1",
  id,
  name: `rule ${id}`,
  cronExpr,
  timezone: "UTC",
});

describe("findRulesBelowFloor (ADR-017 addendum, C1)", () => {
  it("lists the rules a 60-minute floor would thin, and not the others", () => {
    const found = findRulesBelowFloor(
      [
        rule("every-5", "*/5 * * * *"),
        rule("every-15-office", "*/15 9-17 * * 1-5"),
        rule("irregular", "0,5 * * * *"),
        rule("hourly", "0 * * * *"),
        rule("daily", "0 9 * * *"),
        rule("monthly", "0 9 25 * *"),
      ],
      60,
      FROM,
    );

    expect(found.map((r) => r.id)).toEqual([
      "every-5",
      "every-15-office",
      "irregular",
    ]);
    expect(found.map((r) => r.closestGapMinutes)).toEqual([5, 15, 5]);
    expect(found.every((r) => r.reason === "below")).toBe(true);
  });

  it("uses the floor it is given", () => {
    const rules = [rule("every-5", "*/5 * * * *")];
    expect(findRulesBelowFloor(rules, 5, FROM)).toEqual([]);
    expect(findRulesBelowFloor(rules, 6, FROM)).toHaveLength(1);
  });

  it("reports a stored expression that no longer parses instead of throwing", () => {
    const found = findRulesBelowFloor([rule("broken", "not a cron")], 60, FROM);

    expect(found).toEqual([
      expect.objectContaining({ id: "broken", reason: "unparseable" }),
    ]);
  });

  it("reads a seconds-level expression's gap in seconds (it cannot be stored, but the finder takes whatever it is given)", () => {
    const found = findRulesBelowFloor(
      [rule("secs", "*/30 * * * * *")],
      60,
      FROM,
    );

    expect(found).toHaveLength(1);
    expect(found[0]?.closestGapMinutes).toBe(0.5);
  });

  it("returns nothing for no rules", () => {
    expect(findRulesBelowFloor([], 60, FROM)).toEqual([]);
  });
});

describe("parseFloorArgs (the operator script's flags)", () => {
  it("reads --floor N and --floor=N", () => {
    expect(parseFloorArgs(["--floor", "30"], undefined)).toBe(30);
    expect(parseFloorArgs(["--floor=15"], "45")).toBe(15);
  });

  it("falls back to SCHEDULE_MIN_INTERVAL_MINUTES, then to 60, only when no flag is given", () => {
    expect(parseFloorArgs([], "45")).toBe(45);
    expect(parseFloorArgs([], undefined)).toBe(60);
    expect(parseFloorArgs([], "")).toBe(60);
  });

  it.each([
    [["--floor"], "a bare --floor"],
    [["--floor="], "an empty --floor="],
    [["--floor", "abc"], "a non-number"],
    [["--floor", "0"], "zero"],
    [["--floor", "1381"], "more than 23 hours"],
    [["--floor", "1.5"], "a fraction"],
    [["--flor", "30"], "a misspelt flag"],
    [["30"], "a stray argument"],
  ])("refuses %j (%s) instead of silently using the default", (argv) => {
    expect(() => parseFloorArgs(argv as string[], "45")).toThrow();
  });

  it("refuses an unreadable SCHEDULE_MIN_INTERVAL_MINUTES", () => {
    expect(() => parseFloorArgs([], "soon")).toThrow(
      /SCHEDULE_MIN_INTERVAL_MINUTES must be a whole number/,
    );
  });
});

describe("paused rules in the report", () => {
  it("carries a rule's status through to the result and the printed line", () => {
    const found = findRulesBelowFloor(
      [
        { ...rule("paused-5", "*/5 * * * *"), status: "paused" },
        { ...rule("active-5", "*/5 * * * *"), status: "active" },
      ],
      60,
      FROM,
    );

    expect(found.map((r) => r.status)).toEqual(["paused", "active"]);
    expect(formatBelowFloorLine(found[0]!)).toBe(
      't-1\tpaused-5\t"rule paused-5"\t"*/5 * * * *"\tUTC\tclosest gap 5 min\tpaused\n',
    );
    expect(formatBelowFloorLine(found[1]!).endsWith("\tactive\n")).toBe(true);
  });

  it("prints `unknown` when the status is not known, so every row has the same columns", () => {
    const [found] = findRulesBelowFloor([rule("r", "*/5 * * * *")], 60, FROM);
    expect(formatBelowFloorLine(found!)).toBe(
      't-1\tr\t"rule r"\t"*/5 * * * *"\tUTC\tclosest gap 5 min\tunknown\n',
    );
  });

  it("marks an unparseable stored expression", () => {
    const [found] = findRulesBelowFloor([rule("b", "not a cron")], 60, FROM);
    expect(formatBelowFloorLine(found!)).toContain("\tUNPARSEABLE");
  });
});
