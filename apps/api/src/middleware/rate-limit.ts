import { createMiddleware } from "hono/factory";
import type { MiddlewareHandler } from "hono";
import { getConnInfo } from "@hono/node-server/conninfo";
import { getRedis, checkRateLimit } from "@platform/redis";
import { logger } from "@platform/logger";
import { env } from "@platform/config";
import { checkIpInAllowlist } from "@platform/auth";

export interface RateLimitOptions {
  limit?: number;
  windowSeconds?: number;
  // Override limit for paths starting with these prefixes
  authLimit?: number;
}

// GET /auth/access runs on every full page load, for everyone behind one address, so it gets the
// general 500/min IP limit instead of the 10/min auth-route one (.claude/rules/security.md #6).
// It takes no credential beyond the bearer token every other route takes (API keys are rejected
// before hashing, JWKS is cached), and requireAuth() still applies the tenant limit after it.
const ACCESS_CHECK_PATH = "/auth/access";

// X-Forwarded-For is a comma-separated hop chain (client, proxy1, proxy2...)
// — using the raw header verbatim as a Redis key let a single misbehaving
// hop (or a client-supplied prefix a proxy appends to rather than
// overwrites) produce a different key per request and dodge its bucket, or
// merge unrelated requests into one key if the chain length varies. Take
// only the first hop (the original client, by convention) and trim it.
function firstForwardedIp(header: string): string | null {
  const first = header.split(",")[0]?.trim();
  return first && first.length > 0 ? first : null;
}

/**
 * Pre-auth flood guard — runs before requireAuth() has verified anything, so
 * the ONLY safe identity to key on is the transport-level client IP. This
 * used to also try decoding (not verifying) a bearer token's claims, which
 * let a client evade its bucket entirely by varying an unverified claim per
 * request (#195) — requireAuth() (@platform/auth) now runs a second,
 * tenant-scoped check on the *verified* auth.tenantId after authentication,
 * which is the layer that actually needs to be unforgeable.
 *
 * Neither x-forwarded-for nor x-real-ip is set by anything in local dev (no
 * reverse proxy in front of the API there — see docs/local-setup.md), and a
 * misconfigured prod proxy that drops or overwrites these headers hits the
 * same gap. Previously that fell back to the literal string "unknown" for
 * every request with neither header — a single shared bucket across every
 * client, in every environment, which is the actual cause of "random" 429s
 * reported even with a single developer/browser in local dev (a handful of
 * concurrent requests on one page load can exhaust the 10/min auth-route
 * budget by itself). Falling back to the raw TCP peer address instead scopes
 * that failure mode to "one bucket per direct connection" rather than "one
 * bucket, period" — still collapsed if a reverse proxy multiplexes many
 * real clients over one connection to us without setting either header, but
 * that misconfiguration should be fixed at the proxy, not papered over here.
 */
export function rateLimitKey(c: Parameters<MiddlewareHandler>[0]): string {
  let peerIp = "unknown";
  try {
    const info = getConnInfo(c);
    if (info.remote.address) {
      peerIp = info.remote.address;
    }
  } catch {
    // getConnInfo needs the underlying Node socket (c.env.incoming) —
    // unavailable under Hono's app.request() test harness and on non-node
    // runtimes. Falls through to headers/fallback below.
  }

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
    // Issue #540: Prefer X-Real-IP over X-Forwarded-For when proxy is trusted.
    // If a reverse proxy is configured to append rather than overwrite X-Forwarded-For
    // (the common nginx $proxy_add_x_forwarded_for idiom), a client can inject arbitrary
    // prefixes into X-Forwarded-For and spoof its rate-limit identity if we trust the first hop.
    // X-Real-IP is single-valued and set directly to $remote_addr by the proxy,
    // making it unforgeable against header-appending attacks.
    const realIp = c.req.header("x-real-ip")?.trim();
    if (realIp && realIp.length > 0) return realIp;

    const forwardedFor = c.req.header("x-forwarded-for");
    const fromForwardedFor = forwardedFor
      ? firstForwardedIp(forwardedFor)
      : null;
    if (fromForwardedFor) return fromForwardedFor;
  }

  if (peerIp !== "unknown") {
    return peerIp;
  }

  logger.warn(
    {},
    "rate-limit: no x-real-ip/x-forwarded-for header and no connection info available — using shared fallback bucket",
  );
  return "unknown";
}

export const rateLimit = (options: RateLimitOptions = {}): MiddlewareHandler =>
  createMiddleware(async (c, next) => {
    const isAccessCheck =
      c.req.method === "GET" && c.req.path === ACCESS_CHECK_PATH;
    const isAuthRoute =
      !isAccessCheck &&
      (c.req.path.startsWith("/auth") || c.req.path.startsWith("/api-keys"));
    const limit = isAuthRoute
      ? (options.authLimit ?? 10)
      : (options.limit ?? 500);
    const windowSeconds = options.windowSeconds ?? 60;

    const clientIp = rateLimitKey(c);
    const routeClass = isAuthRoute ? "auth" : "api";
    const key = `rl:ip:${clientIp}:${routeClass}`;

    const { allowed, remaining, resetAt } = await checkRateLimit(
      getRedis(),
      key,
      limit,
      windowSeconds,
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

    await next();
    return;
  });
