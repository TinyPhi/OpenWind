import { describe, it, expect } from "vitest";
import {
  EnvSchema,
  supersetErasureMode,
  supersetConfigWarnings,
} from "./env.js";
import { DEV_SUPERSET_DEFAULTS, DEV_METRICS_TOKEN } from "./dev-defaults.js";

// Mirrors vitest.config.ts's fixture, minus RATE_LIMIT_TENANT_PER_MIN — the
// field under test — so each test controls it explicitly or omits it.
const MINIMAL_VALID_ENV = {
  NODE_ENV: "test",
  DATABASE_URL:
    "postgresql://platform:platform_test_password@localhost:5432/platform_test",
  REDIS_URL: "redis://localhost:6379",
  ZITADEL_ISSUER: "http://localhost:8080",
  ZITADEL_AUDIENCE: "platform-api",
  ZITADEL_INTROSPECTION_URL: "http://localhost:8080/oauth/v2/introspect",
  ZITADEL_INTROSPECTION_CLIENT_ID: "test-client-id",
  ZITADEL_INTROSPECTION_CLIENT_SECRET: "test-client-secret",
  NOVU_API_KEY: "test",
  ANTHROPIC_API_KEY: "test",
  OPENBAO_ADDR: "http://localhost:8200",
  OPENBAO_TOKEN: "dev-root-token",
};

describe("IDENTITY_PROVIDER (ADR-032 Decision 6)", () => {
  it("defaults to zitadel, so an existing deployment keeps working", () => {
    expect(EnvSchema.parse(MINIMAL_VALID_ENV).IDENTITY_PROVIDER).toBe(
      "zitadel",
    );
  });

  it("accepts zitadel and refuses any other value instead of falling back", () => {
    expect(
      EnvSchema.parse({ ...MINIMAL_VALID_ENV, IDENTITY_PROVIDER: "zitadel" })
        .IDENTITY_PROVIDER,
    ).toBe("zitadel");
    for (const bad of ["", "oidc", "Zitadel", "none"]) {
      expect(
        EnvSchema.safeParse({ ...MINIMAL_VALID_ENV, IDENTITY_PROVIDER: bad })
          .success,
      ).toBe(false);
    }
  });
});

describe("NOTIFICATION_PROVIDER", () => {
  const { NOVU_API_KEY: _key, ...WITHOUT_KEY } = MINIMAL_VALID_ENV;
  const NOVU = {
    ...WITHOUT_KEY,
    NOTIFICATION_PROVIDER: "novu",
    NOVU_API_URL: "https://api.novu.co",
    NOVU_API_KEY: "made-up",
  };

  it("defaults to the delivery service and needs no Novu key", () => {
    for (const NOTIFICATION_PROVIDER of [undefined, ""]) {
      const parsed = EnvSchema.parse({ ...WITHOUT_KEY, NOTIFICATION_PROVIDER });
      expect(parsed.NOTIFICATION_PROVIDER).toBe("service");
    }
  });

  it("treats an empty service address as unset, as .env.example ships it", () => {
    expect(
      EnvSchema.parse({ ...WITHOUT_KEY, NOTIFICATION_SERVICE_URL: "" })
        .NOTIFICATION_SERVICE_URL,
    ).toBeUndefined();
  });

  it("refuses an unknown provider", () => {
    expect(
      EnvSchema.safeParse({ ...NOVU, NOTIFICATION_PROVIDER: "smtp" }).success,
    ).toBe(false);
  });

  it("requires the address and the key for novu, and names the one that is missing", () => {
    expect(EnvSchema.parse(NOVU).NOVU_WORKFLOW_ID).toBe(
      "openwind-notification",
    );
    for (const key of ["NOVU_API_URL", "NOVU_API_KEY"]) {
      const result = EnvSchema.safeParse({ ...NOVU, [key]: "" });
      expect(result.success).toBe(false);
      expect(JSON.stringify(result.error?.issues)).toContain(key);
    }
  });

  it("requires https in production, except for a service on the same Docker network", () => {
    const at = (NOVU_API_URL: string) =>
      EnvSchema.safeParse({ ...PRODUCTION_ENV, ...NOVU_ONLY, NOVU_API_URL })
        .success;
    const NOVU_ONLY = {
      NOTIFICATION_PROVIDER: "novu",
      NOVU_API_KEY: "made-up",
    };
    expect(at("https://api.novu.co")).toBe(true);
    expect(at("http://novu-api:3000")).toBe(true);
    expect(at("HTTPS://api.novu.co")).toBe(true);
    expect(at("http://novu.example.com")).toBe(false);
    expect(at("http://[2001:db8::1]:3000")).toBe(false);
    expect(at("ftp://novu-api")).toBe(false);
  });
});

describe("SUPERSET_REDIS_URL (#728)", () => {
  it("is optional, so the cache flush is off unless configured", () => {
    expect(
      EnvSchema.parse(MINIMAL_VALID_ENV).SUPERSET_REDIS_URL,
    ).toBeUndefined();
  });

  it("accepts a url and rejects anything else", () => {
    const ok = EnvSchema.parse({
      ...MINIMAL_VALID_ENV,
      SUPERSET_REDIS_URL: "redis://redis:6379/2",
    });
    expect(ok.SUPERSET_REDIS_URL).toBe("redis://redis:6379/2");
    expect(
      EnvSchema.safeParse({ ...MINIMAL_VALID_ENV, SUPERSET_REDIS_URL: "nope" })
        .success,
    ).toBe(false);
  });
});

