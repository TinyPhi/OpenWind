import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkComposeConfig,
  ALLOWED_ENV,
  DEMO_ENV,
  type ComposeConfig,
  parseComposeProfiles,
} from "./check-prod-compose.js";

const LOADER = ["node", "/app/packages/openbao-deploy/src/bao-env-loader.mjs"];
const LOADER_SETTINGS = {
  OPENBAO_ADDR: "x",
  OPENBAO_NETWORK_CIDR: "x",
  BAO_KV_PATH: "x",
};

const FILES_OK = { pathKind: () => "file" as const };

function valid(): ComposeConfig {
  return {
    services: {
      redis: {},
      "redis-cache": {},
      clamav: {},
      "ow-backend": {
        entrypoint: LOADER,
        environment: {
          ...LOADER_SETTINGS,
          REDIS_URL: "redis://redis:6379",
          REDIS_CACHE_URL: "redis://redis-cache:6379",
        },
        env_file: [{ path: "/srv/secrets/backend.env" }],
        volumes: [{ source: "/srv/files", target: "/data/files" }],
      },
      "ow-frontend": {
        environment: { ZITADEL_ISSUER: "x" },
        volumes: [
          {
            source: "./packages/openbao-deploy/empty.env",
            target: "/app/.env.local",
          },
        ],
      },
    },
  };
}

describe("checkComposeConfig", () => {
  it("accepts a config that keeps to the rules", () => {
    expect(checkComposeConfig(valid(), [], FILES_OK)).toEqual([]);
  });

  it("fails when ClamAV is not part of the stack, as in the local profile setup", () => {
    const gone = valid();
    delete gone.services!["clamav"];
    expect(checkComposeConfig(gone, [], FILES_OK)).toEqual([
      expect.stringContaining("clamav: not part of the production stack"),
    ]);
    const gated = valid();
    gated.services!["clamav"] = { profiles: ["av"] };
    expect(checkComposeConfig(gated, [], FILES_OK)).toEqual([
      expect.stringContaining("clamav: not part of the production stack"),
    ]);
    expect(checkComposeConfig(gated, ["av"], FILES_OK)).toEqual([]);
  });

  it("fails when the dev OpenBao would start", () => {
    const cfg = valid();
    cfg.services!["openbao"] = {};
    expect(checkComposeConfig(cfg, [], FILES_OK)).toEqual([
      expect.stringContaining("openbao: the dev OpenBao would start"),
    ]);
  });

  it("fails on a key outside the allowlist, naming the key but not its value", () => {
    const cfg = valid();
    (cfg.services!["ow-backend"]!.environment as Record<string, unknown>)[
      "DATABASE_URL"
    ] = "postgres://u:SECRET@db/x";
    const problems = checkComposeConfig(cfg, [], FILES_OK);
    expect(problems).toEqual([expect.stringContaining("DATABASE_URL")]);
    expect(problems.join(" ")).not.toContain("SECRET");
  });

  it("fails on a service nobody reviewed for production", () => {
    const cfg = valid();
    cfg.services!["grafana"] = {
      environment: { GF_SECURITY_ADMIN_PASSWORD: "x" },
    };
    expect(checkComposeConfig(cfg, [], FILES_OK)).toEqual([
      expect.stringContaining("grafana: environment keys service not reviewed"),
    ]);
  });

  it("fails when a service reads .env.local", () => {
    const cfg = valid();
    cfg.services!["ow-backend"]!.env_file = [{ path: "./.env.local" }];
    cfg.services!["ow-frontend"]!.volumes = [
      { source: "C:\\repo\\.env.local", target: "/app/.env.local" },
    ];
    const problems = checkComposeConfig(cfg, [], FILES_OK);
    expect(problems).toHaveLength(2);
    expect(problems.join("\n")).toMatch(/ow-backend: reads \.env\.local/);
    expect(problems.join("\n")).toMatch(/ow-frontend: mounts \.env\.local/);
  });

  it("fails when a secret-holding service skips the loader or its settings", () => {
    const cfg = valid();
    cfg.services!["ow-backend"]!.entrypoint = null;
    delete (
      cfg.services!["ow-backend"]!.environment as Record<string, unknown>
    )["OPENBAO_NETWORK_CIDR"];
    const problems = checkComposeConfig(cfg, [], FILES_OK).join("\n");
    expect(problems).toMatch(
      /ow-backend: does not start through the OpenBao loader/,
    );
    expect(problems).toMatch(
      /ow-backend: loader settings missing: OPENBAO_NETWORK_CIDR/,
    );
  });
});

