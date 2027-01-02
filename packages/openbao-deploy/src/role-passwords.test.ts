import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/*
 * docker/postgres/managed/002_role_passwords.sql on a real Postgres. It changes roles of the whole server, so it gets
 * a container of its own instead of the database other tests use. Skipped without Docker.
 */
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const NAME = `openwind-testdb-roles-${process.pid}`;
const INIT = "/docker-entrypoint-initdb.d";
const SCRIPT = `${INIT}/002_role_passwords.sql`;

const docker = (...args: string[]): ReturnType<typeof run> => run(args);
function run(args: string[]): {
  status: number | null;
  stdout: string;
  stderr: string;
} {
  return spawnSync("docker", args, { encoding: "utf8" });
}
const hasDocker =
  docker("version", "--format", "{{.Server.Os}}").stdout.trim() === "linux";

const passwords = (tag: string): Record<string, string> => ({
  POSTGRES_PASSWORD: `superuser${tag}`,
  APP_USER_PASSWORD: `app${tag}`,
  MIGRATION_USER_PASSWORD: `migration${tag}`,
});
const envArgs = (values: Record<string, string>): string[] =>
  Object.entries(values).flatMap(([k, v]) => ["-e", `${k}=${v}`]);

/** Signs in over the container's own address: the image trusts 127.0.0.1 and asks for a password elsewhere. */
function signIn(
  user: string,
  password: string,
): { ok: boolean; stderr: string } {
  const res = docker(
    "exec",
    "-e",
    `PGPASSWORD=${password}`,
    NAME,
    "sh",
    "-c",
    'psql -h "$(hostname -i)" -U "$1" -d platform -qAtc "select 1"',
    "sh",
    user,
  );
  return { ok: res.stdout.trim() === "1", stderr: res.stderr };
}

const published = Object.fromEntries(
  [
    ...readFileSync(
      join(repoRoot, "docker/postgres/init/001_setup.sql"),
      "utf8",
    ).matchAll(/CREATE USER (\w+) WITH PASSWORD '([^']+)'/g),
  ].map((m) => [m[1] ?? "", m[2] ?? ""]),
);

describe.skipIf(!hasDocker)("002_role_passwords.sql on a real Postgres", () => {
  const first = passwords("First1");

  beforeAll(() => {
    const started = docker(
      "run",
      "-d",
      "--name",
      NAME,
      ...envArgs({
        POSTGRES_USER: "platform",
        POSTGRES_DB: "platform",
        ...first,
      }),
      "-v",
      `${join(repoRoot, "docker/postgres/init/001_setup.sql")}:${INIT}/001_setup.sql:ro`,
      "-v",
      `${join(repoRoot, "docker/postgres/managed/002_role_passwords.sql")}:${SCRIPT}:ro`,
      "postgres:16-alpine",
      "postgres",
      "-c",
      "shared_preload_libraries=pg_stat_statements",
      "-c",
      "log_statement=ddl",
    );
    if (started.status !== 0) throw new Error(started.stderr);
    // The setup server listens on the socket only, so TCP answers once the init scripts are done.
    const until = Date.now() + 90_000;
    while (
      docker("exec", NAME, "pg_isready", "-h", "127.0.0.1", "-U", "platform")
        .status !== 0
    ) {
      if (Date.now() > until) {
        throw new Error(
          `Postgres did not start: ${docker("logs", NAME).stderr}`,
        );
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
    }
  }, 180_000);
  afterAll(() => {
    docker("rm", "-f", "-v", NAME);
  });

  it("signs in with your passwords and refuses the published ones", () => {
    expect(signIn("platform", "superuserFirst1").ok).toBe(true);
    expect(signIn("app_user", "appFirst1").ok).toBe(true);
    expect(signIn("migration_user", "migrationFirst1").ok).toBe(true);

    expect(Object.keys(published)).toHaveLength(4);
    for (const [user, password] of Object.entries(published)) {
      expect(signIn(user, password).ok, user).toBe(false);
    }
  });

  it("leaves the Superset roles unable to sign in", () => {
    const roles = docker(
      "exec",
      NAME,
      "psql",
      "-U",
      "platform",
      "-d",
      "platform",
      "-qAtc",
      "select rolname, rolcanlogin, rolpassword is null from pg_authid where rolname in ('analytics_user', 'superset_user') order by 1",
    );
    expect(roles.stdout.trim().split("\n")).toEqual([
      "analytics_user|f|t",
      "superset_user|f|t",
    ]);
  });

  it("changes the passwords later, when it is run by hand", () => {
    const res = docker(
      "exec",
      ...envArgs(passwords("Second2")),
      NAME,
      "psql",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "platform",
      "-d",
      "platform",
      "-f",
      SCRIPT,
    );
    expect(res.stderr).toBe("");
    expect(res.status).toBe(0);
    expect(signIn("app_user", "appSecond2").ok).toBe(true);
    expect(signIn("app_user", "appFirst1").ok).toBe(false);
  });

  it("keeps the passwords out of the server log", () => {
    const { stdout, stderr } = docker("logs", NAME);
    // The log does hold the statements of 001_setup.sql.
    expect(stdout + stderr).toContain("CREATE EXTENSION");
    expect(stdout + stderr).not.toMatch(
      /(superuser|app|migration)(First1|Second2)/,
    );
  });
});
