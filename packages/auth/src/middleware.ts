import { createMiddleware } from "hono/factory";
import { and, eq, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { hash as argon2Hash, verify as argon2Verify } from "@node-rs/argon2";
import type { Context, Next, MiddlewareHandler } from "hono";
import { env } from "@platform/config";
import type { DbOrTx } from "@platform/db";
import {
  db,
  apiKeys,
  tenants,
  tenantUsers,
  withTenantContext,
} from "@platform/db";
import { logger } from "@platform/logger";
import { getRedis, checkRateLimit } from "@platform/redis";
import {
  authContextFromIdentity,
  platformAdminContextFromIdentity,
  PLATFORM_ADMIN_ROLE,
} from "./jwks.js";
import { getIdentityProvider } from "./identity-provider/index.js";
import type { AuthContext, PlatformAdminAuthContext } from "./types.js";
import {
  isMfaVerified,
  isMfaFresh,
  PLATFORM_ADMIN_MFA_SESSION_HEADER,
} from "./platform-admin-mfa.js";
import {
  getCachedTenantStatus,
  setCachedTenantStatus,
  getCachedTenantPlan,
  setCachedTenantPlan,
  getCachedTenantIpAllowlist,
  setCachedTenantIpAllowlist,
  getCachedTenantTrialEndsAt,
} from "./tenant-status-cache.js";
import * as ipaddr from "ipaddr.js";
import { getConnInfo } from "@hono/node-server/conninfo";
import { getTenantRateLimitOverride } from "./tenant-rate-limit.js";
import { applicationActorIdFromUserId } from "./application-actor-id.js";

const TENANT_RATE_LIMIT_WINDOW_SECONDS = 60;
const API_KEY_RATE_LIMIT_WINDOW_SECONDS = 60;

/**
 * ADR-012 Phase G, ADR-013 — per-key aggregate tier, on top of the tenant
 * tier above. Keyed on the api_keys row id (parsed from auth.userId's
 * "apikey:<id>" prefix), not the raw secret. Same fail-open contract as
 * enforceTenantRateLimit -- checkRateLimit's own bounded timeout plus a
 * second try/catch layer here.
 */
async function enforceApiKeyRateLimit(
  c: Context<AuthVariables>,
  applicationActorId: string,
): Promise<Response | null> {
  try {
    const { allowed, remaining, resetAt } = await checkRateLimit(
      getRedis(),
      `rl:api-key:${applicationActorId}`,
      env.RATE_LIMIT_API_KEY_PER_MIN,
      API_KEY_RATE_LIMIT_WINDOW_SECONDS,
    );

    c.header("x-ratelimit-key-limit", String(env.RATE_LIMIT_API_KEY_PER_MIN));
    c.header("x-ratelimit-key-remaining", String(remaining));
    c.header("x-ratelimit-key-reset", String(resetAt));

    if (!allowed) {
      return c.json(
        { error: "RATE_LIMITED", message: "Too many requests" },
        429,
      );
    }
    return null;
  } catch (err) {
    logger.warn(
      { err, applicationActorId },
      "auth: api-key rate-limit check failed unexpectedly — failing open",
    );
    return null;
  }
}

/**
 * Extract the client IP address from request headers or transport remote address.
 */
function getClientIp(c: Context): string {
  let peerIp = "unknown";
  try {
    const info = getConnInfo(c);
    if (info.remote.address) {
      peerIp = info.remote.address;
    }
  } catch {
    // Ignore error if connection info is not resolvable
  }
  return clientIpFrom(peerIp, (name) => c.req.header(name));
}

/**
 * The caller's address: the peer, or what a trusted proxy (TRUST_PROXY) says it forwarded for.
 * Shared with connections that have no Hono context, such as a websocket upgrade.
 */
export function clientIpFrom(
  peerIp: string,
  header: (name: string) => string | undefined,
): string {
  const trustProxy = env.TRUST_PROXY;
  let isTrusted = false;

  if (trustProxy === "true") {
    isTrusted = true;
  } else if (trustProxy === "false") {
    isTrusted = false;
  } else {
    // Parse as comma-separated IPs/CIDRs
    const trustedProxies = trustProxy
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (peerIp !== "unknown") {
      isTrusted = checkIpInAllowlist(peerIp, trustedProxies);
    }
  }

  if (isTrusted) {
    const realIp = header("x-real-ip")?.trim();
    if (realIp && realIp.length > 0) return realIp;

    const forwardedFor = header("x-forwarded-for");
    const fromForwarded = forwardedFor
      ? forwardedFor.split(",")[0]?.trim()
      : null;
    if (fromForwarded && fromForwarded.length > 0) return fromForwarded;
  }

  return peerIp;
}

/**
 * Check if the given client IP matches any of the single IPs or CIDR subnets in the allowlist.
 */
export function checkIpInAllowlist(
  ipStr: string,
  allowlist: string[],
): boolean {
  if (allowlist.length === 0) return true;

  let addr: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    addr = ipaddr.parse(ipStr);
  } catch {
    return false; // Unparseable IP is blocked (fail-safe)
  }

  const normalized: ipaddr.IPv4 | ipaddr.IPv6 =
    addr.kind() === "ipv6" && (addr as ipaddr.IPv6).isIPv4MappedAddress()
      ? (addr as ipaddr.IPv6).toIPv4Address()
      : addr;

  for (const range of allowlist) {
    try {
      if (range.includes("/")) {
        // CIDR range
        const [network, prefix] = ipaddr.parseCIDR(range);
        const normalizedNetwork =
          network.kind() === "ipv6" &&
          (network as ipaddr.IPv6).isIPv4MappedAddress()
            ? (network as ipaddr.IPv6).toIPv4Address()
            : network;
        const normalizedPrefix =
          network.kind() === "ipv6" &&
          (network as ipaddr.IPv6).isIPv4MappedAddress()
            ? prefix - 96
            : prefix;
        if (
          normalized.kind() === normalizedNetwork.kind() &&
          normalized.match(normalizedNetwork, normalizedPrefix)
        ) {
          return true;
        }
      } else {
        // Single IP
        const parsed = ipaddr.parse(range);
        const normalizedRange =
          parsed.kind() === "ipv6" &&
          (parsed as ipaddr.IPv6).isIPv4MappedAddress()
            ? (parsed as ipaddr.IPv6).toIPv4Address()
            : parsed;
        if (
          normalized.kind() === normalizedRange.kind() &&
          normalized.toString() === normalizedRange.toString()
        ) {
          return true;
        }
      }
    } catch {
      // Ignore parsing errors for this range, check next
    }
  }

  return false;
}

