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

/** Shown in place of a URL that cannot be cut down safely. */
const URL_NOT_SHOWN = "(URL not shown)";

/**
 * Whether an @ comes after the host. A /, ? or # in a password that is not encoded ends the host part
 * early, so what URL calls the host and port is then the start of the user name or password.
 */
function hasLateAt({ pathname, search, hash }: URL): boolean {
  return `${pathname}${search}${hash}`.includes("@");
}

/**
 * The URL for messages: scheme, host, port and db only. The user name and password are dropped (a
 * password can sit in either place), and so is the query, where ioredis also reads ?password=.
 * Nothing is shown without a host (redis:pw@host has no //, so URL reads it all as the path) or with
 * an @ after it. A path other than a db number is left out.
 */
export function redactRedisUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return URL_NOT_SHOWN;
  }
  const { protocol, host, pathname } = parsed;
  if (!host || hasLateAt(parsed)) return URL_NOT_SHOWN;
  return `${protocol}//${host}${/^\/\d*$/.test(pathname) ? pathname : ""}`;
}

/** The first line of a reply, for a message: printable ASCII only, at most 60 characters. */
function replyLine(reply: string): string {
  const line = (reply.split("\r\n")[0] ?? "").replace(/[^\x20-\x7e]/g, "?");
  return line.length > 60 ? `${line.slice(0, 60)}...` : line;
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
  if (hasLateAt(parsed)) {
    throw new Error(
      "REDIS_URL has an @ after the host. Write /, ? and # in a password as %2F, %3F and %23, and @ as %40.",
    );
  }
  if (!parsed.hostname) {
    throw new Error(
      "REDIS_URL has no host. Write it as redis://host:port (with the //).",
    );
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

/**
 * Resolves if Redis answers at the URL's host and port, else one clear error. It sends PING and
 * accepts +PONG, or -NOAUTH (Redis that wants the password first, which the tests then send). Over
 * rediss:// it only connects: PING would need a TLS handshake first. Any other reply is quoted in
 * the error (a Redis in protected mode answers -DENIED).
 */
export function checkTestRedisReachable(
  url: string,
  timeoutMs = CONNECT_TIMEOUT_MS,
): Promise<void> {
  const { hostname, port, protocol } = parseRedisUrl(url);
  const host = hostname.replace(/^\[(.*)\]$/, "$1");
  const tls = protocol === "rediss:";
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port: Number(port || 6379) });
    let settled = false;
    const done = (reason?: string): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (reason === undefined) resolve();
      else
        reject(
          new Error(
            `no Redis at ${redactRedisUrl(url)}; start one or unset REDIS_URL (${reason})`,
          ),
        );
    };
    socket.setTimeout(timeoutMs, () => done(`no answer in ${timeoutMs} ms`));
    // With localhost on both IPv4 and IPv6, Node reports an AggregateError with an empty message.
    socket.once("error", (err: NodeJS.ErrnoException) =>
      done(err.message || err.code || "connection failed"),
    );
    socket.once("connect", () => {
      if (tls) done();
      else socket.write("PING\r\n");
    });
    let reply = "";
    socket.on("data", (chunk: Buffer) => {
      reply += chunk.toString("latin1");
      if (!reply.includes("\r\n")) return;
      done(
        /^(\+PONG|-NOAUTH)\b/.test(reply)
          ? undefined
          : `it answered PING with "${replyLine(reply)}"`,
      );
    });
    socket.once("close", () => done("something else answers on that port"));
  });
}