describe("checkComposeConfig — mounted file and pinned images", () => {
  it("fails when the file hiding .env.local is missing or a directory", () => {
    for (const kind of ["missing", "directory"] as const) {
      expect(
        checkComposeConfig(valid(), [], { pathKind: () => kind }).join("\n"),
      ).toMatch(/ow-frontend: the file mounted over \/app\/\.env\.local is/);
    }
  });

  function withNovu(builtFrom: string | undefined): ComposeConfig {
    const cfg = valid();
    cfg.services!["novu-api"] = {
      entrypoint: LOADER,
      environment: { ...LOADER_SETTINGS },
      build: { args: builtFrom ? { NOVU_IMAGE: builtFrom } : {} },
    };
    return cfg;
  }
  const base: ComposeConfig = {
    services: { "novu-api": { image: "ghcr.io/novuhq/novu/api@sha256:aaa" } },
  };

  it("accepts a Novu image rebuilt from the base file's pinned digest", () => {
    expect(
      checkComposeConfig(withNovu("ghcr.io/novuhq/novu/api@sha256:aaa"), [], {
        ...FILES_OK,
        base,
      }),
    ).toEqual([]);
  });

  it("fails when the digests drift apart", () => {
    expect(
      checkComposeConfig(withNovu("ghcr.io/novuhq/novu/api@sha256:bbb"), [], {
        ...FILES_OK,
        base,
      }),
    ).toEqual([
      expect.stringContaining("novu-api: build arg NOVU_IMAGE does not match"),
    ]);
  });
});

describe("checkComposeConfig — published ports", () => {
  it("accepts ports bound to loopback, in both rendered forms", () => {
    const cfg = valid();
    cfg.services!["ow-backend"]!.ports = [
      "127.0.0.1:${API_HOST_PORT:-3002}:3000",
      { host_ip: "127.0.0.1", published: "4317", target: 4317 },
    ];
    expect(checkComposeConfig(cfg, [], FILES_OK)).toEqual([]);
  });

  it("fails on a port published on every interface, in both rendered forms", () => {
    const cfg = valid();
    cfg.services!["ow-frontend"]!.ports = ["${ADMIN_UI_HOST_PORT:-3001}:3001"];
    cfg.services!["redis"]!.ports = [{ published: "3010", target: 3000 }];
    const problems = checkComposeConfig(cfg, [], FILES_OK).join("\n");
    expect(problems).toMatch(/ow-frontend: ports published on every interface/);
    expect(problems).toMatch(
      /redis: ports published on every interface .*3010:3000/,
    );
  });

  it("accepts the cache Redis wiring and fails on a cache port on every interface (#1013)", () => {
    expect(checkComposeConfig(valid(), [], FILES_OK)).toEqual([]);
    const cfg = valid();
    cfg.services!["redis-cache"]!.ports = [{ published: "6380", target: 6379 }];
    expect(checkComposeConfig(cfg, [], FILES_OK).join("\n")).toMatch(
      /redis-cache: ports published on every interface/,
    );
  });

  it("reads list-form environment by key name", () => {
    const cfg = valid();
    cfg.services!["ow-frontend"]!.environment = [
      "ZITADEL_ISSUER=x",
      "SECRET_THING=y",
    ];
    expect(checkComposeConfig(cfg, [], FILES_OK).join("\n")).toMatch(
      /ow-frontend: environment keys not on the non-secret allowlist: SECRET_THING/,
    );
  });
});

// The real files, rendered by Docker Compose (no daemon needed for `config`).
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const hasCompose =
  spawnSync("docker", ["compose", "version"], { encoding: "utf8" }).status ===
  0;