/**
 * enforceTenantIpAllowlist — blocks requests from unauthorized IP addresses.
 * Returns a 403 Response if blocked, or null to let the caller proceed.
 */
async function enforceTenantIpAllowlist(
  c: Context<AuthVariables>,
  tenantId: string,
): Promise<Response | null> {
  try {
    const ipAllowlist = await resolveTenantIpAllowlist(tenantId);
    if (ipAllowlist.length > 0) {
      const clientIp = getClientIp(c);
      if (!checkIpInAllowlist(clientIp, ipAllowlist)) {
        logger.warn(
          { tenantId, clientIp, ipAllowlist },
          "ip-allowlist: blocked request from unauthorized IP",
        );
        return c.json(
          { error: "FORBIDDEN", message: "IP address not allowlisted" },
          403,
        );
      }
    }
    return null;
  } catch (err) {
    logger.error(
      { err, tenantId },
      "ip-allowlist: check failed unexpectedly — failing closed",
    );
    return c.json(
      { error: "SERVICE_UNAVAILABLE", message: "Security check failed" },
      503,
    );
  }
}

/**
 * Post-auth, tenant-scoped rate limit (#195). Runs only after the JWT/API-key
 * has been verified, so unlike the pre-auth IP-based stage (apps/api's
 * rate-limit middleware), the key here is unforgeable — a client cannot get
 * a fresh bucket by varying an unverified claim. Returns a 429 Response when
 * exceeded, or null to let the caller proceed.
 *
 * checkRateLimit itself already fails open (bounded timeout, never throws —
 * see packages/redis/src/rate-limit.ts). The try/catch here is a second,
 * independent layer: this runs on every authenticated request across the
 * whole API, so if that contract were ever violated by a future change, the
 * failure mode must still be "request proceeds," never "500s the entire API."
 */
async function enforceTenantRateLimit(
  c: Context<AuthVariables>,
  tenantId: string,
): Promise<Response | null> {
  try {
    // ADR-012 Phase G, spec R2 -- an admin-editable per-tenant override
    // (tenants.config.rate_limit_per_min) takes precedence over the flat
    // env default when set. Cached 5s in-process (tenant-rate-limit.ts) so
    // this doesn't add a DB round-trip to every authenticated request.
    const override = await getTenantRateLimitOverride(db, tenantId);
    const limit = override ?? env.RATE_LIMIT_TENANT_PER_MIN;

    const { allowed, remaining, resetAt } = await checkRateLimit(
      getRedis(),
      `rl:tenant:${tenantId}`,
      limit,
      TENANT_RATE_LIMIT_WINDOW_SECONDS,
    );

    c.header("x-ratelimit-limit", String(limit));
    c.header("x-ratelimit-remaining", String(remaining));
    c.header("x-ratelimit-reset", String(resetAt));

    if (!allowed) {
      return c.json(
        { error: "RATE_LIMITED", message: "Too many requests" },
        429,
      );
    }
    return null;
  } catch (err) {
    logger.warn(
      { err, tenantId },
      "auth: tenant rate-limit check failed unexpectedly — failing open",
    );
    return null;
  }
}

/**
 * enforceTenantBillingGate — billing plan enforcement gate. Peers to the rate-limiter,
 * increments daily request counter and blocks file uploads if storage is degraded.
 */
async function enforceTenantBillingGate(
  c: Context<AuthVariables>,
  tenantId: string,
): Promise<Response | null> {
  try {
    const redis = getRedis();

    // 1. Increment daily API calls counter (expire in 48h to prevent key accumulation)
    const todayStr = new Date().toISOString().split("T")[0];
    const apiCallsKey = `usage:${tenantId}:${todayStr}:api_calls`;
    await redis
      .multi()
      .incr(apiCallsKey)
      .expire(apiCallsKey, 172800)
      .exec()
      .catch((err: unknown) => {
        logger.warn(
          { err, tenantId },
          "billingGate: failed to increment Redis API calls counter with expiry",
        );
      });
    // 2. Check current degraded state in Redis
    const degradedKey = `degraded:${tenantId}`;
    const degraded = await redis.smembers(degradedKey);

    if (degraded.length > 0) {
      c.header("X-Tenant-Degraded", degraded.join(","));

      // Block request if API calls are degraded
      if (degraded.includes("api_calls")) {
        return c.json(
          { error: "QUOTA_EXCEEDED", message: "API calls quota exceeded" },
          422,
        );
      }

      // Block AI features if AI tokens are degraded
      if (
        degraded.includes("ai_tokens") &&
        (c.req.path.includes("/ai") || c.req.path.includes("/copilot"))
      ) {
        return c.json(
          { error: "QUOTA_EXCEEDED", message: "AI tokens quota exceeded" },
          422,
        );
      }

      // Block new uploads if storage is degraded
      if (
        degraded.includes("storage") &&
        c.req.method === "POST" &&
        (c.req.path.endsWith("/files") || c.req.path.endsWith("/files/"))
      ) {
        return c.json(
          { error: "QUOTA_EXCEEDED", message: "Storage quota exceeded" },
          422,
        );
      }
    }
    return null;
  } catch (err) {
    logger.warn(
      { err, tenantId },
      "billingGate: check failed unexpectedly — failing open",
    );
    return null;
  }
}

type AuthVariables = { Variables: { auth: AuthContext } };

// In-process cache for fetchUserInfo, keyed by a hash of the bearer token
// (never the raw token — mirrors introspection.ts's SHA-256 cache-key
// pattern). Without this, an identity whose JWT never carries email/name
// (e.g. an instance admin or pre-profile-scope token) triggered a fresh
// Zitadel userinfo call on every single request indefinitely. The pending
// map additionally dedups concurrent callers so a burst of requests from the
// same claims-missing identity shares one in-flight fetch instead of firing
// N of them.
const USERINFO_CACHE_TTL_MS = 60_000;
const _userInfoCache = new Map<
  string,
  { info: { name: string | null; email: string | null } | null; exp: number }
>();
const _userInfoPending = new Map<
  string,
  Promise<{ name: string | null; email: string | null } | null>
>();

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