describe("Superset erasure mode (#728, D8)", () => {
  const parse = (extra: Record<string, string>) =>
    EnvSchema.parse({ ...MINIMAL_VALID_ENV, ...extra });

  it("treats an unset or empty OAuth client id as Stage 2 off", () => {
    expect(parse({}).SUPERSET_OAUTH_CLIENT_ID).toBeUndefined();
    expect(
      parse({ SUPERSET_OAUTH_CLIENT_ID: "" }).SUPERSET_OAUTH_CLIENT_ID,
    ).toBeUndefined();
    expect(
      parse({ SUPERSET_OAUTH_CLIENT_ID: "  " }).SUPERSET_OAUTH_CLIENT_ID,
    ).toBeUndefined();
  });

  it("defaults SUPERSET_DEPLOYMENT to off and rejects a typo", () => {
    expect(parse({}).SUPERSET_DEPLOYMENT).toBe("off");
    expect(parse({ SUPERSET_DEPLOYMENT: "on" }).SUPERSET_DEPLOYMENT).toBe("on");
    expect(
      EnvSchema.safeParse({ ...MINIMAL_VALID_ENV, SUPERSET_DEPLOYMENT: "yes" })
        .success,
    ).toBe(false);
  });

  it("follows the flag: off is off, on is full with an OAuth client id and cache-only without", () => {
    const mode = (extra: Record<string, string>) =>
      supersetErasureMode(parse(extra));
    expect(mode({})).toBe("off");
    expect(mode({ SUPERSET_OAUTH_CLIENT_ID: "abc" })).toBe("off");
    expect(mode({ SUPERSET_DEPLOYMENT: "on" })).toBe("cache-only");
    expect(
      mode({ SUPERSET_DEPLOYMENT: "on", SUPERSET_OAUTH_CLIENT_ID: "abc" }),
    ).toBe("full");
    expect(
      mode({ SUPERSET_DEPLOYMENT: "on", SUPERSET_OAUTH_CLIENT_ID: "" }),
    ).toBe("cache-only");
  });

  it("warns about the deprecated setting and about an OAuth client id with the flag off", () => {
    expect(supersetConfigWarnings(parse({}))).toEqual([]);
    expect(
      supersetConfigWarnings(parse({ SUPERSET_ERASURE_ENABLED: "false" })),
    ).toEqual([expect.stringContaining("SUPERSET_ERASURE_ENABLED")]);
    expect(
      supersetConfigWarnings(parse({ SUPERSET_OAUTH_CLIENT_ID: "abc" })),
    ).toEqual([expect.stringContaining("SUPERSET_DEPLOYMENT is off")]);
    expect(
      supersetConfigWarnings(
        parse({ SUPERSET_DEPLOYMENT: "on", SUPERSET_OAUTH_CLIENT_ID: "abc" }),
      ),
    ).toEqual([]);
  });

  it("defaults the self-check interval to 15 minutes and the result TTL to 30, TTL at least twice the interval", () => {
    const v = parse({});
    expect(v.SUPERSET_SELFCHECK_INTERVAL_MINUTES).toBe(15);
    expect(v.SUPERSET_SELFCHECK_TTL_MINUTES).toBe(30);
    expect(
      EnvSchema.safeParse({
        ...MINIMAL_VALID_ENV,
        SUPERSET_SELFCHECK_INTERVAL_MINUTES: "20",
        SUPERSET_SELFCHECK_TTL_MINUTES: "30",
      }).success,
    ).toBe(false);
    expect(
      EnvSchema.safeParse({
        ...MINIMAL_VALID_ENV,
        SUPERSET_SELFCHECK_INTERVAL_MINUTES: "15",
        SUPERSET_SELFCHECK_TTL_MINUTES: "30",
      }).success,
    ).toBe(true);
  });
});

describe("REDIS_CACHE_URL (#1013)", () => {
  it("is optional, so one Redis still works for dev", () => {
    expect(EnvSchema.parse(MINIMAL_VALID_ENV).REDIS_CACHE_URL).toBeUndefined();
  });

  it("accepts a url and rejects anything else", () => {
    const ok = EnvSchema.parse({
      ...MINIMAL_VALID_ENV,
      REDIS_CACHE_URL: "redis://redis-cache:6379",
    });
    expect(ok.REDIS_CACHE_URL).toBe("redis://redis-cache:6379");
    expect(
      EnvSchema.safeParse({ ...MINIMAL_VALID_ENV, REDIS_CACHE_URL: "nope" })
        .success,
    ).toBe(false);
  });
});

describe("retention bounds and the shorten confirmation (#637)", () => {
  it("default to the sweep's long-standing ranges and to requiring confirmation", () => {
    const p = EnvSchema.parse(MINIMAL_VALID_ENV);
    expect([p.RETENTION_DAYS_MIN, p.RETENTION_DAYS_MAX]).toEqual([7, 3650]);
    expect([
      p.RETENTION_COMMENT_DAYS_MIN,
      p.RETENTION_COMMENT_DAYS_MAX,
    ]).toEqual([30, 3650]);
    expect([
      p.RETENTION_EVIDENCE_DAYS_MIN,
      p.RETENTION_EVIDENCE_DAYS_MAX,
    ]).toEqual([365, 7300]);
    expect(p.RETENTION_REQUIRE_SHORTEN_CONFIRM).toBe(true);
  });

  it("accept a changed range that still contains the default", () => {
    const p = EnvSchema.parse({
      ...MINIMAL_VALID_ENV,
      RETENTION_DAYS_MIN: "30",
      RETENTION_DAYS_MAX: "1000",
    });
    expect([p.RETENTION_DAYS_MIN, p.RETENTION_DAYS_MAX]).toEqual([30, 1000]);
  });

  it.each([
    [
      "a minimum above its maximum",
      { RETENTION_DAYS_MIN: "500", RETENTION_DAYS_MAX: "100" },
    ],
    ["a default below the range", { RETENTION_DAYS_MIN: "100" }],
    ["a default above the range", { RETENTION_DAYS_MAX: "60" }],
    [
      "a comment default outside its range",
      { RETENTION_COMMENT_DAYS_MIN: "400" },
    ],
    [
      "an evidence default outside its range",
      { RETENTION_EVIDENCE_DAYS_MAX: "2000" },
    ],
    ["a bound below 1 day", { RETENTION_DAYS_MIN: "0" }],
    ["a bound above 100 years", { RETENTION_DAYS_MAX: "36501" }],
  ])("reject %s", (_label, extra) => {
    expect(() => EnvSchema.parse({ ...MINIMAL_VALID_ENV, ...extra })).toThrow();
  });

  it("turns the confirmation off only for the literal false", () => {
    const off = EnvSchema.parse({
      ...MINIMAL_VALID_ENV,
      RETENTION_REQUIRE_SHORTEN_CONFIRM: "false",
    });
    expect(off.RETENTION_REQUIRE_SHORTEN_CONFIRM).toBe(false);
    for (const v of ["true", "flase", "0", ""]) {
      expect(
        EnvSchema.parse({
          ...MINIMAL_VALID_ENV,
          RETENTION_REQUIRE_SHORTEN_CONFIRM: v,
        }).RETENTION_REQUIRE_SHORTEN_CONFIRM,
      ).toBe(true);
    }
  });
});

describe("DEMO_PACKS_DIR (docs/specs/demo-packs.md)", () => {
  it("defaults to demo-packs", () => {
    expect(EnvSchema.parse(MINIMAL_VALID_ENV).DEMO_PACKS_DIR).toBe(
      "demo-packs",
    );
  });

  it("accepts an override and rejects an empty value", () => {
    expect(
      EnvSchema.parse({ ...MINIMAL_VALID_ENV, DEMO_PACKS_DIR: "/srv/packs" })
        .DEMO_PACKS_DIR,
    ).toBe("/srv/packs");
    expect(() =>
      EnvSchema.parse({ ...MINIMAL_VALID_ENV, DEMO_PACKS_DIR: "" }),
    ).toThrow();
  });
});

