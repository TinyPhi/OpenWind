import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { AuthContext } from "@platform/auth";
import type * as PlatformAuth from "@platform/auth";
import type * as dbType from "@platform/db";

// ── Hoisted mutable auth fixture ──────────────────────────────────────────────

const { mockAuth } = vi.hoisted(() => ({
  mockAuth: {
    tenantId: "t-aaa",
    userId: "u-bbb",
    roles: ["admin"] as string[],
    email: "test@example.com",
  },
}));

// ── Mocks ─────────────────────────────────────────────────────────────────────

// Defaults to allowing everything — the SSRF guard's own enforcement logic
// is unit-tested in packages/auth/src/ssrf-guard.test.ts; here it's only
// stubbed so create.ts's call site has something to call, with dedicated
// tests below overriding it to reject.
const mockAssertExternalIssuerEgressAllowed = vi.fn(() =>
  Promise.resolve(undefined),
);

vi.mock("@platform/auth", async () => {
  // detectScopesFormat is pure and has no side effects worth mocking — use the
  // real implementation so this test's insertArg.scopesFormat assertions stay
  // meaningful instead of hardcoding a duplicate copy of its logic here.
  const actual = await vi.importActual<typeof PlatformAuth>("@platform/auth");
  return {
    requireAuth:
      () =>
      async (c: Context<{ Variables: { auth: AuthContext } }>, next: Next) => {
        c.set("auth", mockAuth as AuthContext);
        await next();
      },
    requireRole:
      (..._roles: string[]) =>
      async (_c: Context, next: Next) => {
        await next();
      },
    requireIntrospection: () => async (_c: Context, next: Next) => {
      await next();
    },
    hashApiKey: (key: string) => `sha256:${key}`,
    hashApiKeyArgon2: async (key: string) => `argon2id:${key}`,
    API_KEY_DEFAULT_TTL_DAYS: 365,
    API_KEY_SERVICE_TTL_DAYS: 365,
    API_KEY_PARTNER_TTL_DAYS: 90,
    detectScopesFormat: actual.detectScopesFormat,
    unknownTicketActionScopes: actual.unknownTicketActionScopes,
    assertExternalIssuerEgressAllowed: (...args: unknown[]) =>
      mockAssertExternalIssuerEgressAllowed(...args),
  };
});

const mockInsertValues = vi.fn();
const mockUpdateSet = vi.fn();
const mockWriteAuditEntry = vi.fn();

// Hoisted so tests can control what the pre-insert Client ID conflict lookup
// (the `db.select(...).from(apiKeys).where(...)` in create.ts — the bare,
// RLS-bypassing client, not the tenant-scoped `tx`) returns, without needing
// a real database.
const {
  mockSelectResult,
  mockInsertError,
  mockAppNameCandidates,
  mockServiceLookupRows,
  mockRegisteredServiceInsertError,
} = vi.hoisted(() => ({
  mockSelectResult: { rows: [] as unknown[] },
  // Lets a test simulate the database's own unique-violation on insert —
  // e.g. two concurrent requests racing for the same Client ID, both passing
  // the pre-insert check before either has inserted — so it can only ever be
  // caught here.
  mockInsertError: {
    error: null as { code: string; constraint_name: string } | null,
  },
  // Tenant-scoped applicationName conflict check's own select — defaults
  // to "no other active key in this tenant" (empty).
  mockAppNameCandidates: {
    rows: [] as Array<{
      id: string;
      applicationName: string | null;
      oidcClientId: string | null;
      expiresAt: Date | null;
    }>,
  },
  mockServiceLookupRows: {
    rows: [] as Array<{ id: string; status: "active" | "disabled" }>,
  },
  mockRegisteredServiceInsertError: {
    error: null as { code: string; constraint_name: string } | null,
  },
}));

// The slug-claim lock and cutoff run against real Postgres in
// tests/isolation/inline-service-slug-cutoff.isolation.test.ts; here only the call matters.
const mockLockSlugItemsForClaim = vi.hoisted(() =>
  vi.fn(
    async (
      _tx: unknown,
      _tenantId: string,
      _slug: string,
      options: { alwaysStampCutoff?: boolean } = {},
    ) => ({
      hasClosedItems: false,
      cutoff: options.alwaysStampCutoff === true ? "CUTOFF" : null,
    }),
  ),
);
vi.mock("./slug-claim-cutoff.js", () => ({
  lockSlugItemsForClaim: mockLockSlugItemsForClaim,
}));

