/**
 * pnpm test:db: every test against a fresh Postgres and Redis that live for this run.
 *
 *   pnpm test:db
 *   pnpm test:db --filter=@platform/api -- erasure     (turbo arguments, then vitest ones)
 *   pnpm test:db --keep                                 (leave the containers running)
 *
 * The containers get random ports, so the dev stack and another run are not touched. Settings and
 * roles mirror CI (scripts/lib/test-db.ts). execFileSync throughout: no shell.
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  ANALYTICS_PASSWORD,
  PG_PASSWORD,
  hostPort,
  testEnv,
  turboArgs,
} from "./lib/test-db.js";

const PG = `openwind-testdb-pg-${process.pid}`;
const REDIS = `openwind-testdb-redis-${process.pid}`;

function docker(...args: string[]): string {
  return execFileSync("docker", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function waitFor(what: string, probe: () => void): void {
  const until = Date.now() + 60_000;
  for (;;) {
    try {
      probe();
      return;
    } catch (err) {
      if (Date.now() > until)
        throw new Error(`${what} did not start within 60 seconds`, {
          cause: err,
        });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    }
  }
}

function run(args: string[], env: Record<string, string>): number {
  const result = spawnSync("pnpm", args, { stdio: "inherit", env });
  return result.status ?? 1;
}

function main(): number {
  const { keep, args } = turboArgs(process.argv.slice(2));
  // Ctrl-C reaches the running child as well; ignoring it here lets the cleanup run afterwards.
  process.on("SIGINT", () => {});
  process.on("SIGTERM", () => {});
  try {
    docker(
      "run",
      "-d",
      "--rm",
      "--name",
      PG,
      "-e",
      "POSTGRES_USER=platform",
      "-e",
      `POSTGRES_PASSWORD=${PG_PASSWORD}`,
      "-e",
      "POSTGRES_DB=platform_test",
      "-p",
      "127.0.0.1::5432",
      "postgres:16-alpine",
    );
    docker(
      "run",
      "-d",
      "--rm",
      "--name",
      REDIS,
      "-p",
      "127.0.0.1::6379",
      "redis:7-alpine",
    );
    // -h: the image's setup server listens on the socket only, so TCP answers once it is really up.
    waitFor("Postgres", () =>
      docker("exec", PG, "pg_isready", "-h", "127.0.0.1", "-U", "platform"),
    );
    waitFor("Redis", () => docker("exec", REDIS, "redis-cli", "ping"));

    // The reporting role must exist before migrating, or its grants and policies are skipped.
    docker(
      "exec",
      PG,
      "psql",
      "-U",
      "platform",
      "-d",
      "platform_test",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      `CREATE ROLE analytics_user LOGIN PASSWORD '${ANALYTICS_PASSWORD}'`,
      "-c",
      "GRANT USAGE ON SCHEMA public TO analytics_user",
    );

    const env = testEnv(
      process.env,
      hostPort(docker("port", PG, "5432")),
      hostPort(docker("port", REDIS, "6379")),
    );
    if (run(["exec", "turbo", "run", "build", "--filter=@platform/db..."], env))
      return 1;
    if (run(["--filter", "@platform/db", "db:migrate"], env)) return 1;
    // Stop unless it was the throwaway database that got migrated.
    docker(
      "exec",
      PG,
      "psql",
      "-U",
      "platform",
      "-d",
      "platform_test",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      "SELECT 'drizzle.__drizzle_migrations'::regclass",
    );
    return run(["exec", "turbo", "run", "test", ...args], env);
  } finally {
    if (keep) {
      console.log(
        `Kept ${PG} and ${REDIS}; remove them with: docker rm -f ${PG} ${REDIS}`,
      );
    } else {
      spawnSync("docker", ["rm", "-f", PG, REDIS], { stdio: "ignore" });
    }
  }
}

process.exitCode = main();