describe("SCHEDULE_MIN_INTERVAL_MINUTES (ADR-017 Decision A2)", () => {
  it("defaults to 60", () => {
    expect(
      EnvSchema.parse(MINIMAL_VALID_ENV).SCHEDULE_MIN_INTERVAL_MINUTES,
    ).toBe(60);
  });

  it("accepts a whole number of minutes from 1 to 1380 (23 hours)", () => {
    for (const value of ["1", "15", "1380"]) {
      expect(
        EnvSchema.parse({
          ...MINIMAL_VALID_ENV,
          SCHEDULE_MIN_INTERVAL_MINUTES: value,
        }).SCHEDULE_MIN_INTERVAL_MINUTES,
      ).toBe(Number(value));
    }
  });

  it.each(["0", "-5", "1381", "1440", "1.5", "abc"])("rejects %s", (value) => {
    expect(
      EnvSchema.safeParse({
        ...MINIMAL_VALID_ENV,
        SCHEDULE_MIN_INTERVAL_MINUTES: value,
      }).success,
    ).toBe(false);
  });
});

describe("RATE_LIMIT_TENANT_PER_MIN", () => {
  it("defaults to 600 when absent from the environment", () => {
    const parsed = EnvSchema.parse(MINIMAL_VALID_ENV);
    expect(parsed.RATE_LIMIT_TENANT_PER_MIN).toBe(600);
  });

  it("still honors an explicit override", () => {
    const parsed = EnvSchema.parse({
      ...MINIMAL_VALID_ENV,
      RATE_LIMIT_TENANT_PER_MIN: "1200",
    });
    expect(parsed.RATE_LIMIT_TENANT_PER_MIN).toBe(1200);
  });
});

describe("API_BODY_LIMIT_BYTES (#1012)", () => {
  it("defaults to 2 MiB and honors an override", () => {
    expect(EnvSchema.parse(MINIMAL_VALID_ENV).API_BODY_LIMIT_BYTES).toBe(
      2 * 1024 * 1024,
    );
    expect(
      EnvSchema.parse({ ...MINIMAL_VALID_ENV, API_BODY_LIMIT_BYTES: "4096" })
        .API_BODY_LIMIT_BYTES,
    ).toBe(4096);
  });

  it("refuses a limit too small to carry a request", () => {
    expect(() =>
      EnvSchema.parse({ ...MINIMAL_VALID_ENV, API_BODY_LIMIT_BYTES: "10" }),
    ).toThrow();
  });
});

describe("platform_admin step-up MFA settings (ADR-022, #865, #801)", () => {
  it("default to a 5-minute freshness window and a 30-second resend cooldown", () => {
    const parsed = EnvSchema.parse(MINIMAL_VALID_ENV);
    expect(parsed.PLATFORM_ADMIN_MFA_FRESH_WINDOW_SECONDS).toBe(300);
    expect(parsed.PLATFORM_ADMIN_MFA_RESEND_COOLDOWN_SECONDS).toBe(30);
  });

  it("accept explicit values from the environment as strings", () => {
    const parsed = EnvSchema.parse({
      ...MINIMAL_VALID_ENV,
      PLATFORM_ADMIN_MFA_FRESH_WINDOW_SECONDS: "600",
      PLATFORM_ADMIN_MFA_RESEND_COOLDOWN_SECONDS: "60",
    });
    expect(parsed.PLATFORM_ADMIN_MFA_FRESH_WINDOW_SECONDS).toBe(600);
    expect(parsed.PLATFORM_ADMIN_MFA_RESEND_COOLDOWN_SECONDS).toBe(60);
  });

  it.each([
    ["PLATFORM_ADMIN_MFA_FRESH_WINDOW_SECONDS", "59"],
    ["PLATFORM_ADMIN_MFA_FRESH_WINDOW_SECONDS", "901"],
    ["PLATFORM_ADMIN_MFA_FRESH_WINDOW_SECONDS", "0"],
    ["PLATFORM_ADMIN_MFA_FRESH_WINDOW_SECONDS", "2.5"],
    ["PLATFORM_ADMIN_MFA_RESEND_COOLDOWN_SECONDS", "4"],
    ["PLATFORM_ADMIN_MFA_RESEND_COOLDOWN_SECONDS", "301"],
  ])(
    "reject %s=%s, so the step-up cannot be switched off or stretched into the long window",
    (key, value) => {
      expect(() =>
        EnvSchema.parse({ ...MINIMAL_VALID_ENV, [key]: value }),
      ).toThrow();
    },
  );
});

describe("platform_admin MFA timings (#929)", () => {
  it("default to the values that were hardcoded: 12h session, 10-minute code, 5 attempts", () => {
    const parsed = EnvSchema.parse(MINIMAL_VALID_ENV);
    expect(parsed.PLATFORM_ADMIN_MFA_VERIFIED_TTL_SECONDS).toBe(43200);
    expect(parsed.PLATFORM_ADMIN_MFA_CODE_TTL_SECONDS).toBe(600);
    expect(parsed.PLATFORM_ADMIN_MFA_MAX_VERIFY_ATTEMPTS).toBe(5);
  });

  it("accept explicit in-bounds values as strings", () => {
    const parsed = EnvSchema.parse({
      ...MINIMAL_VALID_ENV,
      PLATFORM_ADMIN_MFA_VERIFIED_TTL_SECONDS: "3600",
      PLATFORM_ADMIN_MFA_CODE_TTL_SECONDS: "300",
      PLATFORM_ADMIN_MFA_MAX_VERIFY_ATTEMPTS: "3",
    });
    expect(parsed.PLATFORM_ADMIN_MFA_VERIFIED_TTL_SECONDS).toBe(3600);
    expect(parsed.PLATFORM_ADMIN_MFA_CODE_TTL_SECONDS).toBe(300);
    expect(parsed.PLATFORM_ADMIN_MFA_MAX_VERIFY_ATTEMPTS).toBe(3);
  });

  it.each([
    ["PLATFORM_ADMIN_MFA_VERIFIED_TTL_SECONDS", "899"],
    ["PLATFORM_ADMIN_MFA_VERIFIED_TTL_SECONDS", "86401"],
    ["PLATFORM_ADMIN_MFA_CODE_TTL_SECONDS", "59"],
    ["PLATFORM_ADMIN_MFA_CODE_TTL_SECONDS", "1801"],
    ["PLATFORM_ADMIN_MFA_MAX_VERIFY_ATTEMPTS", "0"],
    ["PLATFORM_ADMIN_MFA_MAX_VERIFY_ATTEMPTS", "6"],
    ["PLATFORM_ADMIN_MFA_MAX_VERIFY_ATTEMPTS", "2.5"],
  ])("reject %s=%s", (key, value) => {
    expect(() =>
      EnvSchema.parse({ ...MINIMAL_VALID_ENV, [key]: value }),
    ).toThrow();
  });

  it("rejects a fresh window longer than the verified session", () => {
    expect(() =>
      EnvSchema.parse({
        ...MINIMAL_VALID_ENV,
        PLATFORM_ADMIN_MFA_VERIFIED_TTL_SECONDS: "900",
        PLATFORM_ADMIN_MFA_FRESH_WINDOW_SECONDS: "901",
      }),
    ).toThrow();
  });

  it("rejects a code lifetime longer than the verified session", () => {
    expect(() =>
      EnvSchema.parse({
        ...MINIMAL_VALID_ENV,
        PLATFORM_ADMIN_MFA_VERIFIED_TTL_SECONDS: "900",
        PLATFORM_ADMIN_MFA_CODE_TTL_SECONDS: "1200",
      }),
    ).toThrow(/must not exceed PLATFORM_ADMIN_MFA_VERIFIED_TTL_SECONDS/);
  });
});