vi.mock("@platform/db", async (importOriginal) => {
  const actual = await importOriginal<typeof dbType>();
  // The bare `db` client — used only for the pre-insert Client ID
  // conflict check/reclaim, which is deliberately global (bypasses RLS),
  // not tenant-scoped.
  const db = {
    select: () => db,
    from: () => db,
    where: () => Promise.resolve(mockSelectResult.rows),
    update: () => db,
    set: (...args: unknown[]) => {
      mockUpdateSet(...args);
      return db;
    },
  };
  const registeredServicesTable = { __table: "registered_services" };
  return {
    ...actual,
    db,
    withTenantContext: (_tenantId: unknown, fn: (tx: unknown) => unknown) => {
      let currentTable: unknown = null;
      const tx = {
        insert: (table?: unknown) => {
          currentTable = table;
          return tx;
        },
        values: (...args: unknown[]) => {
          mockInsertValues(...args);
          return tx;
        },
        returning: () => {
          if (currentTable === registeredServicesTable) {
            if (mockRegisteredServiceInsertError.error) {
              const cause = new Error(
                "duplicate key value violates unique constraint",
              );
              Object.assign(cause, mockRegisteredServiceInsertError.error);
              const err = new Error("Failed query", { cause });
              return Promise.reject(err);
            }
            return Promise.resolve([{ id: "svc-created-1" }]);
          }
          if (mockInsertError.error) {
            // Matches Drizzle's real shape: a DrizzleQueryError whose `.cause`
            // is the actual PostgresError carrying code/constraint_name — not
            // those fields on the thrown error itself.
            const cause = new Error(
              "duplicate key value violates unique constraint",
            );
            Object.assign(cause, mockInsertError.error);
            const err = new Error("Failed query", { cause });
            return Promise.reject(err);
          }
          return Promise.resolve([
            {
              id: "key-1",
              name: "test-key",
              scopes: [],
              scopesFormat: "role",
              createdAt: new Date(),
              expiresAt: new Date("2027-08-09T00:00:00Z"),
            },
          ]);
        },
        // Tenant-scoped applicationName conflict check (create.ts, migration
        // 0086/0088) — a separate select/update chain on the same tx object,
        // independent of the insert chain above. The real query now filters
        // by name in SQL (lower(btrim(...))) and takes .limit(1) — this mock
        // doesn't simulate that filtering, so fixtures must only ever set
        // mockAppNameCandidates.rows to what a real matching query would
        // actually return, not rely on this mock to skip non-matching rows.
        select: () => tx,
        from: (table?: unknown) => {
          currentTable = table;
          return tx;
        },
        where: () => tx,
        limit: () => {
          if (currentTable === registeredServicesTable) {
            return Promise.resolve(mockServiceLookupRows.rows);
          }
          return Promise.resolve(mockAppNameCandidates.rows);
        },
        update: () => tx,
        set: (...args: unknown[]) => {
          mockUpdateSet(...args);
          return tx;
        },
      };
      return fn(tx);
    },
    apiKeys: {},
    registeredServices: registeredServicesTable,
  };
});

vi.mock("@platform/audit", () => ({
  writeAuditEntry: (...args: unknown[]) => {
    mockWriteAuditEntry(...args);
    return Promise.resolve();
  },
}));

const { createApiKeyHandler } = await import("./create.js");

// ── Test app ──────────────────────────────────────────────────────────────────

function makeApp() {
  const app = new Hono<{ Variables: { auth: AuthContext } }>();
  app.post("/", ...createApiKeyHandler);
  return app;
}

function body(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({ name: "my-key", ...overrides });
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("POST /api-keys — scope ceiling guard (#223)", () => {
  beforeEach(() => {
    mockAuth.roles = ["admin"];
  });

  it("returns 201 when scopes match creator role exactly", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body({ scopes: ["admin"] }),
    });
    expect(res.status).toBe(201);
  });

  it("returns 201 when admin grants a lower-privilege scope (hierarchy check)", async () => {
    mockAuth.roles = ["admin"];
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body({ scopes: ["agent"] }),
    });
    expect(res.status).toBe(201);
  });

  it("returns 403 when agent attempts to grant admin scope — escalation blocked", async () => {
    mockAuth.roles = ["agent"];
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body({ scopes: ["admin"] }),
    });
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.error).toBe("FORBIDDEN");
  });

  it("returns 403 for an unknown scope string", async () => {
    mockAuth.roles = ["admin"];
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body({ scopes: ["custom_role"] }),
    });
    expect(res.status).toBe(403);
  });

  it("returns 201 for empty scopes array", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body({ scopes: [] }),
    });
    expect(res.status).toBe(201);
  });

  it("returns 201 for default (no scopes field)", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body(),
    });
    expect(res.status).toBe(201);
  });

  it("returns 403 when admin requests superadmin scope — privilege escalation blocked", async () => {
    mockAuth.roles = ["admin"];
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body({ scopes: ["superadmin"] }),
    });
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.error).toBe("FORBIDDEN");
  });

  it("returns 403 when admin requests a mix containing superadmin", async () => {
    mockAuth.roles = ["admin"];
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body({ scopes: ["admin", "superadmin"] }),
    });
    expect(res.status).toBe(403);
  });

  it("returns 201 when superadmin requests superadmin scope", async () => {
    mockAuth.roles = ["superadmin"];
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body({ scopes: ["superadmin"] }),
    });
    expect(res.status).toBe(201);
  });
});

