import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer, type Server } from "node:net";
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import {
  checkTestRedisReachable,
  fileFilters,
  needsTestRedis,
  redactRedisUrl,
  testRedisUrl,
} from "./test-redis.js";

/** A port nothing listens on: bind one, then close it (another process could take it meanwhile). */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  await new Promise<void>((done) => server.close(() => done()));
  return port;
}

describe("testRedisUrl (#1466)", () => {
  it("falls back to localhost:6379", () => {
    assert.equal(testRedisUrl({}), "redis://localhost:6379");
  });

  it("treats an empty REDIS_URL as unset", () => {
    assert.equal(testRedisUrl({ REDIS_URL: "" }), "redis://localhost:6379");
  });

  for (const url of [
    "redis://localhost:6399",
    "redis://127.0.0.1:6399/1",
    "redis://[::1]:6399",
    "rediss://LOCALHOST:6380",
  ]) {
    it(`allows the local ${url}`, () => {
      assert.equal(testRedisUrl({ REDIS_URL: url }), url);
    });
  }

  for (const url of [
    "redis://redis:6379",
    "redis://staging.example.com:6379",
    "redis://10.0.0.5:6379",
    "redis://127.0.0.1.example.com:6379",
    "redis://localhost@staging.example.com:6379",
  ]) {
    it(`refuses the remote ${url}`, () => {
      assert.throws(
        () => testRedisUrl({ REDIS_URL: url }),
        /not on this machine.*ALLOW_REMOTE_TEST_REDIS=1/s,
      );
    });
  }

  it("refuses a backslash, which ioredis reads as a different host", () => {
    assert.throws(
      () =>
        testRedisUrl({ REDIS_URL: "redis://other.example\\@localhost:6379" }),
      /backslash/,
    );
  });

  it("allows a remote Redis with ALLOW_REMOTE_TEST_REDIS=1", () => {
    const url = "redis://staging.example.com:6379";
    assert.equal(
      testRedisUrl({ REDIS_URL: url, ALLOW_REMOTE_TEST_REDIS: "1" }),
      url,
    );
  });

  it("does not take another value as the opt-in", () => {
    assert.throws(() =>
      testRedisUrl({
        REDIS_URL: "redis://redis:6379",
        ALLOW_REMOTE_TEST_REDIS: "true",
      }),
    );
  });

  for (const url of [
    "redis://:hunter2-pw@redis.example:6379",
    "redis://redis.example:6379/0?password=hunter2-pw",
  ]) {
    it(`hides the password of ${url.replace("hunter2-pw", "…")} in the error`, () => {
      assert.throws(
        () => testRedisUrl({ REDIS_URL: url }),
        (err: Error) =>
          !err.message.includes("hunter2-pw") &&
          err.message.includes("redis.example:6379"),
      );
    });
  }

  // Without the //, URL reads everything after the scheme as the path, password included.
  for (const url of [
    "redis:hunter2-pw@redis.example:6379",
    "default:hunter2-pw@redis.example:6379",
    "hunter2-pw@redis.example:6379",
    "redis:///hunter2-pw",
    // A /, ? or # that is not encoded ends the host early, so the password's start reads as the host.
    "redis://hunter2-pw#x@redis.example:6379",
    "redis://hunter2-pw/x@redis.example:6379",
    "redis://hunter2-pw?x@redis.example:6379",
  ]) {
    for (const optIn of [undefined, "1"]) {
      it(`refuses ${url.replace("hunter2-pw", "…")} without showing it (opt-in ${optIn ?? "unset"})`, () => {
        assert.throws(
          () =>
            testRedisUrl({ REDIS_URL: url, ALLOW_REMOTE_TEST_REDIS: optIn }),
          (err: Error) => !err.message.includes("hunter2-pw"),
        );
      });
    }
  }

  it("does not show a password that reads as the port", () => {
    assert.throws(
      () => testRedisUrl({ REDIS_URL: "redis://user:12345/x@redis.example" }),
      (err: Error) =>
        !err.message.includes("12345") && /%2F, %3F and %23/.test(err.message),
    );
  });

  it("allows a local URL whose password has those characters encoded", () => {
    const url = "redis://:a%2Fb%3Fc%23d%40e@localhost:6379/2";
    assert.equal(testRedisUrl({ REDIS_URL: url }), url);
    assert.equal(redactRedisUrl(url), "redis://localhost:6379/2");
  });

  it("says how to write a URL that has no host", () => {
    assert.throws(
      () => testRedisUrl({ REDIS_URL: "redis:localhost:6379" }),
      /has no host\. Write it as redis:\/\/host:port/,
    );
  });

  for (const url of ["not a url", "http://localhost:6379"]) {
    it(`refuses ${JSON.stringify(url)}, which is not a redis URL`, () => {
      assert.throws(
        () => testRedisUrl({ REDIS_URL: url }),
        /not a redis:\/\/ or rediss:\/\/ URL/,
      );
    });
  }
});

