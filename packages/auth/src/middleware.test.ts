import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Hono } from "hono";
import type { Context } from "hono";
import type { AuthContext } from "./types.js";
import type * as JwksModule from "./jwks.js";
import { invalidateTenantStatusCache } from "./tenant-status-cache.js";

// ── Mocks ─────────────────────────────────────────────────────────────────────

// Mutable so individual tests can exercise the NODE_ENV=production branch
// (org-id -> tenant mapping) without affecting the rest of the suite.
let mockNodeEnv: string | undefined;
let mockTrustProxy = "true";
let mockMfaDevBypass = false;
vi.mock("@platform/config", () => ({
  env: {
    IDENTITY_PROVIDER: "zitadel",
    ZITADEL_ISSUER: "https://zitadel.example.com",
    ZITADEL_AUDIENCE: "platform-api",
    ZITADEL_INTROSPECTION_URL:
      "https://zitadel.example.com/oauth/v2/introspect",
    ZITADEL_INTROSPECTION_CLIENT_ID: "client-id",
    ZITADEL_INTROSPECTION_CLIENT_SECRET: "client-secret",
    RATE_LIMIT_TENANT_PER_MIN: 100,
    RATE_LIMIT_API_KEY_PER_MIN: 200,
    RATE_LIMIT_API_KEY_PERSON_PER_MIN: 20,
    get PLATFORM_ADMIN_MFA_DEV_BYPASS() {
      return mockMfaDevBypass;
    },
    get NODE_ENV() {
      return mockNodeEnv;
    },
    get TRUST_PROXY() {
      return mockTrustProxy;
    },
  },
}));

vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

let mockRemoteAddress: string | undefined = undefined;
vi.mock("@hono/node-server/conninfo", () => ({
  getConnInfo: vi.fn(() => ({
    remote: {
      address: mockRemoteAddress,
    },
  })),
}));

// middleware.ts -> tenant-status-cache.ts -> @platform/redis, whose module
// scope does `import { env } from "@platform/config"` — that real import
// isn't covered by the "@platform/config" mock above (pnpm workspace
// resolution loads it as a separate module instance), so it fails Zod
// validation against an empty test env before any test runs. Stub it out;
// this suite only exercises the in-memory getCachedTenantStatus path.
const mockCheckRateLimit = vi.fn();
const mockRedisIncr = vi.hoisted(() => vi.fn().mockResolvedValue(1));
const mockRedisExpire = vi.hoisted(() => vi.fn().mockResolvedValue(1));
const mockRedisSmembers = vi.hoisted(() => vi.fn().mockResolvedValue([]));
const mockRedisDel = vi.hoisted(() => vi.fn().mockResolvedValue(1));
const mockRedisSadd = vi.hoisted(() => vi.fn().mockResolvedValue(1));
const mockRedisGet = vi.hoisted(() => vi.fn().mockResolvedValue(null));

vi.mock("@platform/redis", () => {
  const mockRedis = {
    incr: mockRedisIncr,
    expire: mockRedisExpire,
    smembers: mockRedisSmembers,
    del: mockRedisDel,
    sadd: mockRedisSadd,
    get: mockRedisGet,
    multi: vi.fn(() => {
      const chain = {
        incr: vi.fn((key) => {
          mockRedisIncr(key);
          return chain;
        }),
        expire: vi.fn((key, ttl) => {
          mockRedisExpire(key, ttl);
          return chain;
        }),
        exec: vi.fn().mockResolvedValue([1, 1]),
      };
      return chain;
    }),
  };
  return {
    getRedis: vi.fn(() => mockRedis),
    closeRedis: vi.fn(),
    checkRateLimit: (...args: unknown[]) => mockCheckRateLimit(...args),
  };
});

const mockArgon2Verify = vi.hoisted(() => vi.fn<() => Promise<boolean>>());
vi.mock("@node-rs/argon2", () => ({
  verify: mockArgon2Verify,
  hash: vi.fn().mockResolvedValue("$argon2id$v=19$mock-hash"),
}));

const mockVerifyJwt = vi.fn();
const mockExtractAuthContext = vi.fn();
const mockExtractPlatformAdminContext = vi.fn();
const mockIsMfaVerified = vi.fn();
const mockIsMfaFresh = vi.fn();
vi.mock("./jwks.js", async (importOriginal) => {
  const actual = await importOriginal<typeof JwksModule>();
  return {
    ...actual,
    verifyJwt: (...args: unknown[]) => mockVerifyJwt(...args),
    authContextFromIdentity: (...args: unknown[]) =>
      mockExtractAuthContext(...args),
    platformAdminContextFromIdentity: (...args: unknown[]) =>
      mockExtractPlatformAdminContext(...args),
  };
});

vi.mock("./platform-admin-mfa.js", () => ({
  isMfaVerified: (...args: unknown[]) => mockIsMfaVerified(...args),
  isMfaFresh: (...args: unknown[]) => mockIsMfaFresh(...args),
  PLATFORM_ADMIN_MFA_SESSION_HEADER: "X-Platform-Admin-Mfa",
}));

const mockIntrospectToken = vi.fn();
vi.mock("./introspection.js", () => ({
  introspectToken: (...args: unknown[]) => mockIntrospectToken(...args),
}));

// Module-level db fallback for resolveTenantStatus (status), the new
// lookupTenantIdByOrgId (id), and lookupOrgIdByTenantId (zitadelOrgId) —
// all three go through db.select(...).from(tenants).where(...).limit(1),
// so one shared row shape covers all three callers.
// undefined = "no row" (org/tenant has no mapping).
let mockTenantRow:
  | {
      id?: string;
      status?: string;
      plan?: string;
      config?: Record<string, unknown>;
      zitadelOrgId?: string | null;
      trialEndsAt?: Date | null;
    }
  | undefined = {
  status: "active",
  plan: "standard",
  config: { ip_allowlist: [] },
  zitadelOrgId: "org-ccc",
  trialEndsAt: null,
};
const mockModuleDbSelect = vi.fn(() => ({
  from: vi.fn(() => ({
    where: vi.fn(() => ({
      limit: vi.fn(() => Promise.resolve(mockTenantRow ? [mockTenantRow] : [])),
    })),
  })),
}));

// Row tenant_users would return for the current test's SELECT-before-write
// check (#124). Set per-test; undefined means "no existing row" (new user).
let mockExistingTenantUser:
  | { email: string | null; displayName: string | null }
  | undefined;

const mockTxInsertValues = vi.fn();
const mockTxOnConflictDoUpdate = vi.fn().mockResolvedValue(undefined);

vi.mock("@platform/db", () => ({
  apiKeys: {
    id: "api_keys.id",
    tenantId: "api_keys.tenant_id",
    keyHash: "api_keys.key_hash",
    scopes: "api_keys.scopes",
  },
  tenants: {
    id: "tenants.id",
    status: "tenants.status",
    plan: "tenants.plan",
    config: "tenants.config",
    zitadelOrgId: "tenants.zitadel_org_id",
    trialEndsAt: "tenants.trial_ends_at",
  },
  tenantUsers: {
    tenantId: "tenant_users.tenant_id",
    userId: "tenant_users.user_id",
    email: "tenant_users.email",
    displayName: "tenant_users.display_name",
  },
  db: { select: mockModuleDbSelect },
  // withTenantContext is called (awaited, not fire-and-forget) after JWT
  // auth; mock it to run the callback against a fake tx that mimics the
  // #124 select-then-conditionally-write flow.
  withTenantContext: vi.fn((_tenantId: string, fn: (tx: unknown) => unknown) =>
    fn({
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi
              .fn()
              .mockResolvedValue(
                mockExistingTenantUser ? [mockExistingTenantUser] : [],
              ),
          })),
        })),
      })),
      insert: vi.fn(() => ({
        values: (v: unknown) => {
          mockTxInsertValues(v);
          return { onConflictDoUpdate: mockTxOnConflictDoUpdate };
        },
      })),
      // Used by resolveApiKey's last_used_at write once the tenant is known.
      update: vi.fn(() => ({
        set: vi.fn(() => ({
          where: vi.fn().mockResolvedValue(undefined),
        })),
      })),
    }),
  ),
}));

vi.mock("drizzle-orm", () => ({
  eq: vi.fn((col, val) => ({ col, val, op: "eq" })),
  and: vi.fn((...conds) => ({ op: "and", conds })),
  sql: (...args: unknown[]) => ({ sql: args }),
}));

const {
  requireAuth,
  requireRole,
  requireIntrospection,
  requirePlatformAdmin,
  requireFreshMfa,
  requirePlatformAdminIdentity,
  isTenantTrialActive,
} = await import("./middleware.js");

// ── Helpers ───────────────────────────────────────────────────────────────────

const VALID_AUTH = {
  userId: "user-123",
  tenantId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  roles: ["agent"],
  email: "alice@example.com",
};

function makeApp(handlers: Parameters<Hono["get"]>[1][]) {
  const app = new Hono();
  app.get("/test", ...handlers, (c) => c.json({ ok: true }));
  return app;
}