describe("PLATFORM_ADMIN_MFA_DEV_BYPASS", () => {
  it.each([
    [undefined, false],
    ["", false],
    ["false", false],
    ["0", false],
    ["no", false],
    ["TRUE", false],
    ["true", true],
  ])(
    "%s -> %s (only the literal 'true' turns the bypass on)",
    (value, expected) => {
      const parsed = EnvSchema.parse(
        value === undefined
          ? MINIMAL_VALID_ENV
          : { ...MINIMAL_VALID_ENV, PLATFORM_ADMIN_MFA_DEV_BYPASS: value },
      );
      expect(parsed.PLATFORM_ADMIN_MFA_DEV_BYPASS).toBe(expected);
    },
  );

  it("is still refused in production", () => {
    expect(() =>
      EnvSchema.parse({
        ...MINIMAL_VALID_ENV,
        NODE_ENV: "production",
        PLATFORM_ADMIN_MFA_DEV_BYPASS: "true",
      }),
    ).toThrow(/PLATFORM_ADMIN_MFA_DEV_BYPASS must not be true in production/);
  });
});

describe("WhatsApp alerts through NMS", () => {
  const ON = {
    ...MINIMAL_VALID_ENV,
    NOTIFY_WHATSAPP_ENABLED: "true",
    NOTIFY_BASE_URL: "https://notify.example.test",
  };

  it("is off by default", () => {
    const env = EnvSchema.parse(MINIMAL_VALID_ENV);
    expect(env.NOTIFY_WHATSAPP_ENABLED).toBe(false);
    expect(env.NOTIFY_BASE_URL).toBeUndefined();
  });

  it("has no server-wide provider key, sender number or template list (ADR-025 Decision 6)", () => {
    const env = EnvSchema.parse(ON) as Record<string, unknown>;
    for (const removed of [
      "NOTIFY_WABA_ACCESS_TOKEN",
      "NOTIFY_WHATSAPP_SENDER_NUMBER",
      "NOTIFY_WHATSAPP_TEMPLATES",
    ]) {
      expect(env).not.toHaveProperty(removed);
    }
  });

  it("collects alerts per person for 2 minutes, bundles 5 or more, and spaces sends 6s apart by default", () => {
    const env = EnvSchema.parse(MINIMAL_VALID_ENV);
    expect(env.NOTIFY_WHATSAPP_BUNDLE_WINDOW_SECONDS).toBe(120);
    expect(env.NOTIFY_WHATSAPP_BUNDLE_THRESHOLD).toBe(5);
    expect(env.NOTIFY_WHATSAPP_SEND_GAP_SECONDS).toBe(6);
    expect(
      EnvSchema.parse({
        ...MINIMAL_VALID_ENV,
        NOTIFY_WHATSAPP_BUNDLE_WINDOW_SECONDS: "0",
      }).NOTIFY_WHATSAPP_BUNDLE_WINDOW_SECONDS,
    ).toBe(0);
  });

  it.each([
    ["NOTIFY_WHATSAPP_BUNDLE_WINDOW_SECONDS", "-1"],
    ["NOTIFY_WHATSAPP_BUNDLE_WINDOW_SECONDS", "3601"],
    ["NOTIFY_WHATSAPP_BUNDLE_THRESHOLD", "1"],
    ["NOTIFY_WHATSAPP_BUNDLE_THRESHOLD", "101"],
    ["NOTIFY_WHATSAPP_SEND_GAP_SECONDS", "61"],
    ["NOTIFY_WHATSAPP_SEND_GAP_SECONDS", "2.5"],
  ])("rejects %s=%s", (key, value) => {
    expect(
      EnvSchema.safeParse({ ...MINIMAL_VALID_ENV, [key]: value }).success,
    ).toBe(false);
  });

  it("needs the base URL when switched on", () => {
    expect(EnvSchema.parse(ON).NOTIFY_WHATSAPP_ENABLED).toBe(true);
    const { NOTIFY_BASE_URL: _url, ...noUrl } = ON;
    expect(EnvSchema.safeParse(noUrl).success).toBe(false);
  });

  it("reads an empty base URL as not set, as .env.example ships it", () => {
    expect(
      EnvSchema.parse({ ...MINIMAL_VALID_ENV, NOTIFY_BASE_URL: "" })
        .NOTIFY_BASE_URL,
    ).toBeUndefined();
  });

  it("still needs a base URL when switched on and the URL is empty", () => {
    expect(EnvSchema.safeParse({ ...ON, NOTIFY_BASE_URL: "" }).success).toBe(
      false,
    );
  });

  it("still refuses a base URL that is not a URL", () => {
    expect(
      EnvSchema.safeParse({ ...MINIMAL_VALID_ENV, NOTIFY_BASE_URL: "notify" })
        .success,
    ).toBe(false);
  });

  it("refuses a plain http base URL", () => {
    expect(
      EnvSchema.safeParse({
        ...ON,
        NOTIFY_BASE_URL: "http://notify.example.test",
      }).success,
    ).toBe(false);
  });

  it("limits a ticket to one alert per 15 minutes by default", () => {
    expect(EnvSchema.parse(ON).NOTIFY_WHATSAPP_COOLDOWN_MINUTES).toBe(15);
    expect(
      EnvSchema.parse({ ...ON, NOTIFY_WHATSAPP_COOLDOWN_MINUTES: "0" })
        .NOTIFY_WHATSAPP_COOLDOWN_MINUTES,
    ).toBe(0);
    expect(
      EnvSchema.safeParse({ ...ON, NOTIFY_WHATSAPP_COOLDOWN_MINUTES: "-1" })
        .success,
    ).toBe(false);
  });

  it("sends the summary every Monday 10:00 UTC by default", () => {
    const env = EnvSchema.parse(ON);
    expect(env.NOTIFY_WHATSAPP_SUMMARY_CRON).toBe("0 10 * * 1");
    expect(env.NOTIFY_WHATSAPP_SUMMARY_TIMEZONE).toBe("UTC");
    expect(
      EnvSchema.parse({
        ...ON,
        NOTIFY_WHATSAPP_SUMMARY_TIMEZONE: "Asia/Kolkata",
      }).NOTIFY_WHATSAPP_SUMMARY_TIMEZONE,
    ).toBe("Asia/Kolkata");
  });

  it("rejects a summary schedule that isn't a 5-field cron or a real timezone", () => {
    expect(
      EnvSchema.safeParse({
        ...ON,
        NOTIFY_WHATSAPP_SUMMARY_CRON: "every monday",
      }).success,
    ).toBe(false);
    expect(
      EnvSchema.safeParse({ ...ON, NOTIFY_WHATSAPP_SUMMARY_TIMEZONE: "India" })
        .success,
    ).toBe(false);
  });

  it("only accepts true or false for the switch", () => {
    expect(
      EnvSchema.safeParse({ ...ON, NOTIFY_WHATSAPP_ENABLED: "yes" }).success,
    ).toBe(false);
  });

  it("refuses to switch it on in production unless secrets come from OpenBao (ADR-025 plan item 11)", () => {
    const result = EnvSchema.safeParse({
      ...ON,
      NODE_ENV: "production",
      SECRETS_PROVIDER: "local",
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => i.message)).toContain(
      "NOTIFY_WHATSAPP_ENABLED=true needs SECRETS_PROVIDER=openbao in production",
    );
  });

  it("accepts it in production with OpenBao", () => {
    // PRODUCTION_ENV (below) is an otherwise complete production env.
    expect(
      EnvSchema.safeParse({
        ...PRODUCTION_ENV,
        NOTIFY_WHATSAPP_ENABLED: "true",
        NOTIFY_BASE_URL: "https://notify.example.test",
      }).success,
    ).toBe(true);
  });

  it("allows it outside production with the local secrets provider", () => {
    expect(
      EnvSchema.safeParse({ ...ON, SECRETS_PROVIDER: "local" }).success,
    ).toBe(true);
  });
});