describe("redactRedisUrl", () => {
  it("drops the user name and password", () => {
    assert.equal(
      redactRedisUrl("redis://user:pw@localhost:6379/2"),
      "redis://localhost:6379/2",
    );
  });

  it("drops a password written where the user name goes", () => {
    assert.equal(
      redactRedisUrl("redis://secret-pw@localhost:6379"),
      "redis://localhost:6379",
    );
  });

  it("drops the query, where ioredis also reads a password", () => {
    assert.equal(
      redactRedisUrl("redis://localhost:6379/2?password=pw&db=3"),
      "redis://localhost:6379/2",
    );
  });

  it("shows nothing of a URL without a host", () => {
    assert.equal(redactRedisUrl("redis:pw@localhost:6379"), "(URL not shown)");
    assert.equal(redactRedisUrl("not a url"), "(URL not shown)");
    assert.equal(redactRedisUrl("redis://pw#x@localhost"), "(URL not shown)");
  });

  it("drops a path that is not a db number", () => {
    assert.equal(
      redactRedisUrl("redis://localhost:6379/secret-pw"),
      "redis://localhost:6379",
    );
  });

  it("leaves a URL with no password alone", () => {
    assert.equal(
      redactRedisUrl("redis://localhost:6379"),
      "redis://localhost:6379",
    );
  });
});

describe("fileFilters", () => {
  it("drops a :line suffix, as vitest does", () => {
    assert.deepEqual(
      fileFilters(["tests/isolation/x.isolation.test.ts:10", "src/a"]),
      ["tests/isolation/x.isolation.test.ts", "src/a"],
    );
  });

  it("is empty when vitest has no filters", () => {
    assert.deepEqual(fileFilters(undefined), []);
  });
});

describe("needsTestRedis", () => {
  const root = resolve("/repo/apps/api");

  it("is true when a file under tests/ is selected", () => {
    assert.equal(
      needsTestRedis(root, [
        join(root, "src/lib/a.test.ts"),
        join(root, "tests/isolation/b.isolation.test.ts"),
      ]),
      true,
    );
  });

  it("is false when only files under src/ are selected", () => {
    assert.equal(
      needsTestRedis(root, [
        join(root, "src/lib/a.architecture.test.ts"),
        join(root, "src/routes/tests/b.test.ts"),
      ]),
      false,
    );
  });

  it("is false when nothing is selected", () => {
    assert.equal(needsTestRedis(root, []), false);
  });
});

