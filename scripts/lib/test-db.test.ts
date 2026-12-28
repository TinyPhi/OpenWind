import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hostPort, testEnv, turboArgs } from "./test-db.js";

test("the shell's own settings do not reach the tests", () => {
  const env = testEnv(
    { PATH: "/bin", DATABASE_URL: "postgres://live", SMTP_PASSWORD: "x" },
    5001,
    6001,
  );
  assert.equal(env["PATH"], "/bin");
  assert.equal(env["SMTP_PASSWORD"], undefined);
  assert.match(env["DATABASE_URL"] ?? "", /127\.0\.0\.1:5001\/platform_test$/);
  assert.equal(env["REDIS_URL"], "redis://127.0.0.1:6001");
  assert.equal(env["REPORTING_BINDING_SECRET"], "");
  assert.equal(env["OPENWIND_NO_ENV_FILE"], "1");
});

test("arguments go to turbo, with defaults only where none was given", () => {
  assert.deepEqual(turboArgs([]), {
    keep: false,
    args: ["--concurrency=2", "--continue", "--env-mode=loose"],
  });
  assert.deepEqual(
    turboArgs([
      "--keep",
      "--concurrency=1",
      "--filter=@platform/api",
      "--",
      "erasure",
    ]),
    {
      keep: true,
      args: [
        "--concurrency=1",
        "--filter=@platform/api",
        "--continue",
        "--env-mode=loose",
        "--",
        "erasure",
      ],
    },
  );
});

test("reads the published port", () => {
  assert.equal(hostPort("127.0.0.1:55001\n"), 55001);
  assert.throws(() => hostPort(""), /cannot read a port/);
});

test("every database URL the migration runner reads points at the throwaway database", () => {
  const env = testEnv({}, 5001, 6001);
  const source = readFileSync("packages/db/src/run-migrations.ts", "utf8");
  const names = new Set(source.match(/[A-Z_]*DATABASE[A-Z_]*URL/g));
  assert.ok(names.size > 0);
  for (const name of names)
    assert.match(env[name] ?? "", /127\.0\.0\.1:5001\/platform_test$/, name);
});