describe("OPS_ALERT_EMAIL", () => {
  it.each([undefined, "", "ops@example.com", "a@example.com, b@example.com"])(
    "accepts %s",
    (value) => {
      expect(() =>
        EnvSchema.parse(
          value === undefined
            ? MINIMAL_VALID_ENV
            : { ...MINIMAL_VALID_ENV, OPS_ALERT_EMAIL: value },
        ),
      ).not.toThrow();
    },
  );

  it.each(["not-an-email", "ops@example.com, nope"])("rejects %s", (value) => {
    expect(() =>
      EnvSchema.parse({ ...MINIMAL_VALID_ENV, OPS_ALERT_EMAIL: value }),
    ).toThrow(/OPS_ALERT_EMAIL/);
  });
});

describe("MANDATORY_FIELDS_MODE", () => {
  it("defaults to enforce", () => {
    expect(EnvSchema.parse(MINIMAL_VALID_ENV).MANDATORY_FIELDS_MODE).toBe(
      "enforce",
    );
  });

  it("accepts log as an emergency switch and rejects anything else", () => {
    expect(
      EnvSchema.parse({
        ...MINIMAL_VALID_ENV,
        MANDATORY_FIELDS_MODE: "log",
      }).MANDATORY_FIELDS_MODE,
    ).toBe("log");
    expect(() =>
      EnvSchema.parse({
        ...MINIMAL_VALID_ENV,
        MANDATORY_FIELDS_MODE: "strict",
      }),
    ).toThrow();
  });
});

describe("SECRETS_PROVIDER", () => {
  it("defaults to openbao and requires OPENBAO_ADDR", () => {
    const parsed = EnvSchema.parse(MINIMAL_VALID_ENV);
    expect(parsed.SECRETS_PROVIDER).toBe("openbao");

    const invalidEnv = { ...MINIMAL_VALID_ENV };
    delete (invalidEnv as Record<string, unknown>).OPENBAO_ADDR;
    expect(() => EnvSchema.parse(invalidEnv)).toThrow();
  });

  it("allows setting SECRETS_PROVIDER to local, bypassing OpenBao checks", () => {
    const localEnv = {
      ...MINIMAL_VALID_ENV,
      SECRETS_PROVIDER: "local",
    };
    delete (localEnv as Record<string, unknown>).OPENBAO_ADDR;
    delete (localEnv as Record<string, unknown>).OPENBAO_TOKEN;

    const parsed = EnvSchema.parse(localEnv);
    expect(parsed.SECRETS_PROVIDER).toBe("local");
  });
});

describe("TELEMETRY", () => {
  it("defaults TELEMETRY_ENABLED to false when absent", () => {
    const parsed = EnvSchema.parse(MINIMAL_VALID_ENV);
    expect(parsed.TELEMETRY_ENABLED).toBe(false);
  });

  it("coerces TELEMETRY_ENABLED string 'true' to boolean true", () => {
    const parsed = EnvSchema.parse({
      ...MINIMAL_VALID_ENV,
      TELEMETRY_ENABLED: "true",
    });
    expect(parsed.TELEMETRY_ENABLED).toBe(true);
  });
});

describe("ERROR_TRACKING", () => {
  it("defaults ERROR_TRACKING_PROVIDER to 'none' when absent", () => {
    const parsed = EnvSchema.parse(MINIMAL_VALID_ENV);
    expect(parsed.ERROR_TRACKING_PROVIDER).toBe("none");
    expect(parsed.SENTRY_DSN).toBeUndefined();
  });

  it("fails validation when provider is sentry but SENTRY_DSN is absent", () => {
    const invalidEnv = {
      ...MINIMAL_VALID_ENV,
      ERROR_TRACKING_PROVIDER: "sentry",
    };
    expect(() => EnvSchema.parse(invalidEnv)).toThrow();
  });

  it("succeeds validation when provider is sentry and SENTRY_DSN is present", () => {
    const validEnv = {
      ...MINIMAL_VALID_ENV,
      ERROR_TRACKING_PROVIDER: "sentry",
      SENTRY_DSN: "https://examplePublicKey@o0.ingest.sentry.io/0",
    };
    const parsed = EnvSchema.parse(validEnv);
    expect(parsed.ERROR_TRACKING_PROVIDER).toBe("sentry");
    expect(parsed.SENTRY_DSN).toBe(
      "https://examplePublicKey@o0.ingest.sentry.io/0",
    );
  });
});