describe("checkTestRedisReachable", () => {
  const servers: Server[] = [];

  /** Answers the first bytes it gets with `reply`; closes when it is null, stays silent when "". */
  async function fakeServer(reply: string | null): Promise<number> {
    const server = createServer((socket) => {
      socket.once("data", () => {
        if (reply === null) socket.destroy();
        else if (reply !== "") socket.end(reply);
      });
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return (server.address() as { port: number }).port;
  }

  after(() =>
    Promise.all(
      servers.map(
        (server) => new Promise<void>((done) => server.close(() => done())),
      ),
    ),
  );

  it("resolves when Redis answers PING", async () => {
    const port = await fakeServer("+PONG\r\n");
    await checkTestRedisReachable(`redis://127.0.0.1:${port}`);
  });

  it("resolves when Redis wants a password first", async () => {
    const port = await fakeServer("-NOAUTH Authentication required.\r\n");
    await checkTestRedisReachable(`redis://127.0.0.1:${port}`);
  });

  it("only connects over rediss://", async () => {
    const port = await fakeServer(null);
    await checkTestRedisReachable(`rediss://127.0.0.1:${port}`);
  });

  it("quotes the reply of a Redis that refuses PING", async () => {
    const port = await fakeServer("-DENIED Redis is in protected mode\r\n");
    await assert.rejects(
      checkTestRedisReachable(`redis://127.0.0.1:${port}`),
      /\(it answered PING with "-DENIED Redis is in protected mode"\)$/,
    );
  });

  it("cuts a long reply and drops control characters", async () => {
    const port = await fakeServer(`\x1b[31m${"x".repeat(200)}\r\n`);
    await assert.rejects(
      checkTestRedisReachable(`redis://127.0.0.1:${port}`),
      /with "\?\[31mx{55}\.\.\."\)$/,
    );
  });

  it("fails when the server never answers", async () => {
    const port = await fakeServer("");
    await assert.rejects(
      checkTestRedisReachable(`redis://127.0.0.1:${port}`, 100),
      /\(no answer in 100 ms\)$/,
    );
  });

  it("fails when another kind of server answers", async () => {
    const port = await fakeServer("HTTP/1.1 400 Bad Request\r\n\r\n");
    await assert.rejects(
      checkTestRedisReachable(`redis://127.0.0.1:${port}`),
      /^Error: no Redis at redis:\/\/127\.0\.0\.1:\d+; .*\(it answered PING with "HTTP\/1\.1 400 Bad Request"\)$/,
    );
  });

  it("fails when the server closes without answering", async () => {
    const port = await fakeServer(null);
    await assert.rejects(
      checkTestRedisReachable(`redis://127.0.0.1:${port}`),
      /no Redis at .*\(something else answers on that port\)$/,
    );
  });

  it("names the reason when localhost has nothing listening", async () => {
    const free = await closedPort();
    await assert.rejects(
      checkTestRedisReachable(`redis://localhost:${free}`),
      /; start one or unset REDIS_URL \(.*ECONNREFUSED.*\)$/,
    );
  });

  it("fails with one clear message when nothing listens", async () => {
    const free = await closedPort();
    await assert.rejects(
      checkTestRedisReachable(`redis://:secret-pw@127.0.0.1:${free}`),
      (err: Error) =>
        err.message.startsWith(
          `no Redis at redis://127.0.0.1:${free}; start one or unset REDIS_URL`,
        ) && !err.message.includes("secret-pw"),
    );
  });
});

/**
 * The real configs, run the way CI and developers run them, with REDIS_URL on a closed port. Pins the
 * part of the global setup that reads vitest's own file filters.
 */
describe("the api and worker vitest runs (#1466)", () => {
  const apps = resolve(import.meta.dirname, "..", "..", "apps");

  async function vitest(
    app: string,
    args: string[],
  ): Promise<{ status: number | null; output: string }> {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      REDIS_URL: `redis://127.0.0.1:${await closedPort()}`,
    };
    delete env["ALLOW_REMOTE_TEST_REDIS"];
    const cwd = join(apps, app);
    const result = spawnSync(
      process.execPath,
      [join(cwd, "node_modules", "vitest", "vitest.mjs"), "run", ...args],
      { cwd, env, encoding: "utf8", timeout: 120_000 },
    );
    return { status: result.status, output: result.stdout + result.stderr };
  }

  it("CI's architecture guards need no Redis", async () => {
    const { status, output } = await vitest("api", [".architecture.test.ts"]);
    assert.equal(status, 0, output);
    assert.doesNotMatch(output, /no Redis at/);
  });

  it("an isolation test stops with the one message", async () => {
    // Any one isolation file: the check runs before any test file is loaded.
    const file = readdirSync(join(apps, "worker", "tests", "isolation")).find(
      (name) => name.endsWith(".isolation.test.ts"),
    );
    assert.ok(file, "no worker isolation test file found");
    const { status, output } = await vitest("worker", [
      `tests/isolation/${file}`,
    ]);
    assert.notEqual(status, 0);
    assert.match(output, /no Redis at redis:\/\/127\.0\.0\.1:\d+; start one/);
  });
});