function render(
  files = ["docker-compose.yml", "docker-compose.prod.yml"],
): ComposeConfig {
  const res = spawnSync(
    "docker",
    [
      "compose",
      ...files.flatMap((f) => ["-f", f]),
      "config",
      "--format",
      "json",
      "--no-interpolate",
      "--no-env-resolution",
    ],
    {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (res.status !== 0) throw new Error(res.stderr);
  return JSON.parse(res.stdout) as ComposeConfig;
}

describe.skipIf(!hasCompose)("docker-compose.prod.yml", () => {
  const withBase = () => ({ base: render(["docker-compose.yml"]) });

  it("passes with the production profiles", () => {
    expect(
      checkComposeConfig(render(), ["reporting", "bootstrap"], withBase()),
    ).toEqual([]);
  });

  // #1737: an unnamed or shared image name would overwrite the version a rollback needs.
  it("names every image we build by version, and stamps the version into it", () => {
    const services = render().services ?? {};
    for (const [service, name] of [
      ["ow-backend", "api"],
      ["ow-worker", "worker"],
      ["ow-frontend", "web"],
      ["bootstrap", "bootstrap"],
    ] as const) {
      expect(services[service], service).toMatchObject({
        image: `openwind-${name}:\${OPENWIND_VERSION:-unversioned}`,
        build: {
          args: {
            OPENWIND_VERSION: "${OPENWIND_VERSION:-unversioned}",
            OPENWIND_COMMIT: "${OPENWIND_COMMIT:-unknown}",
          },
        },
      });
    }
  });

  // #1266: the one-shot migration runner of the dev stack carries the dev migration credential.
  it("keeps the dev migration runner out of production, and the checker refuses it if it leaks", () => {
    const prod = render();
    const migrate = prod.services?.["migrate"];
    expect(migrate?.profiles?.length).toBeGreaterThan(0);
    expect(
      checkComposeConfig(prod, ["reporting", "bootstrap"], withBase()),
    ).toEqual([]);

    const leaked = structuredClone(prod);
    delete leaked.services?.["migrate"]?.profiles;
    expect(
      checkComposeConfig(leaked, ["reporting", "bootstrap"], withBase()).join(
        "\n",
      ),
    ).toMatch(/migrate: environment keys service not reviewed for production/);
  });

  it("gives only the migration runner and bootstrap the migration credential in the base stack", () => {
    const holders = Object.entries(
      render(["docker-compose.yml"]).services ?? {},
    )
      .filter(([, service]) => {
        const env = service.environment;
        const keys = Array.isArray(env)
          ? env.map((entry) => String(entry).split("=")[0])
          : Object.keys(env ?? {});
        return keys.includes("MIGRATION_DATABASE_URL");
      })
      .map(([name]) => name)
      .sort();
    expect(holders).toEqual(["bootstrap", "migrate"]);
  });

  it("has an allowlist entry for every service it starts", () => {
    const all = render().services ?? {};
    const started = Object.entries(all)
      .filter(
        ([, s]) =>
          !s.profiles?.length ||
          s.profiles.some((p) => ["reporting", "bootstrap"].includes(p)),
      )
      .map(([name]) => name);
    for (const name of started) expect(ALLOWED_ENV).toHaveProperty([name]);
  });

  it("fails if a profile re-enables the dev OpenBao", () => {
    expect(
      checkComposeConfig(
        render(),
        ["reporting", "openbao-dev-disabled"],
        withBase(),
      ).join("\n"),
    ).toMatch(/the dev OpenBao would start/);
  });

  it("passes with Novu enabled: its secrets come from OpenBao", () => {
    expect(
      checkComposeConfig(
        render(),
        ["reporting", "bootstrap", "notifications"],
        withBase(),
      ),
    ).toEqual([]);
  });

  it("still flags a profile nobody reviewed (observability)", () => {
    expect(
      checkComposeConfig(
        render(),
        ["reporting", "observability"],
        withBase(),
      ).join("\n"),
    ).toMatch(/grafana: environment keys service not reviewed/);
  });
});

describe("parseComposeProfiles (#981)", () => {
  it("splits a plain list and ignores blanks", () => {
    expect(parseComposeProfiles("reporting, notifications,,")).toEqual([
      "reporting",
      "notifications",
    ]);
    expect(parseComposeProfiles(undefined)).toEqual([]);
  });

  it("strips the quotes around a quoted .env value", () => {
    expect(parseComposeProfiles('"reporting,notifications"')).toEqual([
      "reporting",
      "notifications",
    ]);
    expect(parseComposeProfiles("'reporting,notifications'")).toEqual([
      "reporting",
      "notifications",
    ]);
  });
});

describe("checkComposeConfig — rollback mode (#943)", () => {
  function rollbackService(overrides: Record<string, unknown> = {}) {
    return {
      entrypoint: null,
      environment: { REDIS_URL: "redis://redis:6379" },
      env_file: [
        { path: "/srv/secrets/backend.env" },
        { path: "/srv/secrets/rollback-backend.env" },
      ],
      ...overrides,
    };
  }

  it("accepts a rollback file whose service name contains a digit (#982)", () => {
    const cfg = valid();
    cfg.services!["ow-backend"] = rollbackService({
      env_file: [{ path: "/srv/secrets/rollback-novu2.env" }],
    });
    expect(
      checkComposeConfig(cfg, [], { ...FILES_OK, mode: "rollback" }).join("\n"),
    ).not.toMatch(/reads no rollback/);
  });

  it("accepts a service with the loader off that reads its rollback file", () => {
    const cfg = valid();
    cfg.services!["ow-backend"] = rollbackService();
    expect(
      checkComposeConfig(cfg, [], { ...FILES_OK, mode: "rollback" }),
    ).toEqual([]);
  });

  it("fails when the loader is still on or no rollback file is read", () => {
    const cfg = valid();
    cfg.services!["ow-backend"] = rollbackService({
      entrypoint: LOADER,
      env_file: [{ path: "/srv/secrets/backend.env" }],
    });
    const problems = checkComposeConfig(cfg, [], {
      ...FILES_OK,
      mode: "rollback",
    }).join("\n");
    expect(problems).toMatch(
      /ow-backend: still starts through the OpenBao loader/,
    );
    expect(problems).toMatch(
      /ow-backend: reads no rollback-<service>\.env file/,
    );
  });
});

describe.skipIf(!hasCompose)("docker-compose.rollback.yml", () => {
  const files = [
    "docker-compose.yml",
    "docker-compose.prod.yml",
    "docker-compose.rollback.yml",
  ];
  const profiles = ["reporting", "bootstrap", "notifications"];
  const base = () => ({ base: render(["docker-compose.yml"]) });

  it("passes the rollback checks with every profile in use", () => {
    expect(
      checkComposeConfig(render(files), profiles, {
        ...base(),
        mode: "rollback",
      }),
    ).toEqual([]);
  });

  it("is not a valid production config (the loader is off)", () => {
    expect(
      checkComposeConfig(render(files), profiles, base()).join("\n"),
    ).toMatch(/ow-backend: does not start through the OpenBao loader/);
  });

  it("keeps the dev OpenBao disabled and every port on loopback", () => {
    const problems = checkComposeConfig(render(files), profiles, {
      ...base(),
      mode: "rollback",
    }).join("\n");
    expect(problems).not.toMatch(/dev OpenBao would start/);
    expect(problems).not.toMatch(/published on every interface/);
  });
});

describe("Superset keys in docker-compose.prod.yml BAO_REQUIRED_KEYS (#1142)", () => {
  const prodFile = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../docker-compose.prod.yml",
  );

  async function requiredKeys(service: string): Promise<string[]> {
    const { readFileSync } = await import("node:fs");
    const text = readFileSync(prodFile, "utf8");
    const start = text.search(new RegExp(`^ {2}${service}:\\s*$`, "m"));
    expect(start, `${service} block`).toBeGreaterThanOrEqual(0);
    const rest = text.slice(start + 1);
    const end = rest.search(/^ {2}[a-z][\w-]*:\s*$/m);
    const block = end === -1 ? rest : rest.slice(0, end);
    const m = /^ {6}BAO_REQUIRED_KEYS: (\S+)\s*$/m.exec(block);
    expect(m, `${service} BAO_REQUIRED_KEYS`).not.toBeNull();
    return m![1]!.split(","); // non-null asserted by the expect above
  }

  it("requires the service account password at backend, worker and superset-init", async () => {
    for (const s of ["ow-backend", "ow-worker", "superset-init"]) {
      expect(await requiredKeys(s)).toContain(
        "SUPERSET_SERVICE_ACCOUNT_PASSWORD",
      );
    }
  });

  it("never requires the OAuth client id: it is what turns Stage 2 on", async () => {
    for (const s of ["ow-backend", "ow-worker", "superset", "superset-init"]) {
      expect(await requiredKeys(s)).not.toContain("SUPERSET_OAUTH_CLIENT_ID");
    }
  });

  it("sets SUPERSET_DEPLOYMENT (default on) on backend and worker, and never requires it as a secret (#1137)", async () => {
    const { readFileSync } = await import("node:fs");
    const text = readFileSync(prodFile, "utf8");
    const matches = text.match(
      /^ {6}SUPERSET_DEPLOYMENT: \$\{SUPERSET_DEPLOYMENT:-on\}$/gm,
    );
    expect(matches).toHaveLength(2);
    for (const s of ["ow-backend", "ow-worker"]) {
      expect(await requiredKeys(s)).not.toContain("SUPERSET_DEPLOYMENT");
    }
  });
});

describe("the demo server override (docker-compose.demo.yml)", () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
  const override = readFileSync(
    resolve(root, "docker-compose.demo.yml"),
    "utf8",
  );

  function withPacks(readOnly: boolean): ComposeConfig {
    const config = valid();
    const backend = config.services!["ow-backend"]!;
    backend.environment = {
      ...(backend.environment as Record<string, unknown>),
      DEMO_PACKS_DIR: "/app/demo-packs",
    };
    backend.volumes = [
      { source: "/srv/packs", target: "/app/demo-packs", read_only: readOnly },
    ];
    return config;
  }

  it("is accepted with --demo", () => {
    expect(
      checkComposeConfig(withPacks(true), [], { ...FILES_OK, demo: true }),
    ).toEqual([]);
  });

  it("is refused by the plain production check", () => {
    expect(checkComposeConfig(withPacks(true), [], FILES_OK)).toEqual([
      "ow-backend: mounts demo packs, which only --demo allows",
      expect.stringContaining("DEMO_PACKS_DIR"),
    ]);
    for (const [name, keys] of Object.entries(DEMO_ENV)) {
      for (const key of keys) expect(ALLOWED_ENV[name]).not.toContain(key);
    }
  });

  it("refuses the mount in plain production even with no DEMO_PACKS_DIR", () => {
    const config = valid();
    config.services!["ow-worker"] = {
      entrypoint: LOADER,
      environment: { ...LOADER_SETTINGS },
      volumes: [{ source: "./demo-packs", target: "/app/demo-packs/one" }],
    };
    expect(checkComposeConfig(config, [], FILES_OK)).toEqual([
      "ow-worker: mounts demo packs, which only --demo allows",
    ]);
  });

  it("fails with --demo when the packs mount is writable", () => {
    expect(
      checkComposeConfig(withPacks(false), [], { ...FILES_OK, demo: true }),
    ).toEqual(["ow-backend: the demo packs mount is not read-only"]);
  });

  it("mounts the packs read-only and nowhere else", () => {
    expect(override).toContain(":/app/demo-packs:ro");
    expect(override).not.toContain("ow-frontend");
  });

  it("is not part of plain production, which keeps demo packs out", () => {
    const prod = readFileSync(resolve(root, "docker-compose.prod.yml"), "utf8");
    expect(prod).not.toContain("/app/demo-packs");
  });
});