// ─── Reporting (3G) — Superset secret guards ────────────────────────────────
//
// These are the first production-default guards in this suite. The reporting
// spec's §S threat model claims "forge a pass offline using a default signing
// secret" is blocked by exactly these refines, so a regression here silently
// turns a documented mitigation into a false claim.
//
// Every case below starts from a production env that is otherwise completely
// valid, and changes one value. Without that, a test could pass because some
// unrelated production rule threw — proving nothing about the guard under test.
const { OPENBAO_TOKEN: _devToken, ...MINIMAL_WITHOUT_TOKEN } =
  MINIMAL_VALID_ENV;
const PRODUCTION_ENV = {
  ...MINIMAL_WITHOUT_TOKEN,
  NODE_ENV: "production",
  // Production OpenBao: AppRole over https, never a static token (ADR-023).
  OPENBAO_ADDR: "https://openbao.example.com:8200",
  OPENBAO_ROLE_ID: "role-id",
  OPENBAO_SECRET_ID: "secret-id",
  METRICS_TOKEN: "a-real-metrics-token",
  // Required in production by an existing refine; unrelated to Superset, but
  // absent it every parse below would throw for the wrong reason.
  CORS_ORIGIN: "https://app.example.com",
  // Non-default Superset values, so only the field under test is at fault.
  // 32+ characters: production requires it of both signing keys.
  SUPERSET_SECRET_KEY: "a-real-secret-key-of-at-least-32-chars",
  SUPERSET_GUEST_TOKEN_SECRET: "a-real-guest-token-secret-32-chars-min",
  SUPERSET_SERVICE_ACCOUNT_PASSWORD: "a-real-service-account-password",
  SUPERSET_ADMIN_PASSWORD: "a-real-admin-password",
  SUPERSET_SITE_URL: "https://reporting.example.com",
  SUPERSET_INTERNAL_URL: "http://superset:8088",
};

describe("Superset secrets — production default guards", () => {
  it("accepts a production env where every Superset secret is set to a real value", () => {
    const parsed = EnvSchema.parse(PRODUCTION_ENV);
    expect(parsed.NODE_ENV).toBe("production");
    expect(parsed.SUPERSET_SECRET_KEY).toBe(
      "a-real-secret-key-of-at-least-32-chars",
    );
  });

  it.each(Object.keys(DEV_SUPERSET_DEFAULTS))(
    "rejects an empty %s in any environment",
    (varName) => {
      // Empty is not the dev default, so without a length check it would
      // pass the production guards and reach Superset as an empty secret.
      expect(() =>
        EnvSchema.parse({ ...PRODUCTION_ENV, [varName]: "" }),
      ).toThrow(new RegExp(varName));
      expect(() =>
        EnvSchema.parse({ ...MINIMAL_VALID_ENV, [varName]: "" }),
      ).toThrow(new RegExp(varName));
    },
  );

  it.each(["SUPERSET_SECRET_KEY", "SUPERSET_GUEST_TOKEN_SECRET"])(
    "rejects a %s shorter than 32 characters in production",
    (varName) => {
      expect(() =>
        EnvSchema.parse({ ...PRODUCTION_ENV, [varName]: "x".repeat(31) }),
      ).toThrow(new RegExp(`${varName} must be at least 32 characters`));
      expect(
        EnvSchema.parse({ ...PRODUCTION_ENV, [varName]: "x".repeat(32) }),
      ).toBeTruthy();
    },
  );

  it.each(Object.entries(DEV_SUPERSET_DEFAULTS))(
    "rejects %s when it is still the development default in production",
    (varName, devDefault) => {
      // Asserting the variable's own name appears in the error, not just that
      // *something* threw: a bare .toThrow() would pass even if an unrelated
      // production rule was the one rejecting, which would leave this guard
      // untested while looking green.
      expect(() =>
        EnvSchema.parse({ ...PRODUCTION_ENV, [varName]: devDefault }),
      ).toThrow(new RegExp(varName));
    },
  );

  it.each(Object.entries(DEV_SUPERSET_DEFAULTS))(
    "allows %s to keep its development default outside production",
    (varName, devDefault) => {
      // The same value that is fatal in production must not break local dev —
      // otherwise a fresh clone cannot start, which is the whole reason the
      // defaults exist.
      const parsed = EnvSchema.parse({
        ...MINIMAL_VALID_ENV,
        [varName]: devDefault,
      });
      expect(parsed[varName as keyof typeof DEV_SUPERSET_DEFAULTS]).toBe(
        devDefault,
      );
    },
  );

  it("names the offending variable in the error, not just 'invalid env'", () => {
    // A guard that fails without saying which secret is wrong costs a
    // deployment debugging cycle, so the message itself is part of the contract.
    expect(() =>
      EnvSchema.parse({
        ...PRODUCTION_ENV,
        SUPERSET_GUEST_TOKEN_SECRET:
          DEV_SUPERSET_DEFAULTS.SUPERSET_GUEST_TOKEN_SECRET,
      }),
    ).toThrow(/SUPERSET_GUEST_TOKEN_SECRET/);
  });

  it("applies the development defaults when the variables are absent entirely", () => {
    const parsed = EnvSchema.parse(MINIMAL_VALID_ENV);
    expect(parsed.SUPERSET_SECRET_KEY).toBe(
      DEV_SUPERSET_DEFAULTS.SUPERSET_SECRET_KEY,
    );
    expect(parsed.SUPERSET_SITE_URL).toBe("http://localhost:8088");
    // The two URLs differ by default: the browser cannot resolve "superset".
    expect(parsed.SUPERSET_INTERNAL_URL).toBe("http://superset:8088");
  });
});

describe("Superset URLs — production split", () => {
  it("rejects identical site and internal URLs in production", () => {
    expect(() =>
      EnvSchema.parse({
        ...PRODUCTION_ENV,
        SUPERSET_SITE_URL: "https://reporting.example.com",
        SUPERSET_INTERNAL_URL: "https://reporting.example.com",
      }),
    ).toThrow(/must differ in production/);
  });

  it("allows identical URLs outside production", () => {
    // Local dev legitimately reaches Superset on one address from both sides.
    const parsed = EnvSchema.parse({
      ...MINIMAL_VALID_ENV,
      SUPERSET_SITE_URL: "http://localhost:8088",
      SUPERSET_INTERNAL_URL: "http://localhost:8088",
    });
    expect(parsed.SUPERSET_SITE_URL).toBe(parsed.SUPERSET_INTERNAL_URL);
  });
});