describe("POST /api-keys — argon2id hash storage (#237)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuth.roles = ["admin"];
  });

  it("returns 201 and stores both SHA-256 and argon2id hashes", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body(),
    });

    expect(res.status).toBe(201);
    expect(mockInsertValues).toHaveBeenCalledOnce();

    const insertArg = mockInsertValues.mock.calls[0][0];
    expect(insertArg.keyHash).toMatch(/^sha256:/);
    expect(insertArg.keyHashArgon2).toMatch(/^argon2id:/);
  });

  it("raw key is returned in the response body exactly once", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body(),
    });

    const json = await res.json();
    expect(json.data.key).toMatch(/^sk_live_/);
    expect(json.data.keyHash).toBeUndefined();
    expect(json.data.keyHashArgon2).toBeUndefined();
  });
});

describe("POST /api-keys — lifecycle hardening (ADR-008 Decision #2/#3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuth.roles = ["admin"];
  });

  it("stamps created_by with the caller's userId and sets a non-null expiresAt", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body(),
    });

    expect(res.status).toBe(201);
    const insertArg = mockInsertValues.mock.calls[0][0];
    expect(insertArg.createdBy).toBe(mockAuth.userId);
    expect(insertArg.expiresAt).toBeInstanceOf(Date);
  });

  // Review finding (PR #373, L3): create.ts stamps scopesFormat on every
  // insert (ADR-008 Decision #6) — no prior assertion covered it.
  it("stamps scopesFormat on the insert and returns it in the response body", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body({ scopes: ["agent"] }),
    });

    expect(res.status).toBe(201);
    const insertArg = mockInsertValues.mock.calls[0][0];
    expect(insertArg.scopesFormat).toBe("role");

    const json = await res.json();
    expect(json.data.scopesFormat).toBe("role");
  });

  it("writes an audit entry for the new key (previously wrote none at all)", async () => {
    await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body({ name: "ci-key", scopes: ["agent"] }),
    });

    expect(mockWriteAuditEntry).toHaveBeenCalledOnce();
    const entry = mockWriteAuditEntry.mock.calls[0][1];
    expect(entry.action).toBe("created");
    expect(entry.resourceType).toBe("api_key");
    expect(entry.actorId).toBe(mockAuth.userId);
    expect(entry.resourceId).toBe("key-1");
  });

  it("returns expiresAt in the response body", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body(),
    });

    const json = await res.json();
    expect(json.data.expiresAt).toBeDefined();
  });
});

function thirdPartyBody(overrides: Record<string, unknown> = {}) {
  return body({
    scopes: ["entity:ticket:read"],
    applicationName: "Acme Helpdesk Sync",
    applicationContactEmail: "ops@acme.example",
    oidcClientId: "acme-helpdesk-sync-client",
    ...overrides,
  });
}

