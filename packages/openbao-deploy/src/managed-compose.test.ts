import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkComposeConfig,
  type ComposeConfig,
  type ComposeService,
} from "./check-prod-compose.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const FILES = ["-f", "docker-compose.yml", "-f", "docker-compose.managed.yml"];

// Only what a program needs to start, so a setting in the developer's own shell cannot reach the render.
const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(([k]) =>
    /^(path|pathext|home|userprofile|systemroot|programfiles|programdata|appdata|localappdata|temp|tmp|docker_config)$/i.test(
      k,
    ),
  ),
);

function docker(args: string[]): {
  status: number | null;
  stdout: string;
  stderr: string;
} {
  return spawnSync("docker", ["compose", "-p", "openwind-check", ...args], {
    cwd: repoRoot,
    encoding: "utf8",
    env: cleanEnv,
    maxBuffer: 64 * 1024 * 1024,
  });
}

const hasCompose = docker(["version"]).status === 0;
const hasSh = spawnSync("sh", ["-c", "exit 0"]).status === 0;

function raw(files = FILES): ComposeConfig {
  const res = docker([
    ...files,
    "config",
    "--format",
    "json",
    "--no-interpolate",
    "--no-env-resolution",
  ]);
  if (res.status !== 0) throw new Error(res.stderr);
  // Compose's own JSON output; the checker treats every field as optional.
  return JSON.parse(res.stdout) as ComposeConfig;
}

const check = (config: ComposeConfig): string[] =>
  checkComposeConfig(config, ["reporting", "notifications"], {
    mode: "managed",
  });