async function get(app: Hono, token?: string, mfaSession?: string) {
  const headers: Record<string, string> = token
    ? { Authorization: `Bearer ${token}` }
    : {};
  if (mfaSession) headers["X-Platform-Admin-Mfa"] = mfaSession;
  return app.request("/test", { headers });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockExistingTenantUser = undefined;
  mockNodeEnv = undefined;
  mockTrustProxy = "true";
  mockMfaDevBypass = false;
  mockRemoteAddress = undefined;
  mockTenantRow = { status: "active", zitadelOrgId: "org-ccc" };
  mockCheckRateLimit.mockResolvedValue({
    allowed: true,
    remaining: 99,
    resetAt: 0,
  });
  mockArgon2Verify.mockResolvedValue(true);
});

describe("isTenantTrialActive", () => {
  it("returns true when trialEndsAt is null (no trial)", () => {
    expect(isTenantTrialActive(null)).toBe(true);
  });

  it("returns true when trialEndsAt is in the future", () => {
    expect(isTenantTrialActive(Date.now() + 60_000)).toBe(true);
  });

  it("returns false when trialEndsAt is in the past", () => {
    expect(isTenantTrialActive(Date.now() - 60_000)).toBe(false);
  });
});

// ── requireAuth ───────────────────────────────────────────────────────────────