describe("POST /api-keys — third-party (action-scoped) keys (ADR-012 Phase A)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuth.roles = ["admin"];
    mockSelectResult.rows = [];
    mockInsertError.error = null;
    mockAppNameCandidates.rows = [];
  });

  it("returns 201 for a well-formed third-party key request, bypassing the role ceiling entirely", async () => {
    mockAuth.roles = ["agent"]; // would 403 on the role-format path (#223) — must not apply here
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody(),
    });
    expect(res.status).toBe(201);

    const insertArg = mockInsertValues.mock.calls[0][0];
    expect(insertArg.scopesFormat).toBe("action");
    expect(insertArg.applicationName).toBe("Acme Helpdesk Sync");
    expect(insertArg.oidcClientId).toBe("acme-helpdesk-sync-client");
  });

  it("stamps a 3-month expiry, not the internal-key default TTL", async () => {
    const before = Date.now();
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody(),
    });
    expect(res.status).toBe(201);

    const insertArg = mockInsertValues.mock.calls[0][0];
    const expiresAt = (insertArg.expiresAt as Date).getTime();
    const ninetyDaysMs = 90 * 24 * 60 * 60 * 1000;
    expect(expiresAt).toBeGreaterThan(before + ninetyDaysMs - 5000);
    expect(expiresAt).toBeLessThan(before + ninetyDaysMs + 5000);
  });

  it("treats application fields + an empty scopes array as an ordinary role-format request (201, not 422) — an empty array can never classify as action-format", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody({ scopes: [] }),
    });
    expect(res.status).toBe(201);
    const insertArg = mockInsertValues.mock.calls[0][0];
    expect(insertArg.scopesFormat).toBe("role");
  });

  it("returns 422 for an unknown entity:ticket:<verb> scope string", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody({ scopes: ["entity:ticket:delete"] }),
    });
    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.error).toBe("INVALID_SCOPES");
  });

  it("returns 422 when applicationName is missing", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody({ applicationName: undefined }),
    });
    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.error).toBe("VALIDATION_ERROR");
  });

  it("returns 422 when applicationContactEmail is missing", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody({ applicationContactEmail: undefined }),
    });
    expect(res.status).toBe(422);
  });

  it("returns 422 when oidcClientId is missing", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody({ oidcClientId: undefined }),
    });
    expect(res.status).toBe(422);
  });

  // #1562: `service:` is the origin client id a service key's records carry,
  // so a partner key must never be minted with it.
  it.each([
    "service:22222222-2222-4222-8222-222222222222",
    "SERVICE:22222222-2222-4222-8222-222222222222",
    "  service:anything",
    "service:",
  ])(
    "returns 422 and writes nothing for the reserved oidcClientId %j",
    async (oidcClientId) => {
      const res = await makeApp().request("/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: thirdPartyBody({ oidcClientId }),
      });
      expect(res.status).toBe(422);
      const json = await res.json();
      expect(json.error).toBe("VALIDATION_ERROR");
      expect(json.message).toContain("service:");
      expect(mockInsertValues).not.toHaveBeenCalled();
    },
  );

  it("still accepts an oidcClientId that only contains service: later on", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody({ oidcClientId: "acme-service:sync" }),
    });
    expect(res.status).toBe(201);
    const insertArg = mockInsertValues.mock.calls[0][0];
    expect(insertArg.oidcClientId).toBe("acme-service:sync");
  });

  it("returns 400 for a malformed applicationContactEmail", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody({ applicationContactEmail: "not-an-email" }),
    });
    expect(res.status).toBe(400);
  });

  it("returns 400 for an applicationContactEmail longer than the RFC 5321 320-char limit", async () => {
    // 317 'a's (local part) + "@a.com" (6 chars) = 323 total, over the
    // RFC 5321 320-char limit while still parsing as a well-formed email.
    const oversizedEmail = `${"a".repeat(317)}@a.com`;
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody({ applicationContactEmail: oversizedEmail }),
    });
    expect(res.status).toBe(400);
  });

  it("returns 409 when the Client ID is already held by another active (non-expired) key", async () => {
    mockSelectResult.rows = [
      { id: "other-key", expiresAt: new Date(Date.now() + 60_000) },
    ];
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody(),
    });
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.error).toBe("CLIENT_ID_IN_USE");
    expect(mockInsertValues).not.toHaveBeenCalled();
  });

  it("reclaims (auto-revokes) an expired-but-not-yet-revoked key holding the same Client ID, then succeeds", async () => {
    mockSelectResult.rows = [
      { id: "stale-expired-key", expiresAt: new Date(Date.now() - 60_000) },
    ];
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody(),
    });
    expect(res.status).toBe(201);
    expect(mockUpdateSet).toHaveBeenCalledOnce();
    const updateArg = mockUpdateSet.mock.calls[0][0];
    expect(updateArg.revokedAt).toBeInstanceOf(Date);
    expect(updateArg.revokedBy).toBe("system:expiry-reclaim");
    expect(mockInsertValues).toHaveBeenCalledOnce();
  });

  it("proceeds with no conflict check needed when no existing row holds the Client ID", async () => {
    mockSelectResult.rows = [];
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody(),
    });
    expect(res.status).toBe(201);
    expect(mockUpdateSet).not.toHaveBeenCalled();
  });

  it("returns 409 (not an unhandled 500) when the pre-insert check finds no conflict but the insert itself hits the unique index — e.g. two concurrent requests racing for the same Client ID", async () => {
    mockSelectResult.rows = []; // pre-check sees nothing — a concurrent insert wins the race first
    mockInsertError.error = {
      code: "23505",
      constraint_name: "api_keys_oidc_client_id_active_unique",
    };
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody(),
    });
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.error).toBe("CLIENT_ID_IN_USE");
  });

  it("does not misreport an unrelated unique-violation (a different constraint) as a Client ID conflict", async () => {
    mockSelectResult.rows = [];
    mockInsertError.error = {
      code: "23505",
      constraint_name: "api_keys_key_hash_key",
    };
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody(),
    });
    // Hono's default error handling resolves with a plain 500 for an
    // unhandled throw rather than rejecting the request() call — the point
    // of this test is just that it is NOT the specific 409 CLIENT_ID_IN_USE
    // response, i.e. the constraint-name check in create.ts's catch isn't
    // matching unrelated unique-violations.
    expect(res.status).not.toBe(409);
  });

  it("returns 422 (not an unhandled 500) when the insert hits any api_keys_<column>_length CHECK constraint — e.g. zitadelClientId's DB-layer bound (migration 0071)", async () => {
    mockSelectResult.rows = [];
    mockInsertError.error = {
      code: "23514",
      constraint_name: "api_keys_zitadel_client_id_length",
    };
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody(),
    });
    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.error).toBe("VALIDATION_ERROR");
  });

  it("does not misreport an unrelated CHECK-violation (a constraint not ending in _length) as a field-too-long error", async () => {
    mockSelectResult.rows = [];
    mockInsertError.error = {
      code: "23514",
      constraint_name: "api_keys_scopes_format_check",
    };
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody(),
    });
    expect(res.status).not.toBe(422);
  });
});