// Calls /oidc/v1/userinfo with the user's own access token.
// Returns enriched name/email when the JWT itself is missing profile claims
// (e.g. instance admins, machine users, or tokens issued before token settings were updated).
async function fetchUserInfo(
  bearerToken: string,
): Promise<{ name: string | null; email: string | null } | null> {
  const key = hashToken(bearerToken);

  const cached = _userInfoCache.get(key);
  if (cached && Date.now() < cached.exp) return cached.info;

  const pending = _userInfoPending.get(key);
  if (pending) return pending;

  const request = (async () => {
    try {
      const url = `${env.ZITADEL_ISSUER}/oidc/v1/userinfo`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${bearerToken}` },
      });
      if (!res.ok) return null;
      const data = (await res.json()) as Record<string, unknown>;
      return {
        name: typeof data["name"] === "string" ? data["name"] : null,
        email: typeof data["email"] === "string" ? data["email"] : null,
      };
    } catch {
      return null;
    }
  })().then((info) => {
    _userInfoCache.set(key, { info, exp: Date.now() + USERINFO_CACHE_TTL_MS });
    return info;
  });

  _userInfoPending.set(key, request);
  try {
    return await request;
  } finally {
    _userInfoPending.delete(key);
  }
}

type PlatformAdminAuthVariables = {
  Variables: { platformAdmin: PlatformAdminAuthContext };
};

async function resolvePlatformAdmin(
  c: Context<PlatformAdminAuthVariables>,
): Promise<PlatformAdminAuthContext | Response> {
  const authHeader = c.req.header("Authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return c.json({ error: "UNAUTHORIZED", message: "Missing token" }, 401);
  }

  const identity = await getIdentityProvider().verify.token(
    authHeader.slice(7),
  );
  if (!identity) {
    return c.json({ error: "UNAUTHORIZED", message: "Invalid token" }, 401);
  }

  let platformAdmin = platformAdminContextFromIdentity(identity);
  // A generic 403 for a valid token without the platform_admin role (a token with no `sub` is
  // already refused above as invalid) -- this route tree never says why to the caller (security.md's 404-not-403 rule's own reasoning: don't
  // hand an attacker information about why a request failed).
  if (!platformAdmin) {
    return c.json({ error: "FORBIDDEN", message: "Not authorized" }, 403);
  }

  // Zitadel only puts profile claims (email, name) in the id_token by default, not the
  // access token this route tree verifies -- same gap requireAuth's JWT path already
  // handles below via fetchUserInfo. Needed here specifically because the MFA email
  // (platform-admin-mfa.ts's requestMfaCode) has nowhere else to get an address from; a
  // platform_admin token has no tenant_users row to fall back to the way a normal user's
  // does. The display name has the same gap: the adapter's display name falls back to the
  // raw user id when the token carries no name or email, which is what the dashboard's
  // "Signed in as" line then showed -- so fill it the way requireAuth does (name, then
  // email). fetchUserInfo is cached per token, so this is one lookup per session token.
  if (
    !platformAdmin.email ||
    platformAdmin.displayName === platformAdmin.userId
  ) {
    const info = await fetchUserInfo(authHeader.slice(7));
    if (info) {
      platformAdmin = {
        ...platformAdmin,
        email: platformAdmin.email ? platformAdmin.email : (info.email ?? ""),
        displayName:
          platformAdmin.displayName === platformAdmin.userId
            ? (info.name ?? info.email ?? platformAdmin.displayName)
            : platformAdmin.displayName,
      };
    }
  }
  return platformAdmin;
}

/**
 * requirePlatformAdminIdentity — validates Bearer JWT + platform_admin role claim ONLY, no
 * MFA check. Exists solely for the two routes that must be reachable BEFORE MFA is verified
 * (POST /platform-admin/mfa/request, POST /platform-admin/mfa/verify) -- requirePlatformAdmin
 * below would otherwise make MFA verification itself unreachable. Never mount this on any
 * other route; every other platform-admin route must use requirePlatformAdmin.
 */
export const requirePlatformAdminIdentity = (): MiddlewareHandler =>
  createMiddleware<PlatformAdminAuthVariables>(
    async (
      c: Context<PlatformAdminAuthVariables>,
      next: Next,
    ): Promise<Response | void> => {
      const result = await resolvePlatformAdmin(c);
      if (result instanceof Response) return result;
      c.set("platformAdmin", result);
      await next();
    },
  );

/**
 * requirePlatformAdmin — validates Bearer JWT (Zitadel JWKS), the platform_admin role claim,
 * and MFA. Deliberately NOT built on top of requireAuth: that function's JWT path always runs
 * tenant resolution (lookupTenantIdByOrgId in production), tenant status/IP/rate-limit/
 * billing checks, and a tenant_users upsert -- none of which apply to a cross-tenant
 * platform_admin request, and none of which this function calls. T2
 * (docs/specs/multi-org-sandbox.md) skips tenant-resolution for platform_admin by never
 * entering that code path, not by special-casing it inside the tenant-scoped one.
 *
 * MFA is an OpenWind-owned email-code step (packages/auth/src/platform-admin-mfa.ts), not a
 * check of the token's own `amr` claim -- found during implementation that no Zitadel MFA
 * method is usable on this hosted instance (no SMTP, no SMS gateway, TOTP not offered).
 * jwks.ts's hasMfaFactor/PLATFORM_ADMIN_ROLE-adjacent amr check is left in place, unused here,
 * in case a real Zitadel MFA method becomes available later and this reverts or layers on it.
 *
 * API keys are never accepted here -- platform_admin is a human-operator role (ADR-022), not
 * a machine-to-machine one, and `/platform-admin` routes have no API key surface.
 *
 * Mounted only on the dedicated `/platform-admin/*` route tree (docs/specs/
 * multi-org-sandbox.md R1) -- never on any `admin`/`agent`/`user` route.
 */
export const requirePlatformAdmin = (): MiddlewareHandler =>
  createMiddleware<PlatformAdminAuthVariables>(
    async (
      c: Context<PlatformAdminAuthVariables>,
      next: Next,
    ): Promise<Response | void> => {
      const result = await resolvePlatformAdmin(c);
      if (result instanceof Response) return result;
      const platformAdmin = result;

      // R1: MFA is required to use this role. env.PLATFORM_ADMIN_MFA_DEV_BYPASS can only be
      // true outside production (packages/config's Zod refine makes that structurally
      // impossible), so this check is unconditionally enforced wherever it actually matters.
      if (!env.PLATFORM_ADMIN_MFA_DEV_BYPASS) {
        const verified = await isMfaVerified(
          platformAdmin.userId,
          c.req.header(PLATFORM_ADMIN_MFA_SESSION_HEADER),
        );
        if (!verified) {
          logger.warn(
            { userId: platformAdmin.userId },
            "platform_admin request missing verified MFA",
          );
          return c.json(
            {
              error: "MFA_REQUIRED",
              message: "Multi-factor authentication required",
            },
            403,
          );
        }
      }

      c.set("platformAdmin", platformAdmin);
      await next();
    },
  );

/**
 * requireFreshMfa -- step-up on top of requirePlatformAdmin for the irreversible-data
 * platform_admin actions (sandbox reset and delete; ADR-022 Decision 10, #865). The sign-in's
 * verified flag unlocks read/list/create; these two also need a code verified within
 * PLATFORM_ADMIN_MFA_FRESH_WINDOW_SECONDS. Mount it AFTER requirePlatformAdmin(), which sets
 * the platformAdmin identity this reads. Fails closed: a Redis error is "not fresh".
 * Honours PLATFORM_ADMIN_MFA_DEV_BYPASS exactly as requirePlatformAdmin does (the config
 * refine makes it impossible in production).
 */
export const requireFreshMfa = (): MiddlewareHandler =>
  createMiddleware<PlatformAdminAuthVariables>(
    async (
      c: Context<PlatformAdminAuthVariables>,
      next: Next,
    ): Promise<Response | void> => {
      if (!env.PLATFORM_ADMIN_MFA_DEV_BYPASS) {
        const { userId } = c.get("platformAdmin");
        if (
          !(await isMfaFresh(
            userId,
            c.req.header(PLATFORM_ADMIN_MFA_SESSION_HEADER),
          ))
        ) {
          logger.warn(
            { userId },
            "platform_admin destructive action missing fresh MFA",
          );
          return c.json(
            {
              error: "MFA_REAUTH_REQUIRED",
              message: "Enter a new verification code to continue",
            },
            403,
          );
        }
      }
      await next();
    },
  );

/**
 * requireAuth — validates Bearer JWT (Zitadel JWKS) or API key (sk_... prefix).
 *
 * JWT path: verifies signature, extracts tenantId from org claim, roles from project claims.
 * API key path: hashes the raw key, looks up in api_keys table, loads tenant from key row.
 *
 * The `db` parameter is only needed for API key validation.  Passing `undefined`
 * (or calling `requireAuth()` with no argument) intentionally restricts the route
 * to JWT tokens only — any `sk_…` API key presented will be rejected with 401.
 * Use this on routes where API key access is explicitly not permitted.
 */
export const requireAuth = (db?: DbOrTx): MiddlewareHandler =>
  createMiddleware<AuthVariables>(
    async (c: Context<AuthVariables>, next: Next): Promise<Response | void> => {
      // Short-circuit when auth has been pre-populated (e.g. by test fixtures
      // or an upstream gateway that already verified the token).
      // Hono's Variables type marks auth as non-optional (it's always present
      // after requireAuth runs), but here we ARE the setter — at call time it
      // may genuinely be absent.  The condition is necessary at runtime even
      // though TypeScript's static view sees it as always-truthy.
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
      if (c.get("auth")) {
        await next();
        return;
      }

      const authHeader = c.req.header("Authorization");
      if (!authHeader?.startsWith("Bearer ")) {
        return c.json({ error: "UNAUTHORIZED", message: "Missing token" }, 401);
      }

      const token = authHeader.slice(7);

      // API key: sk_ prefix
      if (token.startsWith("sk_")) {
        if (!db) {
          logger.warn(
            {},
            "API key presented but no db handle provided to requireAuth",
          );
          return c.json(
            { error: "UNAUTHORIZED", message: "Invalid token" },
            401,
          );
        }
        const resolved = await resolveApiKey(db, token);
        if (!resolved) {
          return c.json(
            { error: "UNAUTHORIZED", message: "Invalid API key" },
            401,
          );
        }
        const { auth, expiresAt: keyExpiresAt } = resolved;
        const apiKeyTenant = await resolveTenantStatus(auth.tenantId, db);
        if (apiKeyTenant.status === "suspended") {
          return c.json(
            {
              error: "TENANT_SUSPENDED",
              message:
                "This account has been suspended. Please contact support.",
            },
            403,
          );
        }
        if (
          apiKeyTenant.status === "deleted" ||
          apiKeyTenant.status === "purged"
        ) {
          return c.json(
            { error: "TENANT_NOT_FOUND", message: "Not found" },
            404,
          );
        }
        if (!isTenantTrialActive(apiKeyTenant.trialEndsAt)) {
          return c.json(
            {
              error: "TENANT_TRIAL_EXPIRED",
              message:
                "This sandbox's trial has ended. Contact your OpenWind administrator.",
            },
            403,
          );
        }
        c.set("auth", auth);
        const tenantIpBlocked = await enforceTenantIpAllowlist(
          c,
          auth.tenantId,
        );
        if (tenantIpBlocked) return tenantIpBlocked;

        const tenantRateLimited = await enforceTenantRateLimit(
          c,
          auth.tenantId,
        );
        if (tenantRateLimited) return tenantRateLimited;
        const tenantBillingDegraded = await enforceTenantBillingGate(
          c,
          auth.tenantId,
        );
        if (tenantBillingDegraded) return tenantBillingDegraded;
        // auth.userId is always "apikey:<id>" on this path (set immediately
        // above by resolveApiKey) -- safe to parse without a fallback branch.
        const applicationActorId = applicationActorIdFromUserId(auth.userId);
        const apiKeyRateLimited = await enforceApiKeyRateLimit(
          c,
          applicationActorId,
        );
        if (apiKeyRateLimited) return apiKeyRateLimited;
        // Phase A spec R12: only a request that passed every check above and is about to run
        // carries the key's expiry. A refused request (unknown, revoked or expired key, suspended
        // tenant, IP block, rate limit) never does, so the header cannot be used to probe a key.
        // A key with no expiry has nothing to state.
        if (keyExpiresAt) {
          c.header(API_KEY_EXPIRES_HEADER, keyExpiresAt.toISOString());
        }
        await next();
        return;
      }

      // JWT path
      const identity = await getIdentityProvider().verify.token(token);
      if (!identity) {
        return c.json({ error: "UNAUTHORIZED", message: "Invalid token" }, 401);
      }

      // R1/R2 (docs/specs/multi-org-sandbox.md): platform_admin is a distinct operator
      // identity with no tenant. 403, not 401 -- the token is valid, so a 401 would push
      // the client into a refresh-then-logout loop instead of just refusing this route.
      if (identity.roles.includes(PLATFORM_ADMIN_ROLE)) {
        logger.warn(
          { sub: identity.subject, path: c.req.path },
          "platform_admin token rejected on a tenant route",
        );
        return c.json(
          {
            error: "PLATFORM_ADMIN_TENANT_ACCESS_DENIED",
            message: "Platform admin accounts cannot access tenant routes",
          },
          403,
        );
      }

      let auth = authContextFromIdentity(identity);
      if (!auth) {
        logger.warn(
          {
            sub: identity.subject,
            orgId: identity.organisationId ?? "(missing)",
          },
          "JWT missing required claims — urn:zitadel:iam:user:resourceowner:id not present",
        );
        return c.json(
          { error: "UNAUTHORIZED", message: "Missing required claims" },
          401,
        );
      }

      // Resolve the real tenant via the zitadel_org_id mapping (see
      // resolveTenantIdForAuth and docs/specs/tenant-org-id-mapping.md); in
      // production an unmapped org fails closed rather than let a raw org id
      // reach any tenant-scoped query.
      const resolvedTenantId = await resolveTenantIdForAuth(auth, db);
      if (!resolvedTenantId) {
        logger.warn(
          { orgId: auth.orgId ?? "(missing)" },
          "No tenant mapped to this Zitadel org — rejecting",
        );
        return c.json({ error: "TENANT_NOT_FOUND", message: "Not found" }, 404);
      }
      auth = { ...auth, tenantId: resolvedTenantId };

      // If JWT is missing email or name (e.g. instance admins, tokens issued before
      // "include profile info" was enabled), enrich from the userinfo endpoint.
      if (!auth.email || auth.displayName === auth.userId) {
        const info = await fetchUserInfo(token);
        if (info) {
          auth = {
            ...auth,
            email: info.email ?? auth.email,
            displayName: info.name ?? info.email ?? auth.displayName,
          };
        }
      }

      c.set("auth", auth);

      // Check that the tenant is active before proceeding.
      const tenantResolved = await resolveTenantStatus(auth.tenantId, db);
      if (tenantResolved.status === "suspended") {
        return c.json(
          {
            error: "TENANT_SUSPENDED",
            message: "This account has been suspended. Please contact support.",
          },
          403,
        );
      }
      if (
        tenantResolved.status === "deleted" ||
        tenantResolved.status === "purged"
      ) {
        return c.json({ error: "TENANT_NOT_FOUND", message: "Not found" }, 404);
      }
      if (!isTenantTrialActive(tenantResolved.trialEndsAt)) {
        return c.json(
          {
            error: "TENANT_TRIAL_EXPIRED",
            message:
              "This sandbox's trial has ended. Contact your OpenWind administrator.",
          },
          403,
        );
      }

      const ipBlocked = await enforceTenantIpAllowlist(c, auth.tenantId);
      if (ipBlocked) return ipBlocked;

      const rateLimited = await enforceTenantRateLimit(c, auth.tenantId);
      if (rateLimited) return rateLimited;

      const billingDegraded = await enforceTenantBillingGate(c, auth.tenantId);
      if (billingDegraded) return billingDegraded;

      // Upsert the verified user into tenant_users BEFORE calling next().
      // This must complete before the route handler runs so that
      // validateUserRefs() can find the user on their very first request
      // (fire-and-forget would race with the INSERT on a brand-new user).
      //
      // Why withTenantContext and not a plain db.insert()?
      // tenant_users has an RLS policy enforced via the `app.tenant_id` GUC
      // (see migration 0007).  Without withTenantContext setting that GUC,
      // the WITH CHECK clause evaluates to NULL and the INSERT is silently
      // rejected by Postgres RLS.
      //
      // (#124) Only insert/update when the row is missing or the profile
      // actually changed — on the steady-state request (existing user, no
      // profile change) this is a single indexed SELECT, not a write, so we
      // avoid a HOT row rewrite on every authenticated request.
      await withTenantContext(auth.tenantId, async (tx) => {
        const [existing] = await tx
          .select({
            email: tenantUsers.email,
            displayName: tenantUsers.displayName,
          })
          .from(tenantUsers)
          .where(
            and(
              eq(tenantUsers.tenantId, auth.tenantId),
              eq(tenantUsers.userId, auth.userId),
            ),
          )
          .limit(1);

        const sanitizeDisplayName = (
          name: string | null | undefined,
        ): string | null => {
          if (!name) return null;
          return name.replace(/[<>]/g, "");
        };

        // A token that carries no name leaves displayName set to the subject
        // id. That is the absence of a name, not a name — writing it would
        // overwrite whatever a better source already stored (the userinfo
        // enrichment above, or an out-of-band sync from Zitadel) with a raw
        // id, on every single request. Observed exactly that: the only two
        // users with live sessions had their real names replaced by their ids
        // while every other user kept theirs, which is why names rendered as
        // numbers wherever a person is shown.
        //
        // So a missing value never overwrites a stored one — the sync can add
        // and improve, but not erase.
        //
        // Scope: this protects a name that is already stored. On a user's
        // first-ever sign-in there is no stored row, so a token with no name
        // still writes the subject id, as before. The userinfo lookup above
        // and an out-of-band sync from Zitadel are what fill a
        // real name in later.
        const incomingName = sanitizeDisplayName(auth.displayName);
        const nextDisplayName =
          incomingName && incomingName !== auth.userId
            ? incomingName
            : (existing?.displayName ?? incomingName);
        // First non-empty value wins. An empty string from the token is as
        // meaningless as a missing one and must fall through to the stored
        // email, which a plain `??` would not do.
        const nextEmail =
          [auth.email, existing?.email].find((e) => Boolean(e)) ?? null;

        if (
          existing?.email === nextEmail &&
          existing.displayName === nextDisplayName
        ) {
          return;
        }

        await tx
          .insert(tenantUsers)
          .values({
            tenantId: auth.tenantId,
            userId: auth.userId,
            email: nextEmail,
            displayName: nextDisplayName,
          })
          .onConflictDoUpdate({
            target: [tenantUsers.tenantId, tenantUsers.userId],
            set: {
              email: nextEmail,
              displayName: nextDisplayName,
            },
          });
      }).catch((err: unknown) => {
        logger.warn(
          { err, tenantId: auth.tenantId },
          "auth: failed to sync tenant user — user_ref validation may fail on this request",
        );
      });
      await next();
      return;
    },
  );

export const requireRole = (...roles: string[]): MiddlewareHandler =>
  createMiddleware<AuthVariables>(
    async (c: Context<AuthVariables>, next: Next): Promise<Response | void> => {
      const auth = c.get("auth");
      const hasRole = roles.some((r) => auth.roles.includes(r));
      if (!hasRole) {
        return c.json(
          { error: "FORBIDDEN", message: "Insufficient permissions" },
          403,
        );
      }
      await next();
      return;
    },
  );

/**
 * requireIntrospection — use on sensitive operations (e.g. tenant deletion,
 * permission changes). Calls Zitadel's token introspection endpoint rather than
 * relying solely on JWT signature verification. Result is cached for 60s.
 *
 * Must be placed AFTER requireAuth so that c.get("auth") is already populated.
 */
export const requireIntrospection = (): MiddlewareHandler =>
  createMiddleware<AuthVariables>(
    async (c: Context<AuthVariables>, next: Next): Promise<Response | void> => {
      const authHeader = c.req.header("Authorization");
      // Should always be present after requireAuth, but be defensive
      if (!authHeader?.startsWith("Bearer ")) {
        return c.json({ error: "UNAUTHORIZED", message: "Missing token" }, 401);
      }

      const token = authHeader.slice(7);
      // API keys are not subject to introspection
      if (token.startsWith("sk_")) {
        await next();
        return;
      }

      const result = await getIdentityProvider().verify.introspect(token);
      if (!result.active) {
        return c.json(
          { error: "UNAUTHORIZED", message: "Token is not active" },
          401,
        );
      }

      await next();
      return;
    },
  );

// ── Internal helpers ──────────────────────────────────────────────────────────

/**
 * Return the tenant's current status plus its trial_ends_at, using a 30 s
 * in-process cache. The tenants table has no RLS, so we query with the plain
 * db instance. Returns status "deleted" if the tenant row does not exist.
 *
 * trialEndsAt is cached as the raw timestamp (changed only by R6a's trial route,
 * which invalidates this cache), never as a precomputed "expired" boolean -- R6
 * (docs/specs/multi-org-sandbox.md) requires the expiry comparison itself to
 * run fresh against Date.now() on every call, which isTenantTrialActive does.
 */
async function resolveTenantStatus(
  tenantId: string,
  dbHandle?: DbOrTx,
): Promise<{ status: string; trialEndsAt: number | null }> {
  const cachedStatus = getCachedTenantStatus(tenantId);
  const cachedTrialEndsAt = getCachedTenantTrialEndsAt(tenantId);
  if (cachedStatus !== undefined && cachedTrialEndsAt !== undefined) {
    return { status: cachedStatus, trialEndsAt: cachedTrialEndsAt };
  }

  const activeDb = dbHandle ?? db;
  const [row] = await activeDb
    .select({ status: tenants.status, trialEndsAt: tenants.trialEndsAt })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);

  const status = row?.status ?? "deleted";
  const trialEndsAt = row?.trialEndsAt ? row.trialEndsAt.getTime() : null;
  setCachedTenantStatus(tenantId, status, trialEndsAt);
  return { status, trialEndsAt };
}

/**
 * R6 (docs/specs/multi-org-sandbox.md): a tenant with no trial (trialEndsAt
 * null) is always active. One that has one is active until that timestamp
 * passes -- always computed fresh against Date.now(), never read from a
 * precomputed/cached boolean flag that a scheduled job would otherwise need
 * to flip.
 */
export function isTenantTrialActive(trialEndsAt: number | null): boolean {
  return trialEndsAt === null || trialEndsAt > Date.now();
}

export type TenantAccessRefusal =
  | "TENANT_SUSPENDED"
  | "TENANT_NOT_FOUND"
  | "TENANT_TRIAL_EXPIRED"
  | "IP_NOT_ALLOWED";

/**
 * The tenant gates requireAuth applies to a signed-in person (status, sandbox trial, IP allowlist),
 * for a connection that does not pass through it (#1686). Keep the two in step. Throws when a
 * check cannot be made; the caller refuses.
 */
export async function tenantAccessRefusal(
  tenantId: string,
  clientIp: string,
): Promise<TenantAccessRefusal | null> {
  const { status, trialEndsAt } = await resolveTenantStatus(tenantId);
  if (status === "suspended") return "TENANT_SUSPENDED";
  if (status === "deleted" || status === "purged") return "TENANT_NOT_FOUND";
  if (!isTenantTrialActive(trialEndsAt)) return "TENANT_TRIAL_EXPIRED";
  const allowlist = await resolveTenantIpAllowlist(tenantId);
  return checkIpInAllowlist(clientIp, allowlist) ? null : "IP_NOT_ALLOWED";
}

/**
 * Return the tenant's current plan, using a 30 s in-process cache.
 * The tenants table has no RLS, so we query with the plain db instance.
 * Returns "standard" if the tenant row does not exist.
 */
export async function resolveTenantPlan(
  tenantId: string,
  dbHandle?: DbOrTx,
): Promise<string> {
  const cached = getCachedTenantPlan(tenantId);
  if (cached !== undefined) return cached;

  const activeDb = dbHandle ?? db;
  const [row] = await activeDb
    .select({ plan: tenants.plan })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);

  const plan = row?.plan ?? "standard";
  setCachedTenantPlan(tenantId, plan);
  return plan;
}

/**
 * Return the tenant's IP allowlist configuration, using a 30s in-process cache.
 * The tenants table has no RLS, so we query with the plain db instance.
 */
export async function resolveTenantIpAllowlist(
  tenantId: string,
  dbHandle?: DbOrTx,
): Promise<string[]> {
  const cached = getCachedTenantIpAllowlist(tenantId);
  if (cached !== undefined) return cached;

  const activeDb = dbHandle ?? db;
  const [row] = await activeDb
    .select({ config: tenants.config })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);

  const config = row?.config as Record<string, unknown> | undefined;
  const ipAllowlist = (config?.ip_allowlist as string[] | undefined) ?? [];
  setCachedTenantIpAllowlist(tenantId, ipAllowlist);
  return ipAllowlist;
}

// Org -> tenant mappings are effectively immutable once set (a tenant is
// mapped to a Zitadel org once, at onboarding) — a short in-process TTL cache
// avoids a DB round-trip on every JWT-authenticated request in production,
// mirroring the pattern in tenant-status-cache.ts but without cross-instance
// invalidation (no admin flow ever changes zitadel_org_id, so a replica
// serving a stale entry for up to the TTL is harmless; a genuine remap can
// wait out the TTL like any other cache).
const ORG_TENANT_CACHE_TTL_MS = 5 * 60_000;
const _orgTenantCache = new Map<
  string,
  { tenantId: string | null; exp: number }
>();

function getCachedOrgTenantId(orgId: string): string | null | undefined {
  const entry = _orgTenantCache.get(orgId);
  if (!entry) return undefined;
  if (Date.now() > entry.exp) {
    _orgTenantCache.delete(orgId);
    return undefined;
  }
  return entry.tenantId;
}

function setCachedOrgTenantId(orgId: string, tenantId: string | null): void {
  _orgTenantCache.set(orgId, {
    tenantId,
    exp: Date.now() + ORG_TENANT_CACHE_TTL_MS,
  });
}

/**
 * Resolve a tenant's internal UUID from its mapped Zitadel org id. Returns
 * null if no tenant is mapped to this org — callers must fail closed, never
 * fall back to another tenant. See docs/specs/tenant-org-id-mapping.md.
 */
/**
 * The tenant a Zitadel-authenticated request belongs to. The org the token's user lives in is
 * mapped to its tenant via tenants.zitadel_org_id, in every environment. Outside production an
 * unmapped org falls back to the context's tenantId (DEV_TENANT_ID when set); in
 * production an unmapped org resolves to null and callers fail closed.
 *
 * The mapping must win even in development: a sandbox org is mapped to its own tenant, and
 * with only the DEV_TENANT_ID fallback a sandbox admin's token would land in the dev tenant
 * with admin rights (security review of the sandbox sign-in change). Orgs that are already
 * mapped to the dev tenant resolve exactly as before.
 */
export async function resolveTenantIdForAuth(
  auth: Pick<AuthContext, "tenantId" | "orgId">,
  dbHandle?: DbOrTx,
): Promise<string | null> {
  const mapped = auth.orgId
    ? await lookupTenantIdByOrgId(auth.orgId, dbHandle)
    : null;
  if (mapped) return mapped;
  if (env.NODE_ENV === "production") return null;
  // Only a real tenant id (DEV_TENANT_ID) may stand in for the mapping. Without it the token's
  // tenantId is the raw Zitadel org id, which would reach tenant queries and fail with a 500
  // (docs/specs/tenant-access-gate.md R1).
  return TENANT_ID_RE.test(auth.tenantId) ? auth.tenantId : null;
}

const TENANT_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function lookupTenantIdByOrgId(
  orgId: string,
  dbHandle?: DbOrTx,
): Promise<string | null> {
  const cached = getCachedOrgTenantId(orgId);
  if (cached !== undefined) return cached;

  const activeDb = dbHandle ?? db;
  const [row] = await activeDb
    .select({ id: tenants.id })
    .from(tenants)
    .where(eq(tenants.zitadelOrgId, orgId))
    .limit(1);

  const tenantId = row?.id ?? null;
  setCachedOrgTenantId(orgId, tenantId);
  return tenantId;
}

const TENANT_ORG_CACHE_TTL_MS = 5 * 60_000;
const _tenantOrgCache = new Map<
  string,
  { orgId: string | null; exp: number }
>();

function getCachedTenantOrgId(tenantId: string): string | null | undefined {
  const entry = _tenantOrgCache.get(tenantId);
  if (!entry) return undefined;
  if (Date.now() > entry.exp) {
    _tenantOrgCache.delete(tenantId);
    return undefined;
  }
  return entry.orgId;
}

function setCachedTenantOrgId(tenantId: string, orgId: string | null): void {
  _tenantOrgCache.set(tenantId, {
    orgId,
    exp: Date.now() + TENANT_ORG_CACHE_TTL_MS,
  });
}

/**
 * Resolve a Zitadel org id from the tenant's internal UUID. Returns
 * null if no org is mapped to this tenant.
 */
export async function lookupOrgIdByTenantId(
  tenantId: string,
  dbHandle?: DbOrTx,
): Promise<string | null> {
  const cached = getCachedTenantOrgId(tenantId);
  if (cached !== undefined) return cached;

  const activeDb = dbHandle ?? db;
  const [row] = await activeDb
    .select({ zitadelOrgId: tenants.zitadelOrgId })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);

  const orgId = row?.zitadelOrgId ?? null;
  setCachedTenantOrgId(tenantId, orgId);
  return orgId;
}