describe("ANTHROPIC_API_KEY", () => {
  it("is optional — the platform starts without AI configured", () => {
    const withoutKey: Record<string, string> = { ...MINIMAL_VALID_ENV };
    delete withoutKey["ANTHROPIC_API_KEY"];
    expect(EnvSchema.parse(withoutKey).ANTHROPIC_API_KEY).toBeUndefined();
  });

  it("treats an empty or whitespace value as unset", () => {
    for (const value of ["", "   "]) {
      const parsed = EnvSchema.parse({
        ...MINIMAL_VALID_ENV,
        ANTHROPIC_API_KEY: value,
      });
      expect(parsed.ANTHROPIC_API_KEY).toBeUndefined();
    }
  });

  it("keeps a provided key", () => {
    const parsed = EnvSchema.parse({
      ...MINIMAL_VALID_ENV,
      ANTHROPIC_API_KEY: "sk-test",
    });
    expect(parsed.ANTHROPIC_API_KEY).toBe("sk-test");
  });
});

describe("DATABASE_DIRECT_URL / DATABASE_LOCK_POOL_MAX (#752)", () => {
  it("leaves the direct URL unset and defaults the lock pool to 5", () => {
    const parsed = EnvSchema.parse(MINIMAL_VALID_ENV);
    expect(parsed.DATABASE_DIRECT_URL).toBeUndefined();
    expect(parsed.DATABASE_LOCK_POOL_MAX).toBe(5);
  });

  it("accepts a direct Postgres URL and a lock pool override", () => {
    const parsed = EnvSchema.parse({
      ...MINIMAL_VALID_ENV,
      DATABASE_DIRECT_URL: "postgresql://app_user:pw@postgres:5432/platform",
      DATABASE_LOCK_POOL_MAX: "8",
    });
    expect(parsed.DATABASE_DIRECT_URL).toBe(
      "postgresql://app_user:pw@postgres:5432/platform",
    );
    expect(parsed.DATABASE_LOCK_POOL_MAX).toBe(8);
  });

  it("rejects a malformed direct URL and a lock pool below 1", () => {
    expect(() =>
      EnvSchema.parse({ ...MINIMAL_VALID_ENV, DATABASE_DIRECT_URL: "nope" }),
    ).toThrow();
    expect(() =>
      EnvSchema.parse({ ...MINIMAL_VALID_ENV, DATABASE_LOCK_POOL_MAX: "0" }),
    ).toThrow();
  });
});

describe("OpenBao — production guards (ADR-023)", () => {
  it("accepts AppRole over https in production", () => {
    expect(EnvSchema.parse(PRODUCTION_ENV).OPENBAO_TOKEN).toBeUndefined();
  });

  it("rejects the local provider in production", () => {
    expect(() =>
      EnvSchema.parse({ ...PRODUCTION_ENV, SECRETS_PROVIDER: "local" }),
    ).toThrow(/SECRETS_PROVIDER must not be 'local' in production/);
  });

  it("rejects a static OPENBAO_TOKEN in production", () => {
    expect(() =>
      EnvSchema.parse({ ...PRODUCTION_ENV, OPENBAO_TOKEN: "dev-root-token" }),
    ).toThrow(/OPENBAO_TOKEN must not be set in production/);
  });

  it("rejects a plain-http OPENBAO_ADDR in production", () => {
    expect(() =>
      EnvSchema.parse({
        ...PRODUCTION_ENV,
        OPENBAO_ADDR: "http://openbao:8200",
      }),
    ).toThrow(/OPENBAO_ADDR must use https:\/\/ in production/);
  });

  it("rejects the development METRICS_TOKEN in production", () => {
    const { METRICS_TOKEN: _real, ...withoutToken } = PRODUCTION_ENV;
    expect(() => EnvSchema.parse(withoutToken)).toThrow(
      /METRICS_TOKEN must not be its development default in production/,
    );
    expect(() =>
      EnvSchema.parse({ ...PRODUCTION_ENV, METRICS_TOKEN: DEV_METRICS_TOKEN }),
    ).toThrow(/METRICS_TOKEN/);
  });

  it("keeps the dev token, http and the local provider working outside production", () => {
    const parsed = EnvSchema.parse({
      ...MINIMAL_VALID_ENV,
      OPENBAO_ADDR: "http://openbao:8200",
    });
    expect(parsed.OPENBAO_TOKEN).toBe("dev-root-token");
    expect(parsed.METRICS_TOKEN).toBe(DEV_METRICS_TOKEN);
  });

  it("treats empty OpenBao credentials as unset, so the missing-auth check fires at start", () => {
    expect(() =>
      EnvSchema.parse({
        ...MINIMAL_WITHOUT_TOKEN,
        OPENBAO_TOKEN: "",
        OPENBAO_ROLE_ID: " ",
        OPENBAO_SECRET_ID: "",
      }),
    ).toThrow(/Either OPENBAO_TOKEN \(dev\) or OPENBAO_ROLE_ID with/);
  });

  it("takes the secret ID from a file path, but not both ways at once (ADR-023 OQ-2)", () => {
    const { OPENBAO_SECRET_ID: _inline, ...rest } = PRODUCTION_ENV;
    const file = "/run/secrets/openbao_secret_id";
    expect(
      EnvSchema.parse({ ...rest, OPENBAO_SECRET_ID_FILE: file })
        .OPENBAO_SECRET_ID_FILE,
    ).toBe(file);
    expect(() =>
      EnvSchema.parse({ ...PRODUCTION_ENV, OPENBAO_SECRET_ID_FILE: file }),
    ).toThrow(/not both/);
  });
});

describe("SECRETS_PROVIDER=none (#1764)", () => {
  const {
    OPENBAO_ADDR: _addr,
    OPENBAO_ROLE_ID: _role,
    OPENBAO_SECRET_ID: _secret,
    ...PRODUCTION_WITHOUT_OPENBAO
  } = PRODUCTION_ENV;
  const NONE_ENV = { ...PRODUCTION_WITHOUT_OPENBAO, SECRETS_PROVIDER: "none" };

  it("starts in production without any OpenBao setting", () => {
    const parsed = EnvSchema.parse(NONE_ENV);
    expect(parsed.SECRETS_PROVIDER).toBe("none");
    expect(parsed.OPENBAO_ADDR).toBeUndefined();
  });

  it("must be chosen: production without it still needs OpenBao", () => {
    expect(() => EnvSchema.parse(PRODUCTION_WITHOUT_OPENBAO)).toThrow(
      /OPENBAO_ADDR is required/,
    );
  });

  it("still refuses the http OPENBAO_ADDR of docker-compose.yml, so the development stack cannot run as production", () => {
    expect(() =>
      EnvSchema.parse({ ...NONE_ENV, OPENBAO_ADDR: "http://openbao:8200" }),
    ).toThrow(/OPENBAO_ADDR must use https/);
  });

  it("still refuses a static OPENBAO_TOKEN in production", () => {
    expect(() =>
      EnvSchema.parse({ ...NONE_ENV, OPENBAO_TOKEN: "dev-root-token" }),
    ).toThrow(/OPENBAO_TOKEN must not be set in production/);
  });

  it.each(["production", "development"])(
    "refuses WhatsApp alerts in %s, because their key must be encrypted",
    (nodeEnv) => {
      expect(() =>
        EnvSchema.parse({
          ...NONE_ENV,
          NODE_ENV: nodeEnv,
          NOTIFY_WHATSAPP_ENABLED: "true",
          NOTIFY_BASE_URL: "https://notify.example.test",
        }),
      ).toThrow(/NOTIFY_WHATSAPP_ENABLED=true cannot be used with/);
    },
  );
});

