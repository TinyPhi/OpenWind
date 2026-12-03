import { describe, it, expect } from "vitest";
import { describeSchedule, scheduleFromCron } from "./whatsapp-preference.js";

describe("scheduleFromCron", () => {
  it.each([
    ["0 10 * * 1", { frequency: "weekly", time: "10:00", dayOfWeek: 1 }],
    ["30 9 * * *", { frequency: "daily", time: "09:30" }],
    ["0 8 1 * *", { frequency: "monthly", time: "08:00", dayOfMonth: 1 }],
    ["*/5 * * * *", null],
    ["0 10 1 * 1", null],
  ])("%s → %o", (cron, schedule) => {
    expect(scheduleFromCron(cron)).toEqual(schedule);
  });
});

describe("describeSchedule", () => {
  it("reads like plain English", () => {
    expect(
      describeSchedule({ frequency: "weekly", time: "10:00", dayOfWeek: 1 }),
    ).toBe("every Monday at 10:00");
    expect(
      describeSchedule({ frequency: "monthly", time: "09:00", dayOfMonth: 1 }),
    ).toBe("on day 1 of each month at 09:00");
  });
});