// Argon2id verification is intentionally slow (~50–100 ms). Cache the result
// keyed by SHA-256(rawKey) so repeated requests with the same key only pay
// that cost once per TTL window.
const ARGON2_VERIFY_CACHE_TTL_MS = 60_000;
// Sweep expired entries when the map reaches this size to prevent unbounded
// growth under adversarial load (many unique invalid keys, each one entry).
const ARGON2_VERIFY_CACHE_MAX_ENTRIES = 10_000;
const _argon2VerifyCache = new Map<string, { valid: boolean; exp: number }>();

async function verifyArgon2(
  rawKey: string,
  storedHash: string,
): Promise<boolean> {
  const cacheKey = hashApiKey(rawKey); // SHA-256 — never the raw key
  const cached = _argon2VerifyCache.get(cacheKey);
  if (cached && Date.now() < cached.exp) return cached.valid;

  const valid = await argon2Verify(storedHash, rawKey);
  if (_argon2VerifyCache.size >= ARGON2_VERIFY_CACHE_MAX_ENTRIES) {
    const now = Date.now();
    for (const [k, v] of _argon2VerifyCache) {
      if (now >= v.exp) _argon2VerifyCache.delete(k);
    }
  }
  _argon2VerifyCache.set(cacheKey, {
    valid,
    exp: Date.now() + ARGON2_VERIFY_CACHE_TTL_MS,
  });
  return valid;
}