describe("POST /api-keys — external-org mapping (docs/specs/third-party-key-external-org-mapping.md)", () => {
  const EXTERNAL_ISSUER = "https://auth.external-idp-test.example";

  beforeEach(() => {
    vi.clearAllMocks();
    mockAuth.roles = ["admin"];
    mockSelectResult.rows = [];
    mockInsertError.error = null;
    mockAppNameCandidates.rows = [];
    mockAssertExternalIssuerEgressAllowed.mockReset();
    mockAssertExternalIssuerEgressAllowed.mockResolvedValue(undefined);
  });

  it("stores a valid externalIssuer/externalOrgId pair and runs it through the SSRF guard", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody({
        externalIssuer: EXTERNAL_ISSUER,
        externalOrgId: "external-org-1",
      }),
    });
    expect(res.status).toBe(201);
    const insertArg = mockInsertValues.mock.calls[0][0];
    expect(insertArg.externalIssuer).toBe(EXTERNAL_ISSUER);
    expect(insertArg.externalOrgId).toBe("external-org-1");
    expect(mockAssertExternalIssuerEgressAllowed).toHaveBeenCalledWith(
      EXTERNAL_ISSUER,
    );
  });

  it("returns 422 when externalOrgId is supplied without externalIssuer", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody({ externalOrgId: "external-org-orphan" }),
    });
    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.error).toBe("VALIDATION_ERROR");
    expect(mockAssertExternalIssuerEgressAllowed).not.toHaveBeenCalled();
  });

  it("returns 422 ORG_MAPPING_REQUIRED when externalIssuer is supplied without externalOrgId", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody({ externalIssuer: EXTERNAL_ISSUER }),
    });
    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.error).toBe("ORG_MAPPING_REQUIRED");
  });

  it("rejects externalIssuer/externalOrgId on a role-format key", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body({
        externalIssuer: EXTERNAL_ISSUER,
        externalOrgId: "external-org-role-format",
      }),
    });
    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.error).toBe("VALIDATION_ERROR");
  });

  // Security-review finding (docs/specs/third-party-key-external-org-mapping.md
  // Phase 2): create.ts must actually invoke the SSRF guard and fail closed
  // when it rejects, not just import it unused.
  it("returns 422 (not 201, not an unhandled 500) when the SSRF guard rejects the externalIssuer", async () => {
    mockAssertExternalIssuerEgressAllowed.mockRejectedValueOnce(
      new Error(
        'Issuer host "169.254.169.254" resolves to a private/reserved address',
      ),
    );
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody({
        externalIssuer: "https://169.254.169.254",
        externalOrgId: "external-org-blocked",
      }),
    });
    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.error).toBe("VALIDATION_ERROR");
    expect(mockInsertValues).not.toHaveBeenCalled();
  });

  // PR #545 review (PrabhuVijit, MUST FIX): a trailing-slash externalIssuer
  // is a valid URL that passed unnoticed through every branch above and was
  // stored verbatim -- breaking discovery/JWKS-cache-key/jwtVerify at
  // verification time on an otherwise-correct issuer. Prove-it pattern:
  // would fail against the pre-fix code (insertArg.externalIssuer would
  // equal the raw, slash-suffixed input).
  it("normalizes a trailing-slash externalIssuer before storage", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody({
        externalIssuer: `${EXTERNAL_ISSUER}/`,
        externalOrgId: "external-org-trailing-slash",
      }),
    });
    expect(res.status).toBe(201);
    const insertArg = mockInsertValues.mock.calls[0][0];
    expect(insertArg.externalIssuer).toBe(EXTERNAL_ISSUER);
  });

  // PR #545 review (PrabhuVijit, MUST FIX): a direct API caller (bypassing
  // the admin UI's own trim) could previously store a whitespace-padded
  // externalOrgId that would never match a real OIDC org claim value.
  it("trims whitespace from externalOrgId before storage", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody({
        externalIssuer: EXTERNAL_ISSUER,
        externalOrgId: "  external-org-padded  ",
      }),
    });
    expect(res.status).toBe(201);
    const insertArg = mockInsertValues.mock.calls[0][0];
    expect(insertArg.externalOrgId).toBe("external-org-padded");
  });

  it("rejects a malformed externalIssuer with a clean 400 (schema-level url() validation), never reaching the SSRF guard", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody({
        externalIssuer: "not-a-url",
        externalOrgId: "external-org-malformed",
      }),
    });
    expect(res.status).toBe(400);
    expect(mockAssertExternalIssuerEgressAllowed).not.toHaveBeenCalled();
  });
});