describe("requireAuth", () => {
  it("returns 401 when Authorization header is absent", async () => {
    const app = makeApp([requireAuth()]);
    const res = await get(app);
    expect(res.status).toBe(401);
  });

  it("returns 401 when JWT verification fails", async () => {
    mockVerifyJwt.mockResolvedValueOnce(null);
    const app = makeApp([requireAuth()]);
    const res = await get(app, "bad.jwt.token");
    expect(res.status).toBe(401);
  });

  it("returns 401 when claims extraction returns null (missing required claims)", async () => {
    mockVerifyJwt.mockResolvedValueOnce({ sub: "user-123" });
    mockExtractAuthContext.mockReturnValueOnce(null);
    const app = makeApp([requireAuth()]);
    const res = await get(app, "some.jwt");
    expect(res.status).toBe(401);
  });

  it("sets auth context and calls next when JWT is valid", async () => {
    mockVerifyJwt.mockResolvedValueOnce({ sub: "user-123" });
    mockExtractAuthContext.mockReturnValueOnce(VALID_AUTH);

    const app = makeApp([requireAuth()]);
    const res = await get(app, "valid.jwt");

    expect(res.status).toBe(200);
    const body = (await res.json()) as unknown;
    expect(body).toEqual({ ok: true });
  });

  // docs/specs/multi-org-sandbox.md R1/R2: a platform_admin token used to get a tenant
  // context here, so any tenant route without requireRole served it tenant data.
  it("rejects a platform_admin token with 403 before any tenant resolution", async () => {
    mockVerifyJwt.mockResolvedValueOnce({
      sub: "pa-1",
      "urn:zitadel:iam:org:project:roles": { platform_admin: {} },
    });
    const handler = vi.fn((c: Context) => c.json({ ok: true }));
    const app = new Hono();
    app.get("/test", requireAuth(), handler);

    const res = await get(app, "platform.admin.jwt");

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({
      error: "PLATFORM_ADMIN_TENANT_ACCESS_DENIED",
    });
    expect(handler).not.toHaveBeenCalled();
    expect(mockExtractAuthContext).not.toHaveBeenCalled();
  });

  it("rejects a token holding platform_admin alongside a tenant role (distinct identity, R1)", async () => {
    mockVerifyJwt.mockResolvedValueOnce({
      sub: "dual-1",
      "urn:zitadel:iam:org:project:roles": { admin: {}, platform_admin: {} },
    });
    const app = makeApp([requireAuth()]);

    const res = await get(app, "dual.role.jwt");

    expect(res.status).toBe(403);
    expect(mockExtractAuthContext).not.toHaveBeenCalled();
  });

  // T12 (docs/specs/multi-org-sandbox.md R6): trial expiry must block login,
  // computed fresh every request against Date.now() -- never a precomputed
  // status flag.
  describe("trial expiry (T12)", () => {
    const tenantId = "bbbbbbbb-bbbb-4bbb-8bbb-000000000001";

    beforeEach(() => {
      invalidateTenantStatusCache(tenantId);
      mockVerifyJwt.mockResolvedValue({ sub: "user-123" });
      mockExtractAuthContext.mockReturnValue({
        ...VALID_AUTH,
        tenantId,
      });
    });

    it("returns 403 TENANT_TRIAL_EXPIRED when trial_ends_at is in the past", async () => {
      mockTenantRow = {
        status: "active",
        trialEndsAt: new Date(Date.now() - 60_000),
      };

      const app = makeApp([requireAuth()]);
      const res = await get(app, "valid.jwt");

      expect(res.status).toBe(403);
      const body = (await res.json()) as { error: string };
      expect(body.error).toBe("TENANT_TRIAL_EXPIRED");
    });

    it("allows the request when trial_ends_at is in the future", async () => {
      mockTenantRow = {
        status: "active",
        trialEndsAt: new Date(Date.now() + 60_000),
      };

      const app = makeApp([requireAuth()]);
      const res = await get(app, "valid.jwt");

      expect(res.status).toBe(200);
    });

    it("allows the request when trial_ends_at is null (no trial, e.g. a real tenant)", async () => {
      mockTenantRow = { status: "active", trialEndsAt: null };

      const app = makeApp([requireAuth()]);
      const res = await get(app, "valid.jwt");

      expect(res.status).toBe(200);
    });

    it("returns 403 TENANT_TRIAL_EXPIRED for API-key requests when trial_ends_at is in the past (#831)", async () => {
      mockTenantRow = {
        status: "active",
        trialEndsAt: new Date(Date.now() - 60_000),
      };
      const fakeRow = {
        id: "key-id-1",
        tenant_id: tenantId,
        scopes: ["read"],
      };
      const mockDb = {
        execute: vi.fn().mockResolvedValue([fakeRow]),
        select: mockModuleDbSelect,
      };

      const app = makeApp([
        requireAuth(mockDb as unknown as Parameters<typeof requireAuth>[0]),
      ]);
      const res = await get(app, "sk_validkey");

      expect(res.status).toBe(403);
      const body = (await res.json()) as { error: string };
      expect(body.error).toBe("TENANT_TRIAL_EXPIRED");
    });

    it("allows API-key requests when trial_ends_at is in the future (#831)", async () => {
      mockTenantRow = {
        status: "active",
        trialEndsAt: new Date(Date.now() + 60_000),
      };
      const fakeRow = {
        id: "key-id-1",
        tenant_id: tenantId,
        scopes: ["read"],
      };
      const mockDb = {
        execute: vi.fn().mockResolvedValue([fakeRow]),
        select: mockModuleDbSelect,
      };

      const app = makeApp([
        requireAuth(mockDb as unknown as Parameters<typeof requireAuth>[0]),
      ]);
      const res = await get(app, "sk_validkey");

      expect(res.status).toBe(200);
    });

    it("allows API-key requests when trial_ends_at is null (#831)", async () => {
      mockTenantRow = { status: "active", trialEndsAt: null };
      const fakeRow = {
        id: "key-id-1",
        tenant_id: tenantId,
        scopes: ["read"],
      };
      const mockDb = {
        execute: vi.fn().mockResolvedValue([fakeRow]),
        select: mockModuleDbSelect,
      };

      const app = makeApp([
        requireAuth(mockDb as unknown as Parameters<typeof requireAuth>[0]),
      ]);
      const res = await get(app, "sk_validkey");

      expect(res.status).toBe(200);
    });

    it("checks expiry fresh on every request rather than caching the expired boolean", async () => {
      // Only Date is faked, and time is advanced by hand: a real 50ms window
      // flaked under parallel load when the first request outlasted it.
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        mockTenantRow = {
          status: "active",
          trialEndsAt: new Date(Date.now() + 1_000),
        };

        const app = makeApp([requireAuth()]);
        const res1 = await get(app, "valid.jwt");
        expect(res1.status).toBe(200);

        // Same cached trialEndsAt timestamp, but time has moved past it --
        // must be rejected without needing invalidateTenantStatusCache to be
        // called in between.
        vi.setSystemTime(Date.now() + 2_000);
        const res2 = await get(app, "valid.jwt");
        expect(res2.status).toBe(403);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  // #124: the tenant_users sync must not write on every request — only
  // insert for a brand-new user, or update when the synced fields drift.
  describe("tenant_users sync (#124)", () => {
    it("inserts the row when no tenant_user exists yet (new user)", async () => {
      mockVerifyJwt.mockResolvedValueOnce({ sub: "user-123" });
      mockExtractAuthContext.mockReturnValueOnce(VALID_AUTH);
      mockExistingTenantUser = undefined;

      const app = makeApp([requireAuth()]);
      const res = await get(app, "valid.jwt");

      expect(res.status).toBe(200);
      expect(mockTxInsertValues).toHaveBeenCalledTimes(1);
      expect(mockTxOnConflictDoUpdate).toHaveBeenCalledTimes(1);
    });

    it("does not overwrite a stored name when the token carries no name", async () => {
      // A token with no name claim leaves displayName set to the subject id.
      // That is the absence of a name, so the stored one must survive.
      // Live symptom when it did not: the only two users with active sessions
      // had their real names replaced by their numeric ids on the next
      // request, while everyone else kept theirs.
      mockVerifyJwt.mockResolvedValueOnce({ sub: "user-123" });
      mockExtractAuthContext.mockReturnValueOnce({
        ...VALID_AUTH,
        displayName: VALID_AUTH.userId,
      });
      mockExistingTenantUser = {
        email: VALID_AUTH.email,
        displayName: "Alice Tester",
      };
      // A nameless token sends the middleware to the userinfo endpoint; this
      // is the case where that lookup also comes back without a name, which is
      // what produced the live failure.
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValue({ ok: true, json: () => Promise.resolve({}) }),
      );

      const app = makeApp([requireAuth()]);
      const res = await get(app, "no-name.jwt");
      vi.unstubAllGlobals();

      expect(res.status).toBe(200);
      // Nothing better to write, and nothing worse written: no write at all.
      expect(mockTxInsertValues).not.toHaveBeenCalled();
    });

    it("still stores a real name when the token carries one", async () => {
      mockVerifyJwt.mockResolvedValueOnce({ sub: "user-123" });
      mockExtractAuthContext.mockReturnValueOnce({
        ...VALID_AUTH,
        displayName: "Alice Renamed",
      });
      mockExistingTenantUser = {
        email: VALID_AUTH.email,
        displayName: "Alice Tester",
      };

      const app = makeApp([requireAuth()]);
      await get(app, "valid.jwt");

      expect(mockTxInsertValues).toHaveBeenCalledTimes(1);
      expect(mockTxInsertValues.mock.calls[0]?.[0]).toMatchObject({
        displayName: "Alice Renamed",
      });
    });

    it("keeps the stored email when the token's email is an empty string", async () => {
      // The old `auth.email || null` turned "" into null and overwrote the
      // stored address; an empty claim is as meaningless as a missing one.
      // A new display name forces a write, so the email that write carries
      // is what this checks.
      mockVerifyJwt.mockResolvedValueOnce({ sub: "user-123" });
      mockExtractAuthContext.mockReturnValueOnce({
        ...VALID_AUTH,
        email: "",
        displayName: "Alice Renamed",
      });
      mockExistingTenantUser = {
        email: "alice@stored.example.com",
        displayName: "Alice Tester",
      };
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValue({ ok: true, json: () => Promise.resolve({}) }),
      );

      const app = makeApp([requireAuth()]);
      await get(app, "empty-email.jwt");
      vi.unstubAllGlobals();

      expect(mockTxInsertValues).toHaveBeenCalledTimes(1);
      expect(mockTxInsertValues.mock.calls[0]?.[0]).toMatchObject({
        email: "alice@stored.example.com",
        displayName: "Alice Renamed",
      });
    });

    it("skips the write when the existing row already matches the JWT profile", async () => {
      mockVerifyJwt.mockResolvedValueOnce({ sub: "user-123" });
      mockExtractAuthContext.mockReturnValueOnce(VALID_AUTH);
      mockExistingTenantUser = {
        email: VALID_AUTH.email,
        displayName: null,
      };

      const app = makeApp([requireAuth()]);
      const res = await get(app, "valid.jwt");

      expect(res.status).toBe(200);
      expect(mockTxInsertValues).not.toHaveBeenCalled();
      expect(mockTxOnConflictDoUpdate).not.toHaveBeenCalled();
    });

    it("writes the update when the existing row's profile has drifted", async () => {
      mockVerifyJwt.mockResolvedValueOnce({ sub: "user-123" });
      mockExtractAuthContext.mockReturnValueOnce(VALID_AUTH);
      mockExistingTenantUser = {
        email: "stale@example.com",
        displayName: null,
      };

      const app = makeApp([requireAuth()]);
      const res = await get(app, "valid.jwt");

      expect(res.status).toBe(200);
      expect(mockTxInsertValues).toHaveBeenCalledTimes(1);
      expect(mockTxInsertValues).toHaveBeenCalledWith(
        expect.objectContaining({ email: VALID_AUTH.email }),
      );
      expect(mockTxOnConflictDoUpdate).toHaveBeenCalledTimes(1);
    });
  });

  it("returns 401 when API key is not found in db", async () => {
    const mockDb = {
      execute: vi.fn().mockResolvedValue([]),
      select: mockModuleDbSelect,
    };

    const app = makeApp([
      requireAuth(mockDb as unknown as Parameters<typeof requireAuth>[0]),
    ]);
    const res = await get(app, "sk_unknownkey");
    expect(res.status).toBe(401);
  });

  it("resolves auth from API key when key matches db row", async () => {
    // (#124-adjacent) resolveApiKey now looks the key up via the
    // resolve_api_key_by_hash SECURITY DEFINER function (execute), not a
    // plain select, since api_keys' RLS policy can't be satisfied before the
    // tenant is known. resolveTenantStatus's select still goes through the
    // module-level db (mockModuleDbSelect), already wired for "active" and "org-ccc".
    const fakeRow = {
      id: "key-id-1",
      tenant_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      scopes: ["read"],
    };
    const mockDb = {
      execute: vi.fn().mockResolvedValue([fakeRow]),
      select: mockModuleDbSelect,
    };

    const app = new Hono<{ Variables: { auth: AuthContext } }>();
    let authContext: AuthContext | undefined;
    app.get(
      "/test",
      requireAuth(mockDb as unknown as Parameters<typeof requireAuth>[0]),
      (c) => {
        authContext = c.get("auth");
        return c.json({ ok: true });
      },
    );

    const res = await app.request("/test", {
      headers: { Authorization: "Bearer sk_validkey" },
    });
    expect(res.status).toBe(200);
    expect(authContext).toBeDefined();
    expect(authContext?.orgId).toBe("org-ccc");
  });

  describe("argon2id verification (#237)", () => {
    it("returns 401 when argon2 verification fails (tampered or wrong key)", async () => {
      const fakeRow = {
        id: "key-id-2",
        tenant_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        scopes: ["read"],
        key_hash_argon2: "$argon2id$v=19$stored-hash",
      };
      mockArgon2Verify.mockResolvedValueOnce(false);
      const mockDb = {
        execute: vi.fn().mockResolvedValue([fakeRow]),
        select: mockModuleDbSelect,
      };

      const app = makeApp([
        requireAuth(mockDb as unknown as Parameters<typeof requireAuth>[0]),
      ]);
      const res = await get(app, "sk_tamperedkey");
      expect(res.status).toBe(401);
    });

    it("passes without calling argon2 when key_hash_argon2 is null (legacy key)", async () => {
      const fakeRow = {
        id: "key-id-3",
        tenant_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        scopes: ["read"],
        key_hash_argon2: null,
      };
      const mockDb = {
        execute: vi.fn().mockResolvedValue([fakeRow]),
        select: mockModuleDbSelect,
      };

      const app = makeApp([
        requireAuth(mockDb as unknown as Parameters<typeof requireAuth>[0]),
      ]);
      const res = await get(app, "sk_legacykey");
      expect(res.status).toBe(200);
      expect(mockArgon2Verify).not.toHaveBeenCalled();
    });

    it("uses cached argon2 result on repeated requests — calls argon2 only once", async () => {
      const fakeRow = {
        id: "key-id-4",
        tenant_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        scopes: ["read"],
        key_hash_argon2: "$argon2id$v=19$stored-hash",
      };
      const mockDb = {
        execute: vi.fn().mockResolvedValue([fakeRow]),
        select: mockModuleDbSelect,
      };

      const app = makeApp([
        requireAuth(mockDb as unknown as Parameters<typeof requireAuth>[0]),
      ]);
      // Two requests with the same raw key — second should hit the in-process cache.
      await get(app, "sk_cachetestkey");
      await get(app, "sk_cachetestkey");
      expect(mockArgon2Verify).toHaveBeenCalledTimes(1);
    });
  });

  // Zitadel org ids are never valid `uuid`s, so in production the JWT path
  // must resolve the real tenant via the zitadel_org_id mapping rather than
  // pass the org id straight through as tenantId. See
  // docs/specs/tenant-org-id-mapping.md.
  describe("production tenant resolution (org-id mapping)", () => {
    it("resolves tenantId from the mapped tenant when NODE_ENV=production", async () => {
      mockNodeEnv = "production";
      mockTenantRow = { id: "mapped-tenant-uuid", status: "active" };
      mockVerifyJwt.mockResolvedValueOnce({ sub: "user-123" });
      mockExtractAuthContext.mockReturnValueOnce({
        ...VALID_AUTH,
        tenantId: "378675861571829762", // raw org id, not a uuid
        orgId: "378675861571829762",
      });

      // Exposes the resolved auth context so the assertion below can confirm
      // tenantId was actually remapped to the mocked tenant row's uuid, not
      // just that the request happened to return 200.
      const app = new Hono();
      app.get("/test", requireAuth(), (c) => c.json(c.get("auth")));
      const res = await get(app, "valid.jwt");

      expect(res.status).toBe(200);
      const body = (await res.json()) as { tenantId: string };
      expect(body.tenantId).toBe("mapped-tenant-uuid");
    });

    it("rejects with 404 when the org has no mapped tenant", async () => {
      mockNodeEnv = "production";
      mockTenantRow = undefined; // no tenant row matches this org
      mockVerifyJwt.mockResolvedValueOnce({ sub: "user-123" });
      mockExtractAuthContext.mockReturnValueOnce({
        ...VALID_AUTH,
        tenantId: "999999999999999999",
        orgId: "999999999999999999",
      });

      const app = makeApp([requireAuth()]);
      const res = await get(app, "valid.jwt");

      expect(res.status).toBe(404);
      const body = (await res.json()) as { error: string };
      expect(body.error).toBe("TENANT_NOT_FOUND");
    });

    it("leaves tenantId untouched when NODE_ENV is not production", async () => {
      mockNodeEnv = "test";
      mockTenantRow = undefined; // would 404 if the lookup ran at all
      mockVerifyJwt.mockResolvedValueOnce({ sub: "user-123" });
      mockExtractAuthContext.mockReturnValueOnce({
        ...VALID_AUTH,
        orgId: "378675861571829762",
      });

      const app = makeApp([requireAuth()]);
      const res = await get(app, "valid.jwt");

      // Unaffected by mockTenantRow being unset — the org-lookup branch
      // must not run outside production.
      expect(res.status).toBe(200);
    });
  });

  // Security review of the sandbox sign-in change: outside production extractAuthContext puts
  // DEV_TENANT_ID on every token, so a sandbox admin would land in the dev tenant with admin
  // rights. The org's own tenant mapping must win whenever it exists.
  describe("non-production tenant resolution (resolveTenantIdForAuth)", () => {
    const DEV_TENANT = "00000000-0000-4000-8000-0000000000de";
    it("uses the tenant mapped from the token's org, not the dev tenant, when one exists", async () => {
      mockNodeEnv = "development";
      mockTenantRow = { id: "sandbox-tenant-uuid", status: "active" };
      mockVerifyJwt.mockResolvedValueOnce({ sub: "sandbox-admin" });
      mockExtractAuthContext.mockReturnValueOnce({
        ...VALID_AUTH,
        tenantId: "dev-tenant-uuid", // what DEV_TENANT_ID would have produced
        orgId: "sandbox-org-111",
      });

      const app = new Hono();
      app.get("/test", requireAuth(), (c) => c.json(c.get("auth")));
      const res = await get(app, "valid.jwt");

      expect(res.status).toBe(200);
      const body = (await res.json()) as { tenantId: string };
      expect(body.tenantId).toBe("sandbox-tenant-uuid");
    });

    it("falls back to the token's (dev) tenant when the org is not mapped", async () => {
      mockNodeEnv = "development";
      // First select is the org -> tenant lookup (no mapping); the shared row then answers
      // the dev tenant's status check as active.
      mockTenantRow = { status: "active" };
      mockModuleDbSelect.mockImplementationOnce(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(() => Promise.resolve([])),
          })),
        })),
      }));
      mockVerifyJwt.mockResolvedValueOnce({ sub: "user-123" });
      mockExtractAuthContext.mockReturnValueOnce({
        ...VALID_AUTH,
        tenantId: DEV_TENANT,
        orgId: "unmapped-org-222",
      });

      const app = new Hono();
      app.get("/test", requireAuth(), (c) => c.json(c.get("auth")));
      const res = await get(app, "valid.jwt");

      expect(res.status).toBe(200);
      const body = (await res.json()) as { tenantId: string };
      expect(body.tenantId).toBe(DEV_TENANT);
    });

    // docs/specs/tenant-access-gate.md R1: an org with no tenant on this environment (e.g. a
    // sandbox created from another environment sharing Zitadel) is refused, not a 500.
    it("refuses an unmapped org when no dev tenant stands in", async () => {
      mockNodeEnv = "development";
      mockModuleDbSelect.mockImplementationOnce(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(() => Promise.resolve([])),
          })),
        })),
      }));
      mockVerifyJwt.mockResolvedValueOnce({ sub: "user-123" });
      mockExtractAuthContext.mockReturnValueOnce({
        ...VALID_AUTH,
        tenantId: "395327588509155330",
        orgId: "395327588509155330",
      });

      const app = new Hono();
      app.get("/test", requireAuth(), (c) => c.json(c.get("auth")));
      const res = await get(app, "valid.jwt");

      expect(res.status).toBe(404);
      expect(((await res.json()) as { error: string }).error).toBe(
        "TENANT_NOT_FOUND",
      );
    });
  });

  // #195: unlike the pre-auth IP-based stage, this check runs only after the
  // token/key has been verified, so it keys on the real, unforgeable tenantId.
  describe("post-auth tenant-scoped rate limit (#195)", () => {
    it("keys the check on the verified tenantId for the JWT path", async () => {
      mockVerifyJwt.mockResolvedValueOnce({ sub: "user-123" });
      mockExtractAuthContext.mockReturnValueOnce(VALID_AUTH);

      const app = makeApp([requireAuth()]);
      await get(app, "valid.jwt");

      expect(mockCheckRateLimit).toHaveBeenCalledWith(
        expect.anything(),
        `rl:tenant:${VALID_AUTH.tenantId}`,
        100,
        60,
      );
    });

    it("returns 429 when the tenant has exceeded its quota (JWT path)", async () => {
      mockVerifyJwt.mockResolvedValueOnce({ sub: "user-123" });
      mockExtractAuthContext.mockReturnValueOnce(VALID_AUTH);
      mockCheckRateLimit.mockResolvedValueOnce({
        allowed: false,
        remaining: 0,
        resetAt: 123,
      });

      const app = makeApp([requireAuth()]);
      const res = await get(app, "valid.jwt");

      expect(res.status).toBe(429);
      const body = (await res.json()) as { error: string };
      expect(body.error).toBe("RATE_LIMITED");
    });

    it("keys the check on the verified tenantId for the API-key path", async () => {
      const fakeRow = {
        id: "key-id-1",
        tenant_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        scopes: ["read"],
      };
      const mockDb = {
        execute: vi.fn().mockResolvedValue([fakeRow]),
        select: mockModuleDbSelect,
      };

      const app = makeApp([
        requireAuth(mockDb as unknown as Parameters<typeof requireAuth>[0]),
      ]);
      await get(app, "sk_validkey");

      expect(mockCheckRateLimit).toHaveBeenCalledWith(
        expect.anything(),
        "rl:tenant:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        100,
        60,
      );
    });

    it("returns 429 when the tenant has exceeded its quota (API-key path)", async () => {
      const fakeRow = {
        id: "key-id-1",
        tenant_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        scopes: ["read"],
      };
      const mockDb = {
        execute: vi.fn().mockResolvedValue([fakeRow]),
        select: mockModuleDbSelect,
      };
      mockCheckRateLimit.mockResolvedValueOnce({
        allowed: false,
        remaining: 0,
        resetAt: 123,
      });

      const app = makeApp([
        requireAuth(mockDb as unknown as Parameters<typeof requireAuth>[0]),
      ]);
      const res = await get(app, "sk_validkey");

      expect(res.status).toBe(429);
    });

    it("fails open (200) when the rate-limit check itself throws", async () => {
      mockVerifyJwt.mockResolvedValueOnce({ sub: "user-123" });
      mockExtractAuthContext.mockReturnValueOnce(VALID_AUTH);
      mockCheckRateLimit.mockRejectedValueOnce(new Error("redis down"));

      const app = makeApp([requireAuth()]);
      const res = await get(app, "valid.jwt");

      expect(res.status).toBe(200);
    });

    it("a forged/varied unverified claim cannot create a fresh bucket — key depends only on the verified tenantId", async () => {
      mockVerifyJwt.mockResolvedValueOnce({ sub: "user-123" });
      mockExtractAuthContext.mockReturnValueOnce(VALID_AUTH);
      const app1 = makeApp([requireAuth()]);
      await get(app1, "valid.jwt");

      mockVerifyJwt.mockResolvedValueOnce({ sub: "user-123" });
      mockExtractAuthContext.mockReturnValueOnce(VALID_AUTH);
      const app2 = makeApp([requireAuth()]);
      await get(app2, "valid.jwt");

      const keys = mockCheckRateLimit.mock.calls.map((c) => c[1] as string);
      expect(keys[0]).toBe(keys[1]);
      expect(keys[0]).toBe(`rl:tenant:${VALID_AUTH.tenantId}`);
    });
  });

  describe("post-auth per-api-key aggregate rate limit (ADR-012 Phase G, ADR-013)", () => {
    it("keys the check on the api_keys row id, in addition to the tenant tier", async () => {
      const fakeRow = {
        id: "key-id-1",
        tenant_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        scopes: ["read"],
      };
      const mockDb = {
        execute: vi.fn().mockResolvedValue([fakeRow]),
        select: mockModuleDbSelect,
      };

      const app = makeApp([
        requireAuth(mockDb as unknown as Parameters<typeof requireAuth>[0]),
      ]);
      await get(app, "sk_validkey");

      expect(mockCheckRateLimit).toHaveBeenCalledWith(
        expect.anything(),
        "rl:api-key:key-id-1",
        200,
        60,
      );
    });

    it("returns 429 when the key's own aggregate quota is exceeded, even though the tenant tier passed", async () => {
      const fakeRow = {
        id: "key-id-1",
        tenant_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        scopes: ["read"],
      };
      const mockDb = {
        execute: vi.fn().mockResolvedValue([fakeRow]),
        select: mockModuleDbSelect,
      };
      // 1st call = tenant tier (allowed), 2nd call = api-key tier (denied)
      mockCheckRateLimit
        .mockResolvedValueOnce({ allowed: true, remaining: 50, resetAt: 1 })
        .mockResolvedValueOnce({ allowed: false, remaining: 0, resetAt: 123 });

      const app = makeApp([
        requireAuth(mockDb as unknown as Parameters<typeof requireAuth>[0]),
      ]);
      const res = await get(app, "sk_validkey");

      expect(res.status).toBe(429);
    });

    it("does not run for the JWT path (no api_keys row involved)", async () => {
      mockVerifyJwt.mockResolvedValueOnce({ sub: "user-123" });
      mockExtractAuthContext.mockReturnValueOnce(VALID_AUTH);

      const app = makeApp([requireAuth()]);
      await get(app, "valid.jwt");

      const keys = mockCheckRateLimit.mock.calls.map((c) => c[1] as string);
      expect(keys.some((k) => k.startsWith("rl:api-key:"))).toBe(false);
    });

    it("fails open (200) when the api-key-tier check itself throws", async () => {
      const fakeRow = {
        id: "key-id-1",
        tenant_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        scopes: ["read"],
      };
      const mockDb = {
        execute: vi.fn().mockResolvedValue([fakeRow]),
        select: mockModuleDbSelect,
      };
      mockCheckRateLimit
        .mockResolvedValueOnce({ allowed: true, remaining: 50, resetAt: 1 })
        .mockRejectedValueOnce(new Error("redis down"));

      const app = makeApp([
        requireAuth(mockDb as unknown as Parameters<typeof requireAuth>[0]),
      ]);
      const res = await get(app, "sk_validkey");

      expect(res.status).toBe(200);
    });
  });
});