/** The response header that tells a partner when its API key stops working (spec R12). */
export const API_KEY_EXPIRES_HEADER = "X-API-Key-Expires-At";

function toDate(value: unknown): Date | null {
  const d =
    value instanceof Date
      ? value
      : typeof value === "string"
        ? new Date(value)
        : null;
  return d !== null && !Number.isNaN(d.getTime()) ? d : null;
}

async function resolveApiKey(
  db: DbOrTx,
  rawKey: string,
): Promise<{ auth: AuthContext; expiresAt: Date | null } | null> {
  const keyHash = hashApiKey(rawKey);

  // (#124-adjacent bug) api_keys has an RLS policy requiring app.tenant_id,
  // but we don't know the tenant until AFTER this lookup succeeds — so it
  // can't go through withTenantContext like every other tenant-scoped query.
  // resolve_api_key_by_hash (migration 0031/0047) is a narrowly-scoped
  // SECURITY DEFINER function that bypasses RLS for this one lookup-by-secret
  // and returns only id/tenant_id/scopes/key_hash_argon2/expires_at (expires_at since
  // migration 0176, for X-API-Key-Expires-At), never key_hash itself.
  //
  // TODO(ADR-008 Decision #6 ceiling-reopen): this function's RETURNS TABLE
  // does not include scopes_format, and AuthContext has no format field —
  // when the scope-ceiling is reopened and action-format keys can actually
  // authenticate, a Stage 3 requireScope() would have to re-derive the
  // format from the string shape, defeating the point of the explicit
  // discriminator over a colon heuristic. PostgreSQL can't CREATE OR REPLACE
  // a changed return type, so this needs a DROP FUNCTION + recreate in the
  // ceiling-reopen PR, not a later follow-up (review finding M1, PR #373).
  const result = await db.execute<{
    id: string;
    tenant_id: string;
    scopes: string[];
    key_hash_argon2: string | null;
    /** Present only once migration 0176 has run. */
    expires_at?: Date | string | null;
  }>(
    // `select *`, not a column list: before migration 0176 the function has no expires_at, and naming
    // a column it lacks would fail every API-key request until the migration ran. The header is read
    // from the row when the column is there and simply absent when it is not.
    sql`select * from resolve_api_key_by_hash(${keyHash}::text)`,
  );
  const row = result[0];

  if (!row) return null;

  // Argon2id verification for keys created after migration 0047. Legacy keys
  // (key_hash_argon2 IS NULL) pass on SHA-256 match alone and should be
  // rotated to gain the stronger hash. (#237)
  if (row.key_hash_argon2) {
    const valid = await verifyArgon2(rawKey, row.key_hash_argon2);
    if (!valid) return null;
  }

  // Now that the tenant is known, this write goes through the normal
  // RLS-compliant path. Best-effort: don't block the request on it.
  void withTenantContext(row.tenant_id, (tx) =>
    tx
      .update(apiKeys)
      .set({ lastUsedAt: new Date() })
      .where(eq(apiKeys.id, row.id)),
  ).catch((err: unknown) => {
    logger.warn(
      { error: String(err), keyId: row.id },
      "Failed to update api_key last_used_at",
    );
  });

  const orgId = await lookupOrgIdByTenantId(row.tenant_id, db);

  return {
    auth: {
      userId: `apikey:${row.id}`,
      tenantId: row.tenant_id,
      roles: row.scopes,
      email: "",
      displayName: `API Key ${row.id.slice(0, 8)}`,
      orgId: orgId ?? undefined,
      authMethod: "api_key",
    },
    expiresAt: toDate(row.expires_at),
  };
}