describe("POST /api-keys — applicationName uniqueness (migration 0086, admin-ui card-view grouping)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuth.roles = ["admin"];
    mockSelectResult.rows = [];
    mockInsertError.error = null;
    mockAppNameCandidates.rows = [];
  });

  it("returns 409 APPLICATION_NAME_IN_USE when another active key in this tenant already uses the same normalized name (different Client ID)", async () => {
    mockAppNameCandidates.rows = [
      {
        id: "other-key-1",
        applicationName: "  Acme Helpdesk Sync ",
        oidcClientId: "some-other-client-id",
        expiresAt: new Date(Date.now() + 60_000),
      },
    ];
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody({ applicationName: "acme helpdesk sync" }),
    });
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.error).toBe("APPLICATION_NAME_IN_USE");
    expect(mockInsertValues).not.toHaveBeenCalled();
  });

  it("does not conflict with itself when the matching row shares the same Client ID (e.g. a stale read of the same registration)", async () => {
    mockAppNameCandidates.rows = [
      {
        id: "other-key-1",
        applicationName: "Acme Helpdesk Sync",
        oidcClientId: "acme-helpdesk-sync-client",
        expiresAt: new Date(Date.now() + 60_000),
      },
    ];
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody({ applicationName: "Acme Helpdesk Sync" }),
    });
    expect(res.status).toBe(201);
  });

  it("reclaims (auto-revokes) an expired-but-not-yet-revoked name conflict, then succeeds", async () => {
    mockAppNameCandidates.rows = [
      {
        id: "stale-expired-key",
        applicationName: "Acme Helpdesk Sync",
        oidcClientId: "some-other-client-id",
        expiresAt: new Date(Date.now() - 60_000),
      },
    ];
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody({ applicationName: "Acme Helpdesk Sync" }),
    });
    expect(res.status).toBe(201);
    expect(mockUpdateSet).toHaveBeenCalledOnce();
    const updateArg = mockUpdateSet.mock.calls[0][0] as {
      revokedAt: Date;
      revokedBy: string;
    };
    expect(updateArg.revokedAt).toBeInstanceOf(Date);
    expect(updateArg.revokedBy).toBe("system:expiry-reclaim");
  });

  it("returns 409 (not an unhandled 500) when the pre-insert check finds no conflict but the insert itself hits the applicationName unique index — e.g. two concurrent requests racing for the same normalized name", async () => {
    mockAppNameCandidates.rows = [];
    mockInsertError.error = {
      code: "23505",
      constraint_name: "api_keys_tenant_application_name_active_unique",
    };
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody(),
    });
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.error).toBe("APPLICATION_NAME_IN_USE");
  });

  it("proceeds with no conflict when no other key shares the normalized name", async () => {
    // The name-conflict lookup now filters by name in SQL (lower(btrim(...)))
    // — a real query for this request's applicationName would never return
    // an unrelated "Totally Different App" row in the first place, so the
    // correct fixture for "no conflict" is simply no rows.
    mockAppNameCandidates.rows = [];
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody(),
    });
    expect(res.status).toBe(201);
    expect(mockUpdateSet).not.toHaveBeenCalled();
  });
});

