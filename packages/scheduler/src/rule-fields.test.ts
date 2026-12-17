import { describe, expect, it } from "vitest";
import { ScheduleRuleFieldsSchema } from "./rule-fields.js";

describe("shared schedule rule fields (#1300)", () => {
  const base = { name: "Daily round", cronExpr: "0 8 * * *" };

  it("defaults the timezone to UTC and catch-up to off", () => {
    const parsed = ScheduleRuleFieldsSchema.parse(base);
    expect(parsed.timezone).toBe("UTC");
    expect(parsed.catchUp).toBe(false);
  });

  it("trims the name and the description", () => {
    const parsed = ScheduleRuleFieldsSchema.parse({
      ...base,
      name: "  Daily round ",
      description: " every morning ",
    });
    expect(parsed.name).toBe("Daily round");
    expect(parsed.description).toBe("every morning");
  });

  it("refuses a blank name, an over-long name or description, and an empty cron", () => {
    expect(
      ScheduleRuleFieldsSchema.safeParse({ ...base, name: "  " }).success,
    ).toBe(false);
    expect(
      ScheduleRuleFieldsSchema.safeParse({ ...base, name: "n".repeat(201) })
        .success,
    ).toBe(false);
    expect(
      ScheduleRuleFieldsSchema.safeParse({
        ...base,
        description: "d".repeat(2001),
      }).success,
    ).toBe(false);
    expect(
      ScheduleRuleFieldsSchema.safeParse({ ...base, cronExpr: "" }).success,
    ).toBe(false);
  });
});