// SHA-256 here is a fast lookup/cache-key hash (indexed exact-match DB lookup
// in resolve_api_key_by_hash; cache key in verifyArgon2), not the security
// verification boundary — that's argon2id (hashApiKeyArgon2/verifyArgon2,
// #237/PR #281) for keys created after migration 0047. Legacy (pre-0047) keys
// still authenticate on SHA-256 match alone until rotated — a documented,
// accepted interim state (see #291), not a missed control.
export function hashApiKey(rawKey: string): string {
  return createHash("sha256").update(rawKey).digest("hex"); // lgtm[js/insufficient-password-hash] -- lookup/cache-key hash only, see #291
}

export function hashApiKeyArgon2(rawKey: string): Promise<string> {
  return argon2Hash(rawKey);
}

// ADR-008 Decision #3: platform-configured maximum lifetime for newly-minted
// keys. This is a mechanism default, not yet confirmed by a human owner —
// unlike OQ-2/OQ-3 (which govern forcing *existing* keys onto a new lifetime,
// deliberately not implemented yet), this only affects keys created from now
// on, so it carries none of that migration risk.
export const API_KEY_DEFAULT_TTL_DAYS = 365;

// #1473 / ADR-012 Amendment 1: single source of truth for service (365-day
// year) and partner (90-day) API key lifetimes, reused across create, rotate,
// and emergency-rotate.
export const API_KEY_SERVICE_TTL_DAYS = 365;
export const API_KEY_PARTNER_TTL_DAYS = 90;