describe("POST /api-keys — service keys (#1473 PR 1)", () => {
  const SERVICE_ID = "22222222-2222-4222-8222-222222222222";

  beforeEach(() => {
    vi.clearAllMocks();
    mockAuth.userId = "u-bbb";
    mockAuth.roles = ["admin"];
    mockSelectResult.rows = [];
    mockInsertError.error = null;
    mockAppNameCandidates.rows = [];
    mockServiceLookupRows.rows = [{ id: SERVICE_ID, status: "active" }];
    mockRegisteredServiceInsertError.error = null;
  });

  it("refuses API key callers (apikey:*) from minting partner keys with 403 and inserts nothing (M-2)", async () => {
    mockAuth.userId = "apikey:key-admin-1";
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody(),
    });
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json).toEqual({
      error: "FORBIDDEN",
      message:
        "API keys cannot mint or rotate API keys; a signed-in person is required.",
    });
    expect(mockInsertValues).not.toHaveBeenCalled();
    expect(mockWriteAuditEntry).not.toHaveBeenCalled();
  });

  it("refuses API key callers (apikey:*) from minting service keys with 403 and inserts nothing (M-2)", async () => {
    mockAuth.userId = "apikey:key-admin-1";
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body({
        keyKind: "service",
        serviceId: SERVICE_ID,
        scopes: ["entity:ticket:read"],
      }),
    });
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json).toEqual({
      error: "FORBIDDEN",
      message:
        "API keys cannot mint or rotate API keys; a signed-in person is required.",
    });
    expect(mockInsertValues).not.toHaveBeenCalled();
    expect(mockWriteAuditEntry).not.toHaveBeenCalled();
  });

  it("mints a service key for an existing active serviceId with 365-day expiry and no partner fields", async () => {
    mockServiceLookupRows.rows = [{ id: SERVICE_ID, status: "active" }];
    const before = Date.now();
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body({
        keyKind: "service",
        serviceId: SERVICE_ID,
        scopes: [
          "entity:ticket:create",
          "entity:ticket:read",
          "entity:ticket:comment",
          "entity:ticket:subticket",
          "entity:ticket:attach",
        ],
      }),
    });
    const after = Date.now();
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.data.key).toMatch(/^sk_live_/);
    const insertArg = mockInsertValues.mock.calls[0]?.[0] as Record<
      string,
      unknown
    >;
    expect(insertArg.keyKind).toBe("service");
    expect(insertArg.serviceId).toBe(SERVICE_ID);
    expect(insertArg.scopesFormat).toBe("action");
    expect(insertArg.oidcClientId).toBeUndefined();
    expect(insertArg.externalIssuer).toBeUndefined();
    expect(insertArg.externalOrgId).toBeUndefined();
    const expiresAt = insertArg.expiresAt as Date;
    const yearMs = 365 * 24 * 60 * 60 * 1000;
    expect(expiresAt.getTime()).toBeGreaterThanOrEqual(before + yearMs - 1000);
    expect(expiresAt.getTime()).toBeLessThanOrEqual(after + yearMs + 1000);
    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        resourceType: "api_key",
        action: "created",
        afterSnapshot: expect.objectContaining({
          keyKind: "service",
          serviceId: SERVICE_ID,
        }),
      }),
    );
  });

  it("registers a new service inline with optional sourceSlug and audits both rows", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body({
        keyKind: "service",
        serviceName: "Billing Sync Bot",
        serviceContactEmail: "ops@example.com",
        sourceSlug: "billing-sync",
        scopes: ["entity:ticket:read"],
      }),
    });
    expect(res.status).toBe(201);
    expect(mockInsertValues).toHaveBeenCalledTimes(2);
    const serviceArg = mockInsertValues.mock.calls[0]?.[0] as Record<
      string,
      unknown
    >;
    expect(serviceArg.name).toBe("Billing Sync Bot");
    expect(serviceArg.sourceSlug).toBe("billing-sync");
    expect(serviceArg.contactEmail).toBe("ops@example.com");
    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        resourceType: "registered_service",
        resourceId: "svc-created-1",
        action: "created",
      }),
    );
  });

  it("mints a service key with entity:ticket:transition now that transitions carry servicePermitted (T20)", async () => {
    mockServiceLookupRows.rows = [{ id: SERVICE_ID, status: "active" }];
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body({
        keyKind: "service",
        serviceId: SERVICE_ID,
        scopes: ["entity:ticket:read", "entity:ticket:transition"],
      }),
    });
    expect(res.status).toBe(201);
    const insertArg = mockInsertValues.mock.calls[0]?.[0] as Record<
      string,
      unknown
    >;
    expect(insertArg.keyKind).toBe("service");
    expect(insertArg.scopes).toContain("entity:ticket:transition");
  });

  it("returns 422 SERVICE_DISABLED when minting a key for a disabled service", async () => {
    mockServiceLookupRows.rows = [{ id: SERVICE_ID, status: "disabled" }];
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body({
        keyKind: "service",
        serviceId: SERVICE_ID,
        scopes: ["entity:ticket:read"],
      }),
    });
    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.error).toBe("SERVICE_DISABLED");
    expect(mockInsertValues).not.toHaveBeenCalled();
  });

  it("returns 409 SOURCE_SLUG_IN_USE when inline sourceSlug collides", async () => {
    mockRegisteredServiceInsertError.error = {
      code: "23505",
      constraint_name: "registered_services_tenant_source_slug_unique",
    };
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body({
        keyKind: "service",
        serviceName: "Collision Bot",
        serviceContactEmail: "ops@example.com",
        sourceSlug: "taken-slug",
        scopes: ["entity:ticket:read"],
      }),
    });
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.error).toBe("SOURCE_SLUG_IN_USE");
  });

  it("returns 409 SERVICE_NAME_IN_USE when inline serviceName collides", async () => {
    mockRegisteredServiceInsertError.error = {
      code: "23505",
      constraint_name: "registered_services_tenant_name_active_unique",
    };
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body({
        keyKind: "service",
        serviceName: "Duplicate Bot",
        serviceContactEmail: "ops@example.com",
        scopes: ["entity:ticket:read"],
      }),
    });
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.error).toBe("SERVICE_NAME_IN_USE");
  });

  it("returns 422 when sourceSlug is paired with serviceId or used on a partner key", async () => {
    const resWithServiceId = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body({
        keyKind: "service",
        serviceId: SERVICE_ID,
        sourceSlug: "billing-sync",
        scopes: ["entity:ticket:read"],
      }),
    });
    expect(resWithServiceId.status).toBe(422);

    const resPartner = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body({
        keyKind: "partner",
        sourceSlug: "billing-sync",
        applicationName: "Acme",
        applicationContactEmail: "ops@acme.example",
        oidcClientId: "acme-client",
        scopes: ["entity:ticket:read"],
      }),
    });
    expect(resPartner.status).toBe(422);
  });

  it("returns 400 when sourceSlug fails format validation", async () => {
    for (const badSlug of [
      "Bad_Slug",
      "",
      "-leading",
      "trailing-",
      "double--dash",
      "a".repeat(65),
    ]) {
      const res = await makeApp().request("/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: body({
          keyKind: "service",
          serviceName: "Bad Slug Bot",
          serviceContactEmail: "ops@example.com",
          sourceSlug: badSlug,
          scopes: ["entity:ticket:read"],
        }),
      });
      expect(res.status).toBe(400);
    }
  });

  it("returns 422 when a service key requests a delete scope", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body({
        keyKind: "service",
        serviceId: SERVICE_ID,
        scopes: ["entity:ticket:delete"],
      }),
    });
    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.error).toBe("INVALID_SCOPES");
  });

  it("returns 422 when a service key uses role-format or empty scopes", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body({
        keyKind: "service",
        serviceId: SERVICE_ID,
        scopes: ["admin"],
      }),
    });
    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.error).toBe("INVALID_SCOPES");
  });

  it("returns 422 when a service key supplies oidcClientId, externalIssuer, or externalOrgId", async () => {
    const withOidc = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body({
        keyKind: "service",
        serviceId: SERVICE_ID,
        oidcClientId: "forbidden-client-id",
        scopes: ["entity:ticket:read"],
      }),
    });
    expect(withOidc.status).toBe(422);
    expect((await withOidc.json()).error).toBe("VALIDATION_ERROR");

    const withExternalIssuer = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body({
        keyKind: "service",
        serviceId: SERVICE_ID,
        externalIssuer: "https://auth.external-idp-test.example",
        scopes: ["entity:ticket:read"],
      }),
    });
    expect(withExternalIssuer.status).toBe(422);
    expect((await withExternalIssuer.json()).error).toBe("VALIDATION_ERROR");

    const withExternalOrgId = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body({
        keyKind: "service",
        serviceId: SERVICE_ID,
        externalOrgId: "external-org-forbidden",
        scopes: ["entity:ticket:read"],
      }),
    });
    expect(withExternalOrgId.status).toBe(422);
    expect((await withExternalOrgId.json()).error).toBe("VALIDATION_ERROR");
  });

  it("returns 422 when a partner key supplies serviceId/serviceName/serviceContactEmail", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: thirdPartyBody({ serviceId: SERVICE_ID }),
    });
    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.error).toBe("VALIDATION_ERROR");
  });

  it("returns 422 when a service key supplies both serviceId and inline fields", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body({
        keyKind: "service",
        serviceId: SERVICE_ID,
        serviceName: "Bot",
        serviceContactEmail: "ops@example.com",
        scopes: ["entity:ticket:read"],
      }),
    });
    expect(res.status).toBe(422);
  });

  it("returns 422 when a service key supplies neither serviceId nor inline fields", async () => {
    const res = await makeApp().request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body({
        keyKind: "service",
        scopes: ["entity:ticket:read"],
      }),
    });
    expect(res.status).toBe(422);
  });
});