describe("Superset secrets — least privilege in production (ADR-023)", () => {
  const SUPERSET_KEYS = [
    "SUPERSET_SECRET_KEY",
    "SUPERSET_GUEST_TOKEN_SECRET",
    "SUPERSET_SERVICE_ACCOUNT_PASSWORD",
    "SUPERSET_ADMIN_PASSWORD",
  ] as const;

  it("starts a production service that holds none of them (the worker)", () => {
    const withoutSuperset: Record<string, string> = { ...PRODUCTION_ENV };
    for (const key of SUPERSET_KEYS) delete withoutSuperset[key];
    const parsed = EnvSchema.parse(withoutSuperset);
    for (const key of SUPERSET_KEYS) expect(parsed[key]).toBeUndefined();
  });

  it("never fills in a development default in production", () => {
    const onlyServiceAccount: Record<string, string> = { ...PRODUCTION_ENV };
    for (const key of SUPERSET_KEYS) delete onlyServiceAccount[key];
    onlyServiceAccount["SUPERSET_SERVICE_ACCOUNT_PASSWORD"] = "a-real-password";
    const parsed = EnvSchema.parse(onlyServiceAccount);
    expect(parsed.SUPERSET_SERVICE_ACCOUNT_PASSWORD).toBe("a-real-password");
    expect(parsed.SUPERSET_SECRET_KEY).toBeUndefined();
  });

  it("still checks a value that is set in production", () => {
    const { SUPERSET_GUEST_TOKEN_SECRET: _g, ...rest } = PRODUCTION_ENV;
    expect(() =>
      EnvSchema.parse({ ...rest, SUPERSET_SECRET_KEY: "too-short" }),
    ).toThrow(/SUPERSET_SECRET_KEY must be at least 32 characters/);
  });
});

describe("retention settings (docs/specs/retention-classes.md)", () => {
  it("default to 90/365/2555 days, 5000-row batches and a 50 ms pause", () => {
    const parsed = EnvSchema.parse(MINIMAL_VALID_ENV);
    expect(parsed.RETENTION_DEFAULT_DAYS).toBe(90);
    expect(parsed.RETENTION_COMMENT_DAYS).toBe(365);
    expect(parsed.RETENTION_EVIDENCE_DAYS).toBe(2555);
    expect(parsed.REPORTING_AUDIT_RETENTION_DAYS).toBe(90);
    expect(parsed.RETENTION_BATCH_SIZE).toBe(5000);
    expect(parsed.RETENTION_BATCH_PAUSE_MS).toBe(50);
  });

  it("accepts a reporting audit window only between the 30-day floor and the 90-day access-log cap", () => {
    for (const ok of ["30", "60", "90"]) {
      expect(
        EnvSchema.parse({
          ...MINIMAL_VALID_ENV,
          REPORTING_AUDIT_RETENTION_DAYS: ok,
        }).REPORTING_AUDIT_RETENTION_DAYS,
      ).toBe(Number(ok));
    }
    for (const bad of ["1", "29", "91", "365"]) {
      expect(() =>
        EnvSchema.parse({
          ...MINIMAL_VALID_ENV,
          REPORTING_AUDIT_RETENTION_DAYS: bad,
        }),
      ).toThrow();
    }
  });

  it("reject an evidence window below one year or a zero batch size", () => {
    expect(() =>
      EnvSchema.parse({ ...MINIMAL_VALID_ENV, RETENTION_EVIDENCE_DAYS: "30" }),
    ).toThrow();
    expect(() =>
      EnvSchema.parse({ ...MINIMAL_VALID_ENV, RETENTION_BATCH_SIZE: "0" }),
    ).toThrow();
  });
});

describe("user data export settings (docs/specs/user-data-export.md)", () => {
  it("default to a 7-day TTL, 10000 rows per table and audit included", () => {
    const parsed = EnvSchema.parse(MINIMAL_VALID_ENV);
    expect(parsed.USER_EXPORT_TTL_DAYS).toBe(7);
    expect(parsed.USER_EXPORT_ROW_LIMIT).toBe(10000);
    expect(parsed.USER_EXPORT_INCLUDE_AUDIT).toBe(true);
  });

  it("accept overrides", () => {
    const parsed = EnvSchema.parse({
      ...MINIMAL_VALID_ENV,
      USER_EXPORT_TTL_DAYS: "2",
      USER_EXPORT_ROW_LIMIT: "500",
      USER_EXPORT_INCLUDE_AUDIT: "false",
    });
    expect(parsed.USER_EXPORT_TTL_DAYS).toBe(2);
    expect(parsed.USER_EXPORT_ROW_LIMIT).toBe(500);
    expect(parsed.USER_EXPORT_INCLUDE_AUDIT).toBe(false);
  });

  it("reject a zero TTL, a tiny row limit and a non-boolean audit flag", () => {
    for (const bad of [
      { USER_EXPORT_TTL_DAYS: "0" },
      { USER_EXPORT_ROW_LIMIT: "5" },
      { USER_EXPORT_INCLUDE_AUDIT: "flase" },
    ]) {
      expect(() => EnvSchema.parse({ ...MINIMAL_VALID_ENV, ...bad })).toThrow();
    }
  });
});

// zod 4's .default() hands back the default without running .transform(), so a flag written
// as .transform(...).default("false") came out as the string "false" -- truthy, which turned
// the AV-scan skip and the MFA bypass on when unset. They use .prefault() so the default is
// parsed like a real value; this pins the parsed type, not just the truthiness.
describe("string-parsed flags read their defaults through the transform", () => {
  it.each([
    ["SKIP_AV_SCAN", false],
    ["PLATFORM_ADMIN_MFA_DEV_BYPASS", false],
    ["TELEMETRY_ENABLED", false],
    ["RETENTION_REQUIRE_SHORTEN_CONFIRM", true],
    ["OTEL_TRACE_SAMPLE_RATIO", 0.01],
  ] as const)("%s defaults to %s when unset", (varName, expected) => {
    expect(EnvSchema.parse(MINIMAL_VALID_ENV)[varName]).toStrictEqual(expected);
  });
});
