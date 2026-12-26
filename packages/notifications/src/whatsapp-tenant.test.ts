import { describe, it, expect } from "vitest";
import {
  DEFAULT_COMMUNICATION_POLICY,
  WHATSAPP_CONSENT_OFF,
  WHATSAPP_PERSONAL_CONFIG_KEYS,
  maskPhone,
  parseCommunicationPolicy,
  parseWhatsAppTicketNameEnabled,
  whatsAppSendablePhone,
  parseSummarySchedule,
  parseWhatsAppConsent,
  parseWhatsAppConsentCount,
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
    [null, false],
    [{}, false],
    [{ whatsapp_enabled: true }, true],
    [{ whatsapp_enabled: "yes" }, false],
    [{ whatsapp_enabled: false }, false],
  ])("%o → %s (on unless an admin turned it off)", (config, enabled) => {
    expect(parseWhatsAppOrgEnabled(config)).toBe(enabled);
  });
});

describe("parseWhatsAppTicketNameEnabled (ADR-025 OQ-5)", () => {
  it.each([
    [null, false],
    [{}, false],
    [{ whatsapp_ticket_name: "yes" }, false],
    [{ whatsapp_ticket_name: false }, false],
    [{ whatsapp_ticket_name: true }, true],
  ])("%o → %s (off unless an admin turned it on)", (config, enabled) => {
    expect(parseWhatsAppTicketNameEnabled(config)).toBe(enabled);
  });
});

describe("whatsAppSendablePhone", () => {
  const version = DEFAULT_COMMUNICATION_POLICY.version;
  const entry = (patch: Record<string, unknown>) => ({
    enabled: true,
    phone: "+919876543210",
    updatedAt: "2026-12-01T10:00:00.000Z",
    policyVersion: version,
    ...patch,
  });

  it("gives the number of a user who agreed to the current policy and is on", () => {
    expect(
      whatsAppSendablePhone({ whatsapp_consent: { u: entry({}) } }, "u"),
    ).toBe("+919876543210");
  });

  it.each([
    ["withdrew (off)", entry({ enabled: false })],
    ["has no number", entry({ phone: null })],
    ["agreed to an older policy version", entry({ policyVersion: "0" })],
    ["never agreed to any version", entry({ policyVersion: null })],
    [
      "said No thanks",
      entry({ enabled: false, phone: null, declinedPolicyVersion: version }),
    ],
  ])("gives null for a user who %s", (_label, value) => {
    expect(
      whatsAppSendablePhone({ whatsapp_consent: { u: value } }, "u"),
    ).toBeNull();
  });

  it("gives null for a user with no entry, even with the organisation switch on", () => {
    expect(
      whatsAppSendablePhone(
        { whatsapp_enabled: true, whatsapp_consent: {} },
        "u",
      ),
    ).toBeNull();
  });

  it("follows the organisation's own policy version", () => {
    const config = {
      communication_policy: { version: "org-7", text: "Our rules." },
      whatsapp_consent: { u: entry({ policyVersion: "org-7" }) },
    };
    expect(whatsAppSendablePhone(config, "u")).toBe("+919876543210");
  });
});

describe("parseWhatsAppConsentCount (#1407)", () => {
  const on = {
    enabled: true,
    phone: "+15550100001",
    updatedAt: "2026-12-01T10:00:00.000Z",
    policyVersion: DEFAULT_COMMUNICATION_POLICY.version,
  };

  it("counts only users who have WhatsApp on, also while the organisation has it off", () => {
    expect(
      parseWhatsAppConsentCount({
        whatsapp_enabled: false,
        whatsapp_consent: {
          "u-on-1": on,
          "u-on-2": { ...on, phone: "+15550100002" },
          "u-withdrawn": { ...on, enabled: false, phone: null },
          // Asked again by the sign-in pop-up, which opts them in anew.
          "u-old-policy": { ...on, policyVersion: "1" },
          "u-malformed": { enabled: "yes" },
        },
      }),
    ).toBe(2);
  });

  it.each([[undefined], [{}], [{ whatsapp_consent: 5 }]])(
    "is 0 for %o",
    (config) => {
      expect(parseWhatsAppConsentCount(config)).toBe(0);
    },
  );
});

describe("DEFAULT_COMMUNICATION_POLICY (ADR-025 OQ-1 (a))", () => {
  it("says the user can say no and withdraw, not that the organisation decides", () => {
    const text = DEFAULT_COMMUNICATION_POLICY.text;
    expect(text).toMatch(/say no/);
    expect(text).toMatch(/turn WhatsApp alerts off at any time/);
    expect(text).not.toMatch(/organisation decides/);
  });

  it("is used when the organisation has no valid policy of its own", () => {
    expect(
      parseCommunicationPolicy({ communication_policy: { version: "" } }),
    ).toEqual(DEFAULT_COMMUNICATION_POLICY);
  });
});

describe("WHATSAPP_PERSONAL_CONFIG_KEYS", () => {
  it("lists the consent and summary keys that purge strips", () => {
    expect([...WHATSAPP_PERSONAL_CONFIG_KEYS].sort()).toEqual([
      "whatsapp_consent",
      "whatsapp_summary",
    ]);
  });
});