// ── requireRole ───────────────────────────────────────────────────────────────

describe("requireRole", () => {
  function makeAuthApp(...roles: string[]) {
    const app = new Hono();
    app.get("/test", requireAuth(), requireRole(...roles), (c) =>
      c.json({ ok: true }),
    );
    return app;
  }

  it("returns 403 when actor does not have required role", async () => {
    mockVerifyJwt.mockResolvedValueOnce({ sub: "user-123" });
    mockExtractAuthContext.mockReturnValueOnce({
      ...VALID_AUTH,
      roles: ["agent"],
    });

    const app = makeAuthApp("admin");
    const res = await get(app, "jwt");
    expect(res.status).toBe(403);
  });

  it("allows request when actor has one of the required roles", async () => {
    mockVerifyJwt.mockResolvedValueOnce({ sub: "user-123" });
    mockExtractAuthContext.mockReturnValueOnce({
      ...VALID_AUTH,
      roles: ["agent", "admin"],
    });

    const app = makeAuthApp("admin");
    const res = await get(app, "jwt");
    expect(res.status).toBe(200);
  });
});

// ── requireIntrospection ──────────────────────────────────────────────────────

describe("requireIntrospection", () => {
  function makeIntrospectApp() {
    const app = new Hono();
    app.get("/test", requireAuth(), requireIntrospection(), (c) =>
      c.json({ ok: true }),
    );
    return app;
  }

  it("returns 401 when introspection reports token inactive", async () => {
    mockVerifyJwt.mockResolvedValueOnce({ sub: "user-123" });
    mockExtractAuthContext.mockReturnValueOnce(VALID_AUTH);
    mockIntrospectToken.mockResolvedValueOnce({ active: false });

    const app = makeIntrospectApp();
    const res = await get(app, "some.jwt");
    expect(res.status).toBe(401);
  });

  it("allows request when introspection reports token active", async () => {
    mockVerifyJwt.mockResolvedValueOnce({ sub: "user-123" });
    mockExtractAuthContext.mockReturnValueOnce(VALID_AUTH);
    mockIntrospectToken.mockResolvedValueOnce({ active: true });

    const app = makeIntrospectApp();
    const res = await get(app, "some.jwt");
    expect(res.status).toBe(200);
  });

  it("skips introspection for API keys (sk_ prefix)", async () => {
    const fakeRow = {
      id: "key-id-1",
      tenant_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      scopes: ["read"],
    };
    const mockDb = {
      execute: vi.fn().mockResolvedValue([fakeRow]),
      select: mockModuleDbSelect,
    };

    const app = new Hono();
    app.get(
      "/test",
      requireAuth(mockDb as unknown as Parameters<typeof requireAuth>[0]),
      requireIntrospection(),
      (c) => c.json({ ok: true }),
    );

    const res = await app.request("/test", {
      headers: { Authorization: "Bearer sk_validkey" },
    });

    // introspectToken should NOT have been called
    expect(mockIntrospectToken).not.toHaveBeenCalled();
    expect(res.status).toBe(200);
  });
});