// ADR-008 Decision #3's rotation flow: after minting a replacement, the
// original key's expiresAt is pulled forward to this overlap window instead
// of being revoked immediately, so in-flight callers using the original key
// don't break the instant rotation happens. No new scheduler is needed — the
// original simply stops resolving once expiresAt passes, via the same check
// resolve_api_key_by_hash (migration 0053) already applies to every key.
export const API_KEY_ROTATION_OVERLAP_HOURS = 24;

/**
 * Billing and plan enforcement gate middleware.
 * Peer to enforceTenantRateLimit, increments Redis usage counters and enforces
 * degradation constraints (blocks uploads if storage is degraded).
 */
export function billingGate(): MiddlewareHandler<AuthVariables> {
  return async (c: Context<AuthVariables>, next: Next) => {
    const auth = c.get("auth");
    if (!auth.tenantId) {
      return await next();
    }

    const tenantId = auth.tenantId;

    try {
      const redis = getRedis();

      // 1. Increment daily API calls counter (expire in 48h to prevent leak)
      const todayStr = new Date().toISOString().split("T")[0];
      const apiCallsKey = `usage:${tenantId}:${todayStr}:api_calls`;
      await redis
        .multi()
        .incr(apiCallsKey)
        .expire(apiCallsKey, 172800)
        .exec()
        .catch((err: unknown) => {
          logger.warn(
            { err, tenantId },
            "billingGate: failed to increment Redis API calls counter with expiry",
          );
        });

      // 2. Check current degraded state in Redis
      const degradedKey = `degraded:${tenantId}`;
      const degraded = await redis.smembers(degradedKey);

      if (degraded.length > 0) {
        c.header("X-Tenant-Degraded", degraded.join(","));

        // Block request if API calls are degraded
        if (degraded.includes("api_calls")) {
          return c.json(
            { error: "QUOTA_EXCEEDED", message: "API calls quota exceeded" },
            422,
          );
        }

        // Block AI features if AI tokens are degraded
        if (
          degraded.includes("ai_tokens") &&
          (c.req.path.includes("/ai") || c.req.path.includes("/copilot"))
        ) {
          return c.json(
            { error: "QUOTA_EXCEEDED", message: "AI tokens quota exceeded" },
            422,
          );
        }

        // Block new uploads if storage is degraded
        if (
          degraded.includes("storage") &&
          c.req.method === "POST" &&
          (c.req.path.endsWith("/files") || c.req.path.endsWith("/files/"))
        ) {
          return c.json(
            { error: "QUOTA_EXCEEDED", message: "Storage quota exceeded" },
            422,
          );
        }
      }
    } catch (err) {
      logger.warn(
        { err, tenantId },
        "billingGate: check failed unexpectedly — failing open",
      );
    }

    return await next();
  };
}
