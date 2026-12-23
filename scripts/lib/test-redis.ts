/**
 * The Redis the apps/api and apps/worker test suites may use (#1466).
 *
 * A REDIS_URL already set in the shell wins (#1426), and some isolation tests run FLUSHDB on it
 * (apps/worker/tests/isolation/superset-cache-flush.isolation.test.ts empties DBs 13 and 14). So a
 * Redis on another machine is refused unless ALLOW_REMOTE_TEST_REDIS=1 says it is disposable. A
 * shell left pointing at a shared or staging Redis then stops the run instead of emptying it.
 */
import { connect } from "node:net";
import { relative } from "node:path";

export const DEFAULT_TEST_REDIS_URL = "redis://localhost:6379";

/** Compared lower-cased: URL does not lower-case the host of a redis:// URL. IPv6 keeps its brackets. */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const CONNECT_TIMEOUT_MS = 2000;

/**
 * The URL for messages: scheme, host, port and db only. The user name and password are dropped (a
 * password can sit in either place), and so is the query, where ioredis also reads ?password=.
 */
export function redactRedisUrl(url: string): string {
  try {
    const { protocol, host, pathname } = new URL(url);
    return `${protocol}//${host}${pathname}`;
  } catch {
    return "(not a URL)";
  }
}

function parseRedisUrl(url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    parsed = new URL("invalid:");
  }
  if (parsed.protocol !== "redis:" && parsed.protocol !== "rediss:") {
    throw new Error(
      `REDIS_URL ${redactRedisUrl(url)} is not a redis:// or rediss:// URL.`,
    );
  }
  // URL and ioredis's url.parse read a backslash differently: redis://other\@localhost is localhost
  // here but "other" to ioredis.
  if (url.includes("\\")) {
    throw new Error("REDIS_URL must not contain a backslash.");
  }
  return parsed;
}

/** The REDIS_URL the test suites use, or an error if it points at another machine without the opt-in. */
export function testRedisUrl(
  env: Record<string, string | undefined> = process.env,
): string {
  const url = env["REDIS_URL"] || DEFAULT_TEST_REDIS_URL;
  const { hostname } = parseRedisUrl(url);
  if (
    LOCAL_HOSTS.has(hostname.toLowerCase()) ||
    env["ALLOW_REMOTE_TEST_REDIS"] === "1"
  ) {
    return url;
  }
  throw new Error(
    `REDIS_URL is ${redactRedisUrl(url)}, which is not on this machine. Some isolation tests run ` +
      `FLUSHDB on it. Point REDIS_URL at a local Redis or unset it, or set ` +
      `ALLOW_REMOTE_TEST_REDIS=1 if that Redis is disposable.`,
  );
}

/** Vitest's file filters as it matches them: a trailing :line (file.test.ts:10) is not part of the path. */
export function fileFilters(filters: string[] | undefined): string[] {
  return (filters ?? []).map((filter) => filter.replace(/:\d+$/, ""));
}

/**
 * Whether a run of these test files needs Redis: only files under the app's tests/ folder do
 * (isolation, integration, e2e). The unit tests under src/ run without one, so a run of only those,
 * such as CI's architecture guards, skips the check.
 */
export function needsTestRedis(root: string, files: string[]): boolean {
  return files.some((file) =>
    /^tests[\\/]/.test(relative(root, file).replace(/^\.[\\/]/, "")),
  );
}

/** Resolves if something accepts a connection at the Redis host and port, else one clear error. */
export function checkTestRedisReachable(url: string): Promise<void> {
  const { hostname, port } = parseRedisUrl(url);
  const host = hostname.replace(/^\[(.*)\]$/, "$1");
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port: Number(port || 6379) });
    const fail = (reason: string): void => {
      socket.destroy();
      reject(
        new Error(
          `no Redis at ${redactRedisUrl(url)}; start one or unset REDIS_URL (${reason})`,
        ),
      );
    };
    socket.setTimeout(CONNECT_TIMEOUT_MS, () =>
      fail(`no answer in ${CONNECT_TIMEOUT_MS} ms`),
    );
    // With localhost on both IPv4 and IPv6, Node reports an AggregateError with an empty message.
    socket.once("error", (err: NodeJS.ErrnoException) =>
      fail(err.message || err.code || "connection failed"),
    );
    socket.once("connect", () => {
      socket.end();
      resolve();
    });
  });
}