// ── fetchUserInfo caching (#16) ────────────────────────────────────────────────

describe("fetchUserInfo caching", () => {
  // email falsy or displayName === userId is the condition that triggers
  // enrichment (see requireAuth's `!auth.email || auth.displayName === auth.userId`).
  const NEEDS_ENRICHMENT_AUTH = {
    userId: "user-999",
    tenantId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    roles: ["agent"],
    email: "",
    displayName: "user-999",
  };

  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({ name: "Real Name", email: "real@example.com" }),
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("calls the userinfo endpoint once and reuses the cached result for a second request with the same token", async () => {
    mockVerifyJwt.mockResolvedValue({ sub: "user-999" });
    mockExtractAuthContext.mockReturnValue(NEEDS_ENRICHMENT_AUTH);

    const app = makeApp([requireAuth()]);
    const res1 = await get(app, "same-token");
    const res2 = await get(app, "same-token");

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("calls the userinfo endpoint again for a different token", async () => {
    mockVerifyJwt.mockResolvedValue({ sub: "user-999" });
    mockExtractAuthContext.mockReturnValue(NEEDS_ENRICHMENT_AUTH);

    const app = makeApp([requireAuth()]);
    await get(app, "token-a");
    await get(app, "token-b");

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("dedups concurrent requests for the same token into a single userinfo call", async () => {
    mockVerifyJwt.mockResolvedValue({ sub: "user-999" });
    mockExtractAuthContext.mockReturnValue(NEEDS_ENRICHMENT_AUTH);

    const app = makeApp([requireAuth()]);
    const [res1, res2, res3] = await Promise.all([
      get(app, "concurrent-token"),
      get(app, "concurrent-token"),
      get(app, "concurrent-token"),
    ]);

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect(res3.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  describe("enforceTenantBillingGate", () => {
    beforeEach(() => {
      vi.clearAllMocks();
      mockCheckRateLimit.mockResolvedValue({
        allowed: true,
        remaining: 100,
        resetAt: Date.now() + 60000,
      });
      mockRedisSmembers.mockResolvedValue([]);
    });

    it("increments api_calls counter on every authenticated request", async () => {
      mockVerifyJwt.mockResolvedValue({ sub: "user-111" });
      mockExtractAuthContext.mockReturnValue({
        tenantId: "bbbbbbbb-bbbb-4bbb-8bbb-000000000011",
        userId: "user-111",
        roles: ["member"],
        displayName: "John",
        email: "john@example.com",
      });

      const app = makeApp([requireAuth()]);
      const res = await get(app, "token-a");
      expect(res.status).toBe(200);

      expect(mockRedisIncr).toHaveBeenCalled();
      expect(mockRedisExpire).toHaveBeenCalled();
    });

    it("injects X-Tenant-Degraded header when degraded state is present", async () => {
      mockVerifyJwt.mockResolvedValue({ sub: "user-111" });
      mockExtractAuthContext.mockReturnValue({
        tenantId: "bbbbbbbb-bbbb-4bbb-8bbb-000000000021",
        userId: "user-111",
        roles: ["member"],
        displayName: "John",
        email: "john@example.com",
      });
      mockRedisSmembers.mockResolvedValueOnce(["storage"]);

      const app = makeApp([requireAuth()]);
      const res = await get(app, "token-a");
      expect(res.headers.get("X-Tenant-Degraded")).toBe("storage");
    });

    it("blocks request when api_calls is degraded", async () => {
      mockVerifyJwt.mockResolvedValue({ sub: "user-111" });
      mockExtractAuthContext.mockReturnValue({
        tenantId: "bbbbbbbb-bbbb-4bbb-8bbb-000000000022",
        userId: "user-111",
        roles: ["member"],
        displayName: "John",
        email: "john@example.com",
      });
      mockRedisSmembers.mockResolvedValueOnce(["api_calls"]);

      const app = makeApp([requireAuth()]);
      const res = await get(app, "token-a");
      expect(res.status).toBe(422);
      const json = await res.json();
      expect(json.error).toBe("QUOTA_EXCEEDED");
      expect(json.message).toBe("API calls quota exceeded");
    });

    it("blocks request to AI/copilot endpoints when ai_tokens is degraded", async () => {
      mockVerifyJwt.mockResolvedValue({ sub: "user-111" });
      mockExtractAuthContext.mockReturnValue({
        tenantId: "bbbbbbbb-bbbb-4bbb-8bbb-000000000023",
        userId: "user-111",
        roles: ["member"],
        displayName: "John",
        email: "john@example.com",
      });
      mockRedisSmembers.mockResolvedValueOnce(["ai_tokens"]);

      const app = new Hono();
      app.get("/ai/chat", requireAuth(), (c) => c.text("success"));

      const res = await app.request("/ai/chat", {
        headers: { Authorization: "Bearer token-a" },
      });
      expect(res.status).toBe(422);
      const json = await res.json();
      expect(json.error).toBe("QUOTA_EXCEEDED");
      expect(json.message).toBe("AI tokens quota exceeded");
    });

    it("blocks POST /files upload request when storage is degraded", async () => {
      mockVerifyJwt.mockResolvedValue({ sub: "user-111" });
      mockExtractAuthContext.mockReturnValue({
        tenantId: "bbbbbbbb-bbbb-4bbb-8bbb-000000000031",
        userId: "user-111",
        roles: ["member"],
        displayName: "John",
        email: "john@example.com",
      });
      mockRedisSmembers.mockResolvedValueOnce(["storage"]);

      const app = new Hono();
      app.post("/files", requireAuth(), (c) => c.text("success"));

      const res = await app.request("/files", {
        method: "POST",
        headers: { Authorization: "Bearer token-a" },
      });
      expect(res.status).toBe(422);
      const json = await res.json();
      expect(json.error).toBe("QUOTA_EXCEEDED");
    });

    it("fails open if redis throws an error", async () => {
      mockVerifyJwt.mockResolvedValue({ sub: "user-111" });
      mockExtractAuthContext.mockReturnValue({
        tenantId: "bbbbbbbb-bbbb-4bbb-8bbb-000000000041",
        userId: "user-111",
        roles: ["member"],
        displayName: "John",
        email: "john@example.com",
      });
      mockRedisIncr.mockRejectedValueOnce(new Error("Redis offline"));

      const app = makeApp([requireAuth()]);
      const res = await get(app, "token-a");
      expect(res.status).toBe(200);
    });
  });

  describe("enforceTenantIpAllowlist", () => {
    const tenantId = "bbbbbbbb-bbbb-4bbb-8bbb-000000000051";

    beforeEach(() => {
      vi.clearAllMocks();
      invalidateTenantStatusCache(tenantId);
      mockCheckRateLimit.mockResolvedValue({
        allowed: true,
        remaining: 100,
        resetAt: Date.now() + 60000,
      });
      mockVerifyJwt.mockResolvedValue({ sub: "user-111" });
      mockExtractAuthContext.mockReturnValue({
        tenantId,
        userId: "user-111",
        roles: ["member"],
        displayName: "John",
        email: "john@example.com",
      });
    });

    const getWithIp = async (app: Hono, ip: string, xForwardedFor?: string) => {
      const headers: Record<string, string> = {
        Authorization: "Bearer token-a",
      };
      if (xForwardedFor) {
        headers["x-forwarded-for"] = xForwardedFor;
      } else {
        headers["x-real-ip"] = ip;
      }
      return app.request("/test", { headers });
    };

    it("allows request when allowlist is empty", async () => {
      mockTenantRow = {
        status: "active",
        plan: "standard",
        config: { ip_allowlist: [] },
        zitadelOrgId: "org-ccc",
      };

      const app = makeApp([requireAuth()]);
      const res = await getWithIp(app, "1.2.3.4");
      expect(res.status).toBe(200);
    });

    it("allows request when client IP matches a single IP in the allowlist", async () => {
      mockTenantRow = {
        status: "active",
        plan: "standard",
        config: { ip_allowlist: ["1.2.3.4", "5.6.7.8"] },
        zitadelOrgId: "org-ccc",
      };

      const app = makeApp([requireAuth()]);
      const res = await getWithIp(app, "1.2.3.4");
      expect(res.status).toBe(200);
    });

    it("blocks request when client IP does not match the allowlist", async () => {
      mockTenantRow = {
        status: "active",
        plan: "standard",
        config: { ip_allowlist: ["1.2.3.4", "5.6.7.8"] },
        zitadelOrgId: "org-ccc",
      };

      const app = makeApp([requireAuth()]);
      const res = await getWithIp(app, "9.9.9.9");
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error).toBe("FORBIDDEN");
      expect(json.message).toBe("IP address not allowlisted");
    });

    it("allows request when client IP is inside a CIDR range in the allowlist", async () => {
      mockTenantRow = {
        status: "active",
        plan: "standard",
        config: { ip_allowlist: ["192.168.1.0/24"] },
        zitadelOrgId: "org-ccc",
      };

      const app = makeApp([requireAuth()]);
      const res = await getWithIp(app, "192.168.1.55");
      expect(res.status).toBe(200);
    });

    it("blocks request when client IP is outside the CIDR range in the allowlist", async () => {
      mockTenantRow = {
        status: "active",
        plan: "standard",
        config: { ip_allowlist: ["192.168.1.0/24"] },
        zitadelOrgId: "org-ccc",
      };

      const app = makeApp([requireAuth()]);
      const res = await getWithIp(app, "192.168.2.1");
      expect(res.status).toBe(403);
    });

    it("uses the first hop in x-forwarded-for header for IP validation", async () => {
      mockTenantRow = {
        status: "active",
        plan: "standard",
        config: { ip_allowlist: ["1.2.3.4"] },
        zitadelOrgId: "org-ccc",
      };

      const app = makeApp([requireAuth()]);
      const res = await getWithIp(app, "", "1.2.3.4, 10.0.0.5, 10.0.0.6");
      expect(res.status).toBe(200);

      invalidateTenantStatusCache(tenantId);
      const resBlocked = await getWithIp(app, "", "9.9.9.9, 1.2.3.4");
      expect(resBlocked.status).toBe(403);
    });

    it("fails closed if database check throws an error", async () => {
      mockModuleDbSelect.mockImplementationOnce(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(() => Promise.resolve([{ status: "active" }])),
          })),
        })),
      }));
      mockModuleDbSelect.mockImplementationOnce(() => {
        throw new Error("DB Connection timed out for IP allowlist");
      });

      const app = makeApp([requireAuth()]);
      const res = await getWithIp(app, "1.2.3.4");
      expect(res.status).toBe(503);
      const json = await res.json();
      expect(json.error).toBe("SERVICE_UNAVAILABLE");
    });

    it("allows request when client IP is mapped IPv6 loopback and matches IPv4 allowlist", async () => {
      mockTenantRow = {
        status: "active",
        plan: "standard",
        config: { ip_allowlist: ["127.0.0.1"] },
        zitadelOrgId: "org-ccc",
      };

      const app = makeApp([requireAuth()]);
      const res = await getWithIp(app, "::ffff:127.0.0.1");
      expect(res.status).toBe(200);
    });

    it("allows request when client IP is mapped IPv6 loopback and matches mapped IPv6 CIDR in allowlist", async () => {
      mockTenantRow = {
        status: "active",
        plan: "standard",
        config: { ip_allowlist: ["::ffff:127.0.0.0/120"] },
        zitadelOrgId: "org-ccc",
      };

      const app = makeApp([requireAuth()]);
      const res = await getWithIp(app, "::ffff:127.0.0.1");
      expect(res.status).toBe(200);
    });

    it("blocks spoofed x-forwarded-for when TRUST_PROXY is false", async () => {
      mockTenantRow = {
        status: "active",
        plan: "standard",
        config: { ip_allowlist: ["1.2.3.4"] },
        zitadelOrgId: "org-ccc",
      };
      mockTrustProxy = "false";
      mockRemoteAddress = "9.9.9.9";

      const app = makeApp([requireAuth()]);
      const res = await getWithIp(app, "", "1.2.3.4");
      expect(res.status).toBe(403);
    });

    it("allows x-forwarded-for when TRUST_PROXY matches the peer IP", async () => {
      mockTenantRow = {
        status: "active",
        plan: "standard",
        config: { ip_allowlist: ["1.2.3.4"] },
        zitadelOrgId: "org-ccc",
      };
      mockTrustProxy = "10.0.0.0/8";
      mockRemoteAddress = "10.0.0.100";

      const app = makeApp([requireAuth()]);
      const res = await getWithIp(app, "", "1.2.3.4");
      expect(res.status).toBe(200);
    });

    it("blocks spoofed x-forwarded-for when TRUST_PROXY does not match the peer IP", async () => {
      mockTenantRow = {
        status: "active",
        plan: "standard",
        config: { ip_allowlist: ["1.2.3.4"] },
        zitadelOrgId: "org-ccc",
      };
      mockTrustProxy = "10.0.0.0/8";
      mockRemoteAddress = "8.8.8.8";

      const app = makeApp([requireAuth()]);
      const res = await getWithIp(app, "", "1.2.3.4");
      expect(res.status).toBe(403);
    });

    it("prioritizes x-real-ip over x-forwarded-for when proxy is trusted", async () => {
      mockTenantRow = {
        status: "active",
        plan: "standard",
        config: { ip_allowlist: ["1.2.3.4"] },
        zitadelOrgId: "org-ccc",
      };
      mockTrustProxy = "true";

      const app = makeApp([requireAuth()]);
      const resAllowed = await app.request("/test", {
        headers: {
          Authorization: "Bearer token-a",
          "x-real-ip": "1.2.3.4",
          "x-forwarded-for": "9.9.9.9, 10.0.0.1",
        },
      });
      expect(resAllowed.status).toBe(200);

      invalidateTenantStatusCache(tenantId);
      const resBlocked = await app.request("/test", {
        headers: {
          Authorization: "Bearer token-a",
          "x-real-ip": "9.9.9.9",
          "x-forwarded-for": "1.2.3.4, 10.0.0.1",
        },
      });
      expect(resBlocked.status).toBe(403);
    });
  });
});