describe.skipIf(!hasCompose)("docker-compose.managed.yml", () => {
  let managed: ComposeConfig;
  beforeAll(() => {
    managed = raw();
  });

  function broken(
    service: string,
    change: (s: ComposeService) => void,
  ): string[] {
    const config = structuredClone(managed);
    const target = config.services?.[service];
    if (!target) throw new Error(`no service ${service}`);
    change(target);
    return check(config);
  }
  const setEnv =
    (key: string, value: string | null) =>
    (s: ComposeService): void => {
      s.environment = { ...(s.environment as object), [key]: value };
    };

  it("passes the check", () => {
    expect(check(managed)).toEqual([]);
  });

  it("has only the services that belong to this setup, whatever profile is on", () => {
    expect(Object.keys(managed.services ?? {}).sort()).toEqual([
      "bootstrap",
      "clamav",
      "ow-backend",
      "ow-frontend",
      "ow-worker",
      "pgbouncer",
      "postgres",
      "redis",
      "redis-cache",
    ]);
  });

  it("shares no project and no volume with the development stack", () => {
    // Without -p, as an operator runs it.
    const render = (files: string[]): ComposeConfig & { name?: string } => {
      const res = spawnSync(
        "docker",
        [
          "compose",
          ...files,
          "config",
          "--format",
          "json",
          "--no-interpolate",
          "--no-env-resolution",
        ],
        { cwd: repoRoot, encoding: "utf8", env: cleanEnv },
      );
      if (res.status !== 0) throw new Error(res.stderr);
      return JSON.parse(res.stdout) as ComposeConfig & { name?: string };
    };
    const own = render(FILES);
    const development = render(["-f", "docker-compose.yml"]);
    expect(own.name).toBe("openwind-managed");
    expect(development.name).not.toBe(own.name);
    const names = (c: ComposeConfig): (string | undefined)[] =>
      Object.values(c.volumes ?? {}).map((v) => v?.name);
    expect(names(own).filter((n) => names(development).includes(n))).toEqual(
      [],
    );
  });

  it("refuses a data volume without a name of its own", () => {
    const config = structuredClone(managed);
    config.volumes = {
      ...config.volumes,
      postgres_data: { name: "openwind_postgres_data" },
    };
    expect(check(config)).toContain(
      "volumes: postgres_data does not have its own name",
    );
  });

  it("refuses the services, network and passwords of the base file on its own", () => {
    const problems = check(raw(["-f", "docker-compose.yml"])).join("\n");
    for (const expected of [
      "networks: openwind_zitadel is declared",
      "ow-backend: joins openwind_zitadel",
      "openbao: not part of this setup",
      "superset: not part of this setup",
      "migrate: not part of this setup",
      "postgres: POSTGRES_PASSWORD is not the reviewed setting",
      "pgbouncer: DB_PASSWORD is not the reviewed setting",
      "ow-worker: DATABASE_URL is not the reviewed setting",
      "ow-backend: NODE_ENV is missing",
      "ow-backend: does not use its production image",
      "ow-frontend: ports published on every interface",
      "ow-frontend: mounts .env.local",
      "clamav: not part of the production stack",
    ]) {
      expect(problems).toContain(expected);
    }
  });

  it.each<[string, string, (s: ComposeService) => void, string]>([
    [
      "an OpenBao setting",
      "ow-backend",
      setEnv("OPENBAO_ADDR", "https://bao.example.com"),
      "not on the managed allowlist: OPENBAO_ADDR",
    ],
    [
      "the OpenBao loader",
      "ow-worker",
      (s) => (s.entrypoint = ["node", "/app/bao-env-loader.mjs"]),
      "does not start with the reviewed entrypoint",
    ],
    [
      "a default for a secret",
      "ow-backend",
      setEnv("METRICS_TOKEN", "${METRICS_TOKEN:-example}"),
      "METRICS_TOKEN is not the reviewed setting",
    ],
    [
      "a default for a password in an address",
      "bootstrap",
      setEnv("MIGRATION_DATABASE_URL", "postgres://m:${PW:-example}@db:5432/p"),
      "MIGRATION_DATABASE_URL is not the reviewed setting",
    ],
    [
      "a public port",
      "redis",
      (s) => (s.ports = ["6379:6379"]),
      "ports published on every interface",
    ],
    [
      "demo users",
      "bootstrap",
      setEnv("BOOTSTRAP_DEMO_USERS", "true"),
      "BOOTSTRAP_DEMO_USERS is not the reviewed setting",
    ],
    [
      "the skipped virus scan",
      "ow-worker",
      setEnv("SKIP_AV_SCAN", "${SKIP_AV_SCAN:-true}"),
      "SKIP_AV_SCAN is not the reviewed setting",
    ],
    [
      "a database without the password script",
      "postgres",
      (s) => (s.volumes = s.volumes?.slice(0, 2) ?? null),
      "does not have exactly the reviewed mounts",
    ],
    [
      "the Docker socket",
      "ow-backend",
      (s) =>
        s.volumes?.push({
          source: "/var/run/docker.sock",
          target: "/var/run/docker.sock",
        }),
      "does not have exactly the reviewed mounts",
    ],
    [
      "an env_file",
      "ow-backend",
      (s) => (s.env_file = [{ path: "/repo/.env" }]),
      "options nobody reviewed: env_file",
    ],
    [
      "the host network",
      "redis",
      (s) => Object.assign(s, { network_mode: "host" }),
      "options nobody reviewed: network_mode",
    ],
    [
      "the API as database superuser",
      "ow-backend",
      setEnv(
        "DATABASE_URL",
        "postgres://platform:${POSTGRES_PASSWORD:?set}@pgbouncer:5432/platform",
      ),
      "DATABASE_URL is not the reviewed setting",
    ],
    [
      "a password in the query of an address",
      "ow-worker",
      setEnv("DATABASE_URL", "postgres://db/platform?password=example"),
      "DATABASE_URL is not the reviewed setting",
    ],
    [
      "a database that asks for no password",
      "postgres",
      setEnv("POSTGRES_INITDB_ARGS", "--auth-host=trust"),
      "POSTGRES_INITDB_ARGS is not the reviewed setting",
    ],
    [
      "a required password made optional",
      "postgres",
      setEnv("APP_USER_PASSWORD", null),
      "APP_USER_PASSWORD is not the reviewed setting",
    ],
    [
      "a default for an address",
      "ow-backend",
      setEnv("ZITADEL_ISSUER", "${ZITADEL_URL:-http://localhost:8080}"),
      "ZITADEL_ISSUER is not the reviewed setting",
    ],
    [
      "a start without the guard",
      "ow-backend",
      (s) => (s.entrypoint = null),
      "does not start with the reviewed entrypoint",
    ],
    [
      "the development server",
      "ow-worker",
      (s) => (s.command = ["pnpm", "dev"]),
      "does not start with the reviewed command",
    ],
    [
      "a virus scanner that needs a profile",
      "clamav",
      (s) => (s.profiles = ["reporting"]),
      "does not have the reviewed profiles",
    ],
  ])("refuses %s", (_what, service, change, expected) => {
    const problems = broken(service, change);
    expect(problems.join("\n")).toContain(`${service}: `);
    expect(problems.join("\n")).toContain(expected);
  });

  describe("with settings", () => {
    const REQUIRED: Record<string, string> = {
      APP_URL: "https://openwind.example.com",
      ZITADEL_URL: "https://login.example.com",
      POSTGRES_PASSWORD: "pw-superuser",
      APP_USER_PASSWORD: "pw-app",
      MIGRATION_USER_PASSWORD: "pw-migration",
      METRICS_TOKEN: "pw-metrics",
      REPORTING_BINDING_SECRET: "pw-reporting",
      FILES_STORAGE_PATH_HOST: "/srv/openwind/files",
      OPENWIND_BOOTSTRAP_OUT_DIR: "/srv/openwind/bootstrap-out",
    };
    let dir: string;
    beforeAll(() => {
      dir = mkdtempSync(join(tmpdir(), "openwind-managed-"));
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    function resolved(
      values: Record<string, string>,
    ): ReturnType<typeof docker> {
      const file = join(dir, "test.env");
      writeFileSync(
        file,
        Object.entries(values)
          .map(([k, v]) => `${k}=${v}\n`)
          .join(""),
      );
      return docker([
        "--env-file",
        file,
        ...FILES,
        "--profile",
        "*",
        "config",
        "--format",
        "json",
      ]);
    }

    it("renders before bootstrap has run, with no development value left", () => {
      const res = resolved(REQUIRED);
      expect(res.stderr).toBe("");
      expect(res.status).toBe(0);
      // The password guard names the pattern it refuses.
      expect(res.stdout.replace("*_dev_password*", "")).not.toMatch(
        /dev_password|dev-root-token|change_in_prod|change_me|openwind_zitadel|openbao|\.env\.local/i,
      );
    });

    it("gives every service the same Zitadel address", () => {
      const services = (
        JSON.parse(resolved(REQUIRED).stdout) as {
          services: Record<string, { environment?: Record<string, string> }>;
        }
      ).services;
      const zitadel = "https://login.example.com";
      for (const name of ["ow-backend", "ow-worker"]) {
        expect(services[name]?.environment).toMatchObject({
          ZITADEL_ISSUER: zitadel,
          ZITADEL_JWKS_URL: `${zitadel}/oauth/v2/keys`,
          ZITADEL_INTROSPECTION_URL: `${zitadel}/oauth/v2/introspect`,
        });
      }
      for (const name of ["ow-frontend", "bootstrap"]) {
        expect(services[name]?.environment?.["ZITADEL_URL"]).toBe(zitadel);
      }
      expect(services["ow-backend"]?.environment).not.toHaveProperty(
        "MIGRATION_DATABASE_URL",
      );
    });

    it("stops and names a required setting that is missing", () => {
      for (const key of Object.keys(REQUIRED)) {
        const { [key]: _left, ...rest } = REQUIRED;
        const res = resolved(rest);
        expect(res.status, key).not.toBe(0);
        expect(res.stderr).toContain(`set ${key}`);
      }
    });

    it("lists every setting it reads in .env.managed.example", () => {
      const example = readFileSync(
        join(repoRoot, ".env.managed.example"),
        "utf8",
      );
      const text = readFileSync(
        join(repoRoot, "docker-compose.managed.yml"),
        "utf8",
      );
      const read = [
        ...[...text.matchAll(/(?<!\$)\$\{([A-Z_]+)/g)].map((m) => m[1]),
        ...[...text.matchAll(/^ +([A-Z_]+):\r?$/gm)].map((m) => m[1]),
      ];
      expect(read.length).toBeGreaterThan(20);
      // Passed once on the command line, never stored; and the delivery service of docs/email-options.md.
      const elsewhere =
        /^(KEY|ZITADEL_SETUP_PAT|NOTIFICATION_(SERVICE|ZITADEL)_.*)$/;
      const missing = [...new Set(read)].filter(
        (k) =>
          k &&
          !elsewhere.test(k) &&
          !new RegExp(`^#? ?${k}=`, "m").test(example),
      );
      expect(missing).toEqual([]);
    });
  });

  it.skipIf(!hasSh)("the start guard names what is missing", () => {
    const entrypoint = managed.services?.["ow-backend"]?.entrypoint;
    const script = (Array.isArray(entrypoint) ? entrypoint : [])[2];
    if (!script) throw new Error("no guard script");
    const run = (env: Record<string, string>): ReturnType<typeof docker> =>
      spawnSync(
        "sh",
        ["-c", script.replaceAll("$$", "$"), "guard", "echo", "started"],
        { encoding: "utf8", env: { ...cleanEnv, ...env } },
      );
    const good = {
      APP_URL: "https://openwind.example.com",
      ZITADEL_ISSUER: "https://login.example.com",
      ZITADEL_AUDIENCE: "1",
      ZITADEL_INTROSPECTION_CLIENT_ID: "2",
      ZITADEL_INTROSPECTION_CLIENT_SECRET: "3",
    };
    expect(run(good).stdout.trim()).toBe("started");
    for (const key of Object.keys(good).slice(2)) {
      const res = run({ ...good, [key]: "" });
      expect(res.status).not.toBe(0);
      expect(res.stderr).toContain(key);
    }
    for (const url of [
      "http://host.docker.internal:8080",
      "https://login.example.com/",
    ]) {
      const res = run({ ...good, ZITADEL_ISSUER: url });
      expect(res.status).toBe(1);
      expect(res.stderr).toContain("ZITADEL_URL must start with https://");
    }
    const http = run({ ...good, APP_URL: "http://openwind.example.com" });
    expect(http.status).toBe(1);
    expect(http.stderr).toContain("APP_URL must start with https://");
  });

  it.skipIf(!hasSh)("Postgres refuses a published or unsafe password", () => {
    const entrypoint = managed.services?.["postgres"]?.entrypoint;
    const script = (Array.isArray(entrypoint) ? entrypoint : [])[2];
    if (!script) throw new Error("no guard script");
    const own = {
      POSTGRES_PASSWORD: "a",
      APP_USER_PASSWORD: "b",
      MIGRATION_USER_PASSWORD: "c",
    };
    const run = (env: Record<string, string>): ReturnType<typeof docker> =>
      spawnSync(
        "sh",
        [
          "-c",
          script
            .replaceAll("$$", "$")
            .replace("exec docker-entrypoint.sh", "echo started"),
          "guard",
        ],
        { encoding: "utf8", env: { ...cleanEnv, ...env } },
      );
    expect(run(own).stdout.trim()).toBe("started");
    for (const key of Object.keys(own)) {
      for (const [value, message] of [
        ["some_dev_password", "published development password"],
        ["", "only letters and digits"],
        ["with space", "only letters and digits"],
        ["a@b:c/d#e%f", "only letters and digits"],
        ["$(echo x)", "only letters and digits"],
        ["line\nbreak", "only letters and digits"],
      ] as const) {
        const res = run({ ...own, [key]: value });
        expect(res.status, `${key} ${value}`).toBe(1);
        expect(res.stdout).toBe("");
        expect(res.stderr).toContain(key);
        expect(res.stderr).toContain(message);
        if (value) expect(res.stderr).not.toContain(value);
      }
    }
  });
});

describe("the database passwords", () => {
  const sql = (path: string): string =>
    readFileSync(join(repoRoot, "docker/postgres", path), "utf8");

  it("replaces or removes every password that 001_setup.sql publishes", () => {
    const replaced = sql("managed/002_role_passwords.sql");
    const roles = [
      ...sql("init/001_setup.sql").matchAll(/CREATE USER (\w+) WITH PASSWORD/g),
    ].map((m) => m[1]);
    expect(roles).toHaveLength(4);
    for (const role of roles) {
      expect(replaced).toMatch(
        new RegExp(
          `ALTER ROLE ${role} (PASSWORD :'\\w+'|NOLOGIN PASSWORD NULL);`,
        ),
      );
    }
  });
});
