import { describe, it, expect } from "vitest";
import {
  WHATSAPP_CONSENT_OFF,
  maskPhone,
  parseSummarySchedule,
  parseWhatsAppConsent,
  parseWhatsAppOrgEnabled,
  summaryScheduleToCron,
} from "./whatsapp-tenant.js";

describe("parseSummarySchedule", () => {
  const config = {
    whatsapp_summary: {
      "u-daily": { frequency: "daily", time: "09:00" },
      "u-weekly": { frequency: "weekly", time: "10:30", dayOfWeek: 1 },
      "u-bad-time": { frequency: "daily", time: "09:15" },
      "u-bad-day": { frequency: "monthly", time: "09:00", dayOfMonth: 31 },
    },
  };

  it("reads a valid schedule", () => {
    expect(parseSummarySchedule(config, "u-weekly")).toEqual({
      frequency: "weekly",
      time: "10:30",
      dayOfWeek: 1,
    });
  });

  it.each(["u-none", "u-bad-time", "u-bad-day"])(
    "returns null (server default) for %s",
    (userId) => {
      expect(parseSummarySchedule(config, userId)).toBeNull();
    },
  );
});

describe("summaryScheduleToCron", () => {
  it.each([
    [{ frequency: "daily", time: "09:00" } as const, "0 9 * * *"],
    [
      { frequency: "weekly", time: "10:30", dayOfWeek: 1 } as const,
      "30 10 * * 1",
    ],
    [
      { frequency: "monthly", time: "08:00", dayOfMonth: 28 } as const,
      "0 8 28 * *",
    ],
    [{ frequency: "off" } as const, null],
  ])("%o → %s", (schedule, cron) => {
    expect(summaryScheduleToCron(schedule)).toBe(cron);
  });
});

describe("parseWhatsAppConsent", () => {
  const config = {
    other_key: 1,
    whatsapp_consent: {
      "u-1": {
        enabled: true,
        phone: "+919876543210",
        updatedAt: "2026-10-28T10:00:00.000Z",
      },
      "u-2": { enabled: "yes" },
    },
  };

  it("reads one user's consent", () => {
    expect(parseWhatsAppConsent(config, "u-1")).toEqual({
      enabled: true,
      phone: "+919876543210",
      updatedAt: "2026-10-28T10:00:00.000Z",
    });
  });

  it.each([
    ["a user with no entry", config, "u-9"],
    ["a malformed entry", config, "u-2"],
    ["no config", undefined, "u-1"],
    ["a non-object config", "nope", "u-1"],
    ["a non-object consent map", { whatsapp_consent: 5 }, "u-1"],
  ])("treats %s as switched off", (_label, value, userId) => {
    expect(parseWhatsAppConsent(value, userId)).toEqual(WHATSAPP_CONSENT_OFF);
  });
});

describe("maskPhone", () => {
  it("keeps only the country code and last four digits", () => {
    expect(maskPhone("+919876543210")).toBe("+91******3210");
  });
});

describe("parseWhatsAppOrgEnabled", () => {
  it.each([
    [null, true],
    [{}, true],
    [{ whatsapp_enabled: true }, true],
    [{ whatsapp_enabled: "no" }, true],
    [{ whatsapp_enabled: false }, false],
  ])("%o → %s (on unless an admin turned it off)", (config, enabled) => {
    expect(parseWhatsAppOrgEnabled(config)).toBe(enabled);
  });
});