// ── requirePlatformAdmin ────────────────────────────────────────────────────────

describe("requirePlatformAdmin", () => {
  const PLATFORM_ADMIN_CTX = {
    userId: "pa-user-1",
    roles: ["platform_admin"],
    email: "ops@openwind.io",
    displayName: "Ops",
  };

  it("returns 401 when Authorization header is absent", async () => {
    const app = makeApp([requirePlatformAdmin()]);
    const res = await get(app);
    expect(res.status).toBe(401);
  });

  it("returns 401 when JWT verification fails", async () => {
    mockVerifyJwt.mockResolvedValueOnce(null);
    const app = makeApp([requirePlatformAdmin()]);
    const res = await get(app, "bad.jwt.token");
    expect(res.status).toBe(401);
  });

  it("rejects an OpenWind API key (sk_...) with 401 -- resolvePlatformAdmin has no API-key path at all, unlike requireAuth", async () => {
    // requirePlatformAdmin never calls the API-key lookup requireAuth uses -- it only ever
    // calls verifyJwt on whatever follows "Bearer ", so an sk_... string is handed to the JWT
    // verifier (and mocked here to reject it, same as any other malformed token) rather than
    // being routed to a separate API-key code path that could mistakenly accept it.
    mockVerifyJwt.mockResolvedValueOnce(null);
    const app = makeApp([requirePlatformAdmin()]);
    const res = await get(app, "sk_live_abcdef1234567890");
    expect(res.status).toBe(401);
    expect(mockVerifyJwt).toHaveBeenCalledWith("sk_live_abcdef1234567890");
  });

  it("returns 403 when the token lacks the platform_admin role claim", async () => {
    mockVerifyJwt.mockResolvedValueOnce({ sub: "user-123" });
    mockExtractPlatformAdminContext.mockReturnValueOnce(null);
    const app = makeApp([requirePlatformAdmin()]);
    const res = await get(app, "valid.jwt.token");
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "FORBIDDEN" });
  });

  it("returns 403 when MFA has not been verified and the dev bypass is off", async () => {
    mockVerifyJwt.mockResolvedValueOnce({ sub: "pa-user-1" });
    mockExtractPlatformAdminContext.mockReturnValueOnce(PLATFORM_ADMIN_CTX);
    mockIsMfaVerified.mockResolvedValueOnce(false);
    mockMfaDevBypass = false;
    const app = makeApp([requirePlatformAdmin()]);
    const res = await get(app, "valid.jwt.token");
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "MFA_REQUIRED" });
  });

  it("allows a platform_admin token with MFA verified for the presented sign-in session", async () => {
    mockVerifyJwt.mockResolvedValueOnce({ sub: "pa-user-1" });
    mockExtractPlatformAdminContext.mockReturnValueOnce(PLATFORM_ADMIN_CTX);
    mockIsMfaVerified.mockResolvedValueOnce(true);
    mockMfaDevBypass = false;
    const app = makeApp([requirePlatformAdmin()]);
    const res = await get(app, "valid.jwt.token", "mfa-session-1");
    expect(res.status).toBe(200);
    expect(mockIsMfaVerified).toHaveBeenCalledWith(
      "pa-user-1",
      "mfa-session-1",
    );
  });

  it("checks without a session when the request carries none (a browser that never entered a code)", async () => {
    mockIsMfaVerified.mockReset();
    mockVerifyJwt.mockResolvedValueOnce({ sub: "pa-user-1" });
    mockExtractPlatformAdminContext.mockReturnValueOnce(PLATFORM_ADMIN_CTX);
    mockIsMfaVerified.mockResolvedValueOnce(false);
    mockMfaDevBypass = false;
    const app = makeApp([requirePlatformAdmin()]);
    const res = await get(app, "valid.jwt.token");
    expect(res.status).toBe(403);
    expect(mockIsMfaVerified).toHaveBeenCalledWith("pa-user-1", undefined);
  });

  it("allows a platform_admin token with MFA unverified when the dev bypass is on", async () => {
    mockVerifyJwt.mockResolvedValueOnce({ sub: "pa-user-1" });
    mockExtractPlatformAdminContext.mockReturnValueOnce(PLATFORM_ADMIN_CTX);
    mockIsMfaVerified.mockResolvedValueOnce(false);
    mockMfaDevBypass = true;
    const app = makeApp([requirePlatformAdmin()]);
    const res = await get(app, "valid.jwt.token");
    expect(res.status).toBe(200);
  });
});

