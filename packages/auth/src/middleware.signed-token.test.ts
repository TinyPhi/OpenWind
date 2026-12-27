/**
 * The middleware with nothing faked between the token and the context: a really signed token is verified by
 * the identity adapter and built into the request's auth (ADR-032 slice S1). Only the provider's key set,
 * the database and Redis are replaced.
 */
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Jose from "jose";
import type { JWK, KeyLike } from "jose";

const keys = vi.hoisted(() => ({
  privateKey: undefined as unknown as KeyLike,
  localJwks: undefined as unknown,
}));

vi.mock("@platform/config", () => ({
  env: {
    NODE_ENV: "test",
    IDENTITY_PROVIDER: "zitadel",
    ZITADEL_ISSUER: "https://zitadel.example.com",
    ZITADEL_AUDIENCE: "platform-api",
    JWT_MAX_TOKEN_AGE_SECONDS: 900,
    RATE_LIMIT_TENANT_PER_MIN: 100,
    RATE_LIMIT_API_KEY_PER_MIN: 200,
    RATE_LIMIT_API_KEY_PERSON_PER_MIN: 20,
  },
}));

vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@platform/redis", () => ({
  getRedis: vi.fn(),
  closeRedis: vi.fn(),
  checkRateLimit: vi
    .fn()
    .mockResolvedValue({ allowed: true, remaining: 99, resetAt: 0 }),
}));

// Every query answers with one active tenant row, whatever is chained onto it.
vi.mock("@platform/db", () => {
  const row = {
    id: "tenant-1",
    status: "active",
    plan: "standard",
    config: {},
    zitadelOrgId: "org-1",
    trialEndsAt: null,
  };
  const query: unknown = new Proxy(function () {}, {
    get: (_target, key) =>
      key === "then"
        ? (resolve: (rows: unknown[]) => void) => resolve([row])
        : query,
    apply: () => query,
  });
  return {
    db: query,
    tenants: {},
    tenantUsers: {},
    apiKeys: {},
    registeredServices: {},
    withTenantContext: (_tenantId: string, fn: (tx: unknown) => unknown) =>
      fn(query),
  };
});

vi.mock("jose", async (importOriginal) => {
  const actual = await importOriginal<typeof Jose>();
  const pair = await actual.generateKeyPair("RS256");
  const jwk: JWK = {
    ...(await actual.exportJWK(pair.publicKey)),
    kid: "trusted",
    alg: "RS256",
  };
  keys.privateKey = pair.privateKey;
  keys.localJwks = actual.createLocalJWKSet({ keys: [jwk] });
  return { ...actual, createRemoteJWKSet: () => keys.localJwks };
});

const { SignJWT } = await import("jose");
const { requireAuth } = await import("./middleware.js");

async function sign(
  claims: Record<string, unknown>,
  audience = "platform-api",
): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: "trusted" })
    .setIssuer("https://zitadel.example.com")
    .setAudience(audience)
    .setSubject("user-1")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(keys.privateKey);
}

const person = {
  "urn:zitadel:iam:user:resourceowner:id": "org-1",
  "urn:zitadel:iam:org:project:roles": { agent: {} },
  email: "asha@example.test",
  name: "Asha Rao",
};

function app(): Hono {
  const hono = new Hono();
  hono.get("/me", requireAuth(), (c) =>
    c.json((c as unknown as { get: (k: string) => unknown }).get("auth")),
  );
  return hono;
}

const call = async (token: string): Promise<Response> =>
  app().request("/me", { headers: { Authorization: `Bearer ${token}` } });

beforeEach(() => vi.clearAllMocks());

describe("requireAuth with a signed token", () => {
  it("builds the request's auth from the token's claims", async () => {
    const res = await call(await sign(person));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      userId: "user-1",
      tenantId: "tenant-1",
      orgId: "org-1",
      roles: ["agent"],
      email: "asha@example.test",
      displayName: "Asha Rao",
    });
  });

  it("refuses a token minted for another audience", async () => {
    const res = await call(await sign(person, "someone-else"));

    expect(res.status).toBe(401);
  });

  it("refuses a platform operator on a tenant route", async () => {
    const res = await call(
      await sign({
        ...person,
        "urn:zitadel:iam:org:project:roles": { platform_admin: {} },
      }),
    );

    expect(res.status).toBe(403);
  });
});