describe("requireFreshMfa (ADR-022 step-up, #865)", () => {
  const PLATFORM_ADMIN_CTX = {
    userId: "pa-user-1",
    roles: ["platform_admin"],
    email: "ops@openwind.io",
    displayName: "Ops",
  };

  // Earlier tests can leave unconsumed mockResolvedValueOnce values queued (a dev-bypass test
  // never reads isMfaVerified), so reset before arranging.
  function arrangeVerifiedAdmin(): void {
    mockIsMfaVerified.mockReset();
    mockIsMfaFresh.mockReset();
    mockVerifyJwt.mockResolvedValueOnce({ sub: "pa-user-1" });
    mockExtractPlatformAdminContext.mockReturnValueOnce(PLATFORM_ADMIN_CTX);
    mockIsMfaVerified.mockResolvedValueOnce(true);
  }

  it("returns 403 MFA_REAUTH_REQUIRED when the sign-in is verified but not fresh", async () => {
    arrangeVerifiedAdmin();
    mockIsMfaFresh.mockResolvedValueOnce(false);
    mockMfaDevBypass = false;
    const app = makeApp([requirePlatformAdmin(), requireFreshMfa()]);
    const res = await get(app, "valid.jwt.token", "mfa-session-1");
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "MFA_REAUTH_REQUIRED" });
    expect(mockIsMfaFresh).toHaveBeenCalledWith("pa-user-1", "mfa-session-1");
  });

  it("allows the request when the admin is fresh", async () => {
    arrangeVerifiedAdmin();
    mockIsMfaFresh.mockResolvedValueOnce(true);
    mockMfaDevBypass = false;
    const app = makeApp([requirePlatformAdmin(), requireFreshMfa()]);
    const res = await get(app, "valid.jwt.token");
    expect(res.status).toBe(200);
  });

  it("skips the check, like requirePlatformAdmin, when the dev bypass is on", async () => {
    mockIsMfaFresh.mockReset();
    mockVerifyJwt.mockResolvedValueOnce({ sub: "pa-user-1" });
    mockExtractPlatformAdminContext.mockReturnValueOnce(PLATFORM_ADMIN_CTX);
    mockMfaDevBypass = true;
    const app = makeApp([requirePlatformAdmin(), requireFreshMfa()]);
    const res = await get(app, "valid.jwt.token");
    expect(res.status).toBe(200);
    expect(mockIsMfaFresh).not.toHaveBeenCalled();
  });

  it("does not run for an unauthenticated request (requirePlatformAdmin rejects first)", async () => {
    mockIsMfaFresh.mockReset();
    const app = makeApp([requirePlatformAdmin(), requireFreshMfa()]);
    const res = await get(app);
    expect(res.status).toBe(401);
    expect(mockIsMfaFresh).not.toHaveBeenCalled();
  });
});

describe("requirePlatformAdminIdentity", () => {
  const PLATFORM_ADMIN_CTX = {
    userId: "pa-user-1",
    roles: ["platform_admin"],
    email: "ops@openwind.io",
    displayName: "Ops",
  };

  it("returns 401 when Authorization header is absent", async () => {
    const app = makeApp([requirePlatformAdminIdentity()]);
    const res = await get(app);
    expect(res.status).toBe(401);
  });

  it("returns 403 when the token lacks the platform_admin role claim", async () => {
    mockVerifyJwt.mockResolvedValueOnce({ sub: "user-123" });
    mockExtractPlatformAdminContext.mockReturnValueOnce(null);
    const app = makeApp([requirePlatformAdminIdentity()]);
    const res = await get(app, "valid.jwt.token");
    expect(res.status).toBe(403);
  });

  it("allows a valid platform_admin token WITHOUT checking MFA at all", async () => {
    mockVerifyJwt.mockResolvedValueOnce({ sub: "pa-user-1" });
    mockExtractPlatformAdminContext.mockReturnValueOnce(PLATFORM_ADMIN_CTX);
    const app = makeApp([requirePlatformAdminIdentity()]);
    const res = await get(app, "valid.jwt.token");
    expect(res.status).toBe(200);
    expect(mockIsMfaVerified).not.toHaveBeenCalled();
  });

  it("falls back to the userinfo endpoint when the access token has no email claim", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({ name: "Platform Admin", email: "pa@real.com" }),
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      mockVerifyJwt.mockResolvedValueOnce({ sub: "pa-user-1" });
      mockExtractPlatformAdminContext.mockReturnValueOnce({
        ...PLATFORM_ADMIN_CTX,
        email: "",
      });
      const app = new Hono<{
        Variables: { platformAdmin: typeof PLATFORM_ADMIN_CTX };
      }>();
      app.get("/test", requirePlatformAdminIdentity(), (c) =>
        c.json(c.get("platformAdmin")),
      );
      const res = await app.request("/test", {
        headers: { Authorization: "Bearer some-token" },
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ email: "pa@real.com" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  function appReturningPlatformAdmin(): Hono<{
    Variables: { platformAdmin: typeof PLATFORM_ADMIN_CTX };
  }> {
    const app = new Hono<{
      Variables: { platformAdmin: typeof PLATFORM_ADMIN_CTX };
    }>();
    app.get("/test", requirePlatformAdminIdentity(), (c) =>
      c.json(c.get("platformAdmin")),
    );
    return app;
  }

  it("fills the display name from userinfo when the token only gives the user id", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({ name: "Tushar Sharma", email: "pa@real.com" }),
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      mockVerifyJwt.mockResolvedValueOnce({ sub: "pa-user-1" });
      mockExtractPlatformAdminContext.mockReturnValueOnce({
        ...PLATFORM_ADMIN_CTX,
        email: "",
        displayName: "pa-user-1",
      });
      const res = await appReturningPlatformAdmin().request("/test", {
        headers: { Authorization: "Bearer token-without-name" },
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        displayName: "Tushar Sharma",
        email: "pa@real.com",
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("falls back to the userinfo email when userinfo has no name either", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ email: "pa@real.com" }),
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      mockVerifyJwt.mockResolvedValueOnce({ sub: "pa-user-1" });
      mockExtractPlatformAdminContext.mockReturnValueOnce({
        ...PLATFORM_ADMIN_CTX,
        displayName: "pa-user-1",
      });
      const res = await appReturningPlatformAdmin().request("/test", {
        headers: { Authorization: "Bearer token-email-only-userinfo" },
      });
      expect(await res.json()).toMatchObject({
        displayName: "pa@real.com",
        email: PLATFORM_ADMIN_CTX.email,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not call userinfo when the token already has a name and email", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      mockVerifyJwt.mockResolvedValueOnce({ sub: "pa-user-1" });
      mockExtractPlatformAdminContext.mockReturnValueOnce(PLATFORM_ADMIN_CTX);
      const res = await appReturningPlatformAdmin().request("/test", {
        headers: { Authorization: "Bearer token-with-profile" },
      });
      expect(await res.json()).toMatchObject({ displayName: "Ops" });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps the user id as the name when userinfo fails, without failing the request", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 500 });
    vi.stubGlobal("fetch", fetchMock);
    try {
      mockVerifyJwt.mockResolvedValueOnce({ sub: "pa-user-1" });
      mockExtractPlatformAdminContext.mockReturnValueOnce({
        ...PLATFORM_ADMIN_CTX,
        displayName: "pa-user-1",
      });
      const res = await appReturningPlatformAdmin().request("/test", {
        headers: { Authorization: "Bearer token-userinfo-down" },
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ displayName: "pa-user-1" });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

// ── X-API-Key-Expires-At (ADR-012 OQ-1, Phase A spec R12) ─────────────────────

describe("X-API-Key-Expires-At on an API-key request", () => {
  const TENANT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const HEADER = "X-API-Key-Expires-At";
  const expiry = new Date("2027-03-01T10:20:30.000Z");

  function keyApp(row: Record<string, unknown>) {
    const mockDb = {
      execute: vi.fn().mockResolvedValue([row]),
      select: mockModuleDbSelect,
    };
    return makeApp([
      requireAuth(mockDb as unknown as Parameters<typeof requireAuth>[0]),
    ]);
  }
  const baseRow = {
    id: "key-id-1",
    tenant_id: TENANT,
    scopes: ["read"],
    key_hash_argon2: null,
  };

  it("states the key's expiry, as an ISO 8601 UTC time, on a successful request", async () => {
    const res = await get(keyApp({ ...baseRow, expires_at: expiry }), "sk_key");
    expect(res.status).toBe(200);
    expect(res.headers.get(HEADER)).toBe("2027-03-01T10:20:30.000Z");
  });

  it("writes the same time when the driver hands the expiry back as text", async () => {
    const res = await get(
      keyApp({ ...baseRow, expires_at: "2027-03-01T12:20:30+02:00" }),
      "sk_key",
    );
    expect(res.headers.get(HEADER)).toBe("2027-03-01T10:20:30.000Z");
  });

  it("sends no header for a key that never expires", async () => {
    const res = await get(keyApp({ ...baseRow, expires_at: null }), "sk_key");
    expect(res.status).toBe(200);
    expect(res.headers.has(HEADER)).toBe(false);
  });

  it("sends no header when the lookup returned no expiry column at all", async () => {
    const res = await get(keyApp(baseRow), "sk_key");
    expect(res.status).toBe(200);
    expect(res.headers.has(HEADER)).toBe(false);
  });

  it("sends no header when the stored value is not a date", async () => {
    const res = await get(
      keyApp({ ...baseRow, expires_at: "never" }),
      "sk_key",
    );
    expect(res.status).toBe(200);
    expect(res.headers.has(HEADER)).toBe(false);
  });

  it("never sets it for an unknown key", async () => {
    const mockDb = {
      execute: vi.fn().mockResolvedValue([]),
      select: mockModuleDbSelect,
    };
    const app = makeApp([
      requireAuth(mockDb as unknown as Parameters<typeof requireAuth>[0]),
    ]);
    const res = await get(app, "sk_unknown");
    expect(res.status).toBe(401);
    expect(res.headers.has(HEADER)).toBe(false);
  });

  it("never sets it when the key fails its argon2 check", async () => {
    mockArgon2Verify.mockResolvedValueOnce(false);
    const res = await get(
      keyApp({
        ...baseRow,
        key_hash_argon2: "$argon2id$stored",
        expires_at: expiry,
      }),
      "sk_tampered",
    );
    expect(res.status).toBe(401);
    expect(res.headers.has(HEADER)).toBe(false);
  });

  it("never sets it for a suspended tenant", async () => {
    // tenant status is cached per tenant id, so this test uses an id no earlier test did
    mockTenantRow = { status: "suspended", zitadelOrgId: "org-ccc" };
    const res = await get(
      keyApp({
        ...baseRow,
        tenant_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        expires_at: expiry,
      }),
      "sk_key",
    );
    expect(res.status).toBe(403);
    expect(res.headers.has(HEADER)).toBe(false);
  });

  it("never sets it when the caller's IP is not allowlisted", async () => {
    mockTenantRow = {
      status: "active",
      plan: "standard",
      config: { ip_allowlist: ["1.2.3.4"] },
      zitadelOrgId: "org-ccc",
    };
    const res = await keyApp({
      ...baseRow,
      tenant_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      expires_at: expiry,
    }).request("/test", {
      headers: { Authorization: "Bearer sk_key", "x-real-ip": "9.9.9.9" },
    });
    expect(res.status).toBe(403);
    expect(res.headers.has(HEADER)).toBe(false);
  });

  it("never sets it on a rate-limited request", async () => {
    mockCheckRateLimit.mockResolvedValueOnce({
      allowed: false,
      remaining: 0,
      resetAt: 123,
    });
    const res = await get(keyApp({ ...baseRow, expires_at: expiry }), "sk_key");
    expect(res.status).toBe(429);
    expect(res.headers.has(HEADER)).toBe(false);
  });

  it("is never set for a request authenticated with a user token", async () => {
    mockVerifyJwt.mockResolvedValueOnce({ sub: "user-123" });
    mockExtractAuthContext.mockReturnValueOnce(VALID_AUTH);
    const res = await get(makeApp([requireAuth()]), "valid.jwt");
    expect(res.status).toBe(200);
    expect(res.headers.has(HEADER)).toBe(false);
  });
});
