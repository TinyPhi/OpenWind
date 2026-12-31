// Checks the rendered production compose config before `up` (ADR-023 Decision 1):
//
//   pnpm --filter @platform/openbao-deploy check:prod-compose
//
// It renders docker-compose.yml + docker-compose.prod.yml with
// `--no-interpolate --no-env-resolution` and inspects the result in memory.
// It prints only service and key names, never a value: plain `config` prints
// every resolved value, and even these flags still print values written
// directly in a compose file.
//
// It fails when:
//   - the dev OpenBao (`openbao`, `openbao-init`) would start (for example
//     because COMPOSE_PROFILES activates its profile);
//   - any service reads `.env.local` (env_file or volume source);
//   - any `environment:` key is not on that service's allowlist below — the
//     allowlist IS the definition of non-secret wiring (ADR-023 OQ-1);
//   - a secret-holding service doesn't start through the OpenBao loader, or
//     lacks the loader's settings;
//   - ClamAV is not part of the stack (the base file puts it behind the `av`
//     profile for local runs; stage and production must scan uploads).
//
// With `--managed` it checks docker-compose.managed.yml instead (managed-compose.ts).
// A standalone CLI like packages/db's scripts: it reads COMPOSE_PROFILES the
// same way Docker Compose does, so direct process.env access is intentional.
/* eslint-disable no-restricted-syntax */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { MANAGED_ENV, managedProblems } from "./managed-compose.js";

type ComposePort =
  | string
  | { host_ip?: string; published?: string | number; target?: number };

export interface ComposeService {
  profiles?: string[] | null;
  ports?: ComposePort[] | null;
  image?: string | null;
  build?: {
    target?: string;
    dockerfile?: string;
    args?: Record<string, string> | null;
  } | null;
  networks?: Record<string, unknown> | string[] | null;
  entrypoint?: string[] | string | null;
  command?: string[] | string | null;
  environment?: Record<string, unknown> | string[] | null;
  env_file?: { path?: string }[] | null;
  volumes?: { source?: string; target?: string; read_only?: boolean }[] | null;
}

export interface ComposeConfig {
  services?: Record<string, ComposeService>;
  networks?: Record<string, unknown> | null;
  volumes?: Record<string, { name?: string } | null> | null;
}

const LOADER_ENV = [
  "OPENBAO_ADDR",
  "OPENBAO_NETWORK_CIDR",
  "NODE_ENV",
  "BAO_KV_PATH",
  "BAO_REQUIRED_KEYS",
  // A path, not the value (docker-compose.secret-files.yml).
  "OPENBAO_SECRET_ID_FILE",
] as const;

// Every environment key compose may set, per service. Anything else is
// treated as a secret that belongs in OpenBao.
export const ALLOWED_ENV: Record<string, readonly string[]> = {
  postgres: ["POSTGRES_USER", "POSTGRES_DB", "POSTGRES_INITDB_ARGS"],
  pgbouncer: [
    "DB_HOST",
    "DB_PORT",
    "DB_NAME",
    "DB_USER",
    "POOL_MODE",
    "MAX_CLIENT_CONN",
    "DEFAULT_POOL_SIZE",
    "AUTH_TYPE",
    "SERVER_TLS_SSLMODE",
  ],
  redis: [],
  "redis-cache": [],
  clamav: [],
  "ow-backend": [
    ...LOADER_ENV,
    "BAO_KEEP_LOGIN",
    "OPENBAO_TRANSIT_KEY",
    "REDIS_URL",
    "SUPERSET_REDIS_URL",
    "REDIS_CACHE_URL",
    "ZITADEL_JWKS_URL",
    "ZITADEL_INTROSPECTION_URL",
    "SUPERSET_SITE_URL",
    "SUPERSET_INTERNAL_URL",
    "SUPERSET_DASHBOARD_TENANT_SLUG",
    "SUPERSET_DASHBOARD_USER_SLUG",
    "SUPERSET_SERVICE_ACCOUNT_USER",
    "SUPERSET_DEPLOYMENT",
    "FILES_STORAGE_PATH",
  ],
  "ow-worker": [
    ...LOADER_ENV,
    "BAO_KEEP_LOGIN",
    "OPENBAO_TRANSIT_KEY",
    "REDIS_URL",
    "SUPERSET_REDIS_URL",
    "REDIS_CACHE_URL",
    "ZITADEL_JWKS_URL",
    "ZITADEL_INTROSPECTION_URL",
    "SUPERSET_INTERNAL_URL",
    "SUPERSET_SERVICE_ACCOUNT_USER",
    "SUPERSET_DEPLOYMENT",
    "FILES_STORAGE_PATH",
    "CLAMAV_HOST",
    "CLAMAV_PORT",
  ],
  "ow-frontend": [
    "VITE_API_PROXY_TARGET",
    "ZITADEL_ISSUER",
    "ZITADEL_OIDC_CLIENT_ID",
    "VITE_IDLE_LOGOUT_ENABLED",
  ],
  bootstrap: [
    ...LOADER_ENV,
    "RUNNING_IN_DOCKER",
    "REDIS_URL",
    "ZITADEL_DEPLOYMENT",
    "ZITADEL_URL",
    "BOOTSTRAP_DEMO_USERS",
    "ZITADEL_EXTERNAL_DOMAIN",
    "ZITADEL_HOST_PORT",
    "ZITADEL_EXTERNALSECURE",
    "APP_URL",
    "BOOTSTRAP_SECRETS_OUT",
  ],
  superset: [
    ...LOADER_ENV,
    "SUPERSET_CONFIG_PATH",
    "SERVER_WORKER_AMOUNT",
    "GUNICORN_TIMEOUT",
    "GUNICORN_CMD_ARGS",
    "REDIS_URL",
    "SUPERSET_OAUTH_ISSUER",
    "SUPERSET_SESSION_MAX_MINUTES",
    "SUPERSET_REPORTING_DB_NAME",
  ],
  "superset-init": [
    ...LOADER_ENV,
    "SUPERSET_CONFIG_PATH",
    "SUPERSET_SERVICE_ACCOUNT_USER",
    "SUPERSET_DASHBOARD_TENANT_SLUG",
    "SUPERSET_DASHBOARD_USER_SLUG",
    "SUPERSET_EMBED_ORIGIN",
    "REDIS_URL",
  ],
  "novu-api": [
    ...LOADER_ENV,
    "MONGO_URL",
    "REDIS_HOST",
    "REDIS_PORT",
    "API_ROOT_URL",
    "FRONT_BASE_URL",
  ],
  "novu-worker": [...LOADER_ENV, "MONGO_URL", "REDIS_HOST", "REDIS_PORT"],
  "novu-web": ["REACT_APP_API_URL"],
  "novu-mongo": [],
};

// Allowed only with --demo (docker-compose.demo.yml). A real production server must not load demo packs.
export const DEMO_ENV: Record<string, readonly string[]> = {
  "ow-backend": ["DEMO_PACKS_DIR"],
  "ow-worker": ["DEMO_PACKS_DIR"],
};

const DEMO_PACKS_TARGET = "/app/demo-packs";

// Services whose secrets come from OpenBao through the startup loader.
export const LOADER_SERVICES = [
  "ow-backend",
  "ow-worker",
  "bootstrap",
  "superset",
  "superset-init",
  "novu-api",
  "novu-worker",
] as const;

const DEV_OPENBAO = ["openbao", "openbao-init"];

// Services the production override rebuilds FROM a pinned third-party image
// (ADR-023): the NOVU_IMAGE build argument must equal the base file's image.
const REBUILT_FROM_BASE = ["novu-api", "novu-worker"];

export interface CheckOptions {
  /**
   * "rollback" checks prod + docker-compose.rollback.yml (#943); "managed" checks docker-compose.managed.yml,
   * where no profile may add a service back, so every service is checked.
   */
  mode?: "prod" | "rollback" | "managed";
  /** The stack includes docker-compose.demo.yml. */
  demo?: boolean;
  /** docker-compose.yml rendered on its own, for the pinned-image comparison. */
  base?: ComposeConfig;
  /** What a host path is; defaults to the real filesystem. */
  pathKind?: (path: string) => "file" | "directory" | "missing";
}

function realPathKind(path: string): "file" | "directory" | "missing" {
  try {
    return statSync(path).isDirectory() ? "directory" : "file";
  } catch {
    return "missing";
  }
}

const LOOPBACK = ["127.0.0.1", "::1", "localhost"];

// Production publishes nothing on every interface: the reverse proxy on the
// host reaches services over loopback. A port written with a variable stays a
// string in the uninterpolated render, so both forms are read.
function isLoopbackPort(port: ComposePort): boolean {
  if (typeof port === "string") {
    return /^(127\.0\.0\.1|\[::1\]|localhost):/.test(port);
  }
  return port.host_ip !== undefined && LOOPBACK.includes(port.host_ip);
}

function describePort(port: ComposePort): string {
  return typeof port === "string"
    ? port
    : `${port.published ?? "?"}:${port.target ?? "?"}`;
}

// `environment:` can be a map or a list of "KEY=value" strings; only the
// names matter here.
function envKeys(env: ComposeService["environment"]): string[] {
  if (!env) return [];
  if (Array.isArray(env))
    return env.map((entry) => entry.split("=")[0] ?? entry);
  return Object.keys(env);
}

function isEnvLocal(path: string | undefined): boolean {
  return (
    path !== undefined && basename(path.replace(/\\/g, "/")) === ".env.local"
  );
}

// `--no-interpolate` makes Compose render every service regardless of
// profiles, so the active profiles are applied here.
function activeServices(
  config: ComposeConfig,
  profiles: readonly string[],
): Record<string, ComposeService> {
  const active = new Set(profiles);
  return Object.fromEntries(
    Object.entries(config.services ?? {}).filter(([, service]) => {
      const own = service.profiles ?? [];
      return own.length === 0 || own.some((p) => active.has(p));
    }),
  );
}

export function checkComposeConfig(
  config: ComposeConfig,
  profiles: readonly string[] = [],
  options: CheckOptions = {},
): string[] {
  const problems: string[] = [];
  const managed = options.mode === "managed";
  const active = activeServices(config, profiles);
  const services = managed ? (config.services ?? {}) : active;
  const allowlist = managed ? MANAGED_ENV : ALLOWED_ENV;
  const pathKind = options.pathKind ?? realPathKind;

  if (!("clamav" in active)) {
    problems.push(
      `clamav: not part of the production stack (stage and production must scan uploads; take the \`av\` profile off it in docker-compose.${managed ? "managed" : "prod"}.yml)`,
    );
  }

  for (const name of DEV_OPENBAO) {
    if (name in services) {
      problems.push(
        `${name}: the dev OpenBao would start (check COMPOSE_PROFILES / --profile)`,
      );
    }
  }

  for (const [name, service] of Object.entries(services)) {
    if (DEV_OPENBAO.includes(name)) continue;

    for (const file of service.env_file ?? []) {
      if (isEnvLocal(file.path)) {
        problems.push(`${name}: reads .env.local through env_file`);
      }
    }
    for (const volume of service.volumes ?? []) {
      if (isEnvLocal(volume.source)) {
        problems.push(
          `${name}: mounts .env.local into ${volume.target ?? "?"}`,
        );
      }
      // The override hides .env.local by mounting an empty file over it. If
      // that file is missing, Docker mounts a directory instead; fail rather
      // than rely on what Vite does then.
      if (isEnvLocal(volume.target) && volume.source) {
        const kind = pathKind(volume.source);
        if (kind !== "file") {
          problems.push(
            `${name}: the file mounted over ${volume.target} is ${kind === "missing" ? "missing" : "a directory"}`,
          );
        }
      }
    }

    const open = (service.ports ?? []).filter((port) => !isLoopbackPort(port));
    if (open.length > 0) {
      problems.push(
        `${name}: ports published on every interface (bind them to 127.0.0.1): ${open.map(describePort).join(", ")}`,
      );
    }

    // Packs load from this path even with DEMO_PACKS_DIR unset (its default resolves here).
    const packMounts = (service.volumes ?? []).filter(
      (v) =>
        v.target === DEMO_PACKS_TARGET ||
        v.target?.startsWith(`${DEMO_PACKS_TARGET}/`),
    );
    if (!options.demo && packMounts.length > 0) {
      problems.push(`${name}: mounts demo packs, which only --demo allows`);
    } else if (packMounts.some((v) => v.read_only !== true)) {
      problems.push(`${name}: the demo packs mount is not read-only`);
    }

    const allowed = new Set([
      ...(allowlist[name] ?? []),
      ...(options.demo ? (DEMO_ENV[name] ?? []) : []),
    ]);
    const keys = envKeys(service.environment);
    const unexpected = keys.filter((key) => !allowed.has(key)).sort();
    if (unexpected.length > 0) {
      const why =
        name in allowlist
          ? `not on the ${managed ? "managed" : "non-secret"} allowlist`
          : "service not reviewed for production";
      problems.push(
        `${name}: environment keys ${why}: ${unexpected.join(", ")}`,
      );
    }
  }

  if (managed) return [...problems, ...managedProblems(config)];

  for (const name of LOADER_SERVICES) {
    const service = services[name];
    if (!service) continue; // profile not active
    const entrypoint = [service.entrypoint ?? []].flat().join(" ");
    // Rollback (#943): the loader is off and the secrets come from a one-time
    // rollback-<service>.env file instead; every other rule stays the same.
    if (options.mode === "rollback") {
      if (entrypoint.includes("bao-env-loader")) {
        problems.push(`${name}: still starts through the OpenBao loader`);
      }
      const files = (service.env_file ?? []).map((f) => f.path ?? "");
      if (!files.some((f) => /rollback-[a-z0-9-]+\.env$/.test(f))) {
        problems.push(`${name}: reads no rollback-<service>.env file`);
      }
      continue;
    }
    if (!entrypoint.includes("bao-env-loader")) {
      problems.push(`${name}: does not start through the OpenBao loader`);
    }
    const env = new Set(envKeys(service.environment));
    const missing = [
      "OPENBAO_ADDR",
      "OPENBAO_NETWORK_CIDR",
      "BAO_KV_PATH",
    ].filter((key) => !env.has(key));
    if (missing.length > 0) {
      problems.push(`${name}: loader settings missing: ${missing.join(", ")}`);
    }
  }

  if (options.base) {
    for (const name of REBUILT_FROM_BASE) {
      const service = services[name];
      if (!service) continue;
      const pinned = options.base.services?.[name]?.image ?? undefined;
      const built = service.build?.args?.["NOVU_IMAGE"] ?? undefined;
      if (!built || built !== pinned) {
        problems.push(
          `${name}: build arg NOVU_IMAGE does not match the image pinned in docker-compose.yml`,
        );
      }
    }
  }

  return problems;
}

// Same sources as Docker Compose: the COMPOSE_PROFILES variable, else the
// project's .env file.
export function parseComposeProfiles(raw: string | undefined): string[] {
  // A quoted .env value (COMPOSE_PROFILES="a,b") must not keep its quotes in the first and last name.
  return (raw ?? "")
    .trim()
    .replace(/^(["'])(.*)\1$/, "$2")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
}

function composeProfiles(repoRoot: string): string[] {
  let raw = process.env["COMPOSE_PROFILES"];
  const envFile = resolve(repoRoot, ".env");
  if (raw === undefined && existsSync(envFile)) {
    const line = readFileSync(envFile, "utf8")
      .split(/\r?\n/)
      .find((l) => l.startsWith("COMPOSE_PROFILES="));
    raw = line?.slice("COMPOSE_PROFILES=".length);
  }
  return parseComposeProfiles(raw);
}

// Renders without interpolation, so the output can't contain resolved values.
function render(repoRoot: string, files: string[]): ComposeConfig | string {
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
    { cwd: repoRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  // Compose's own error names the problem; it never contains values here
  // because nothing was interpolated.
  if (res.status !== 0) return res.stderr;
  return JSON.parse(res.stdout) as ComposeConfig;
}

function main(): number {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
  const rollback = process.argv.includes("--rollback");
  const secretFiles = process.argv.includes("--secret-files");
  const demo = process.argv.includes("--demo");
  const managed = process.argv.includes("--managed");
  if (managed && (rollback || secretFiles || demo)) {
    console.error("--managed cannot be combined with another option");
    return 2;
  }
  const prod = render(repoRoot, [
    "docker-compose.yml",
    managed ? "docker-compose.managed.yml" : "docker-compose.prod.yml",
    ...(secretFiles ? ["docker-compose.secret-files.yml"] : []),
    ...(demo ? ["docker-compose.demo.yml"] : []),
    ...(rollback ? ["docker-compose.rollback.yml"] : []),
  ]);
  const base = render(repoRoot, ["docker-compose.yml"]);
  if (typeof prod === "string" || typeof base === "string") {
    console.error(
      `docker compose config failed:\n${typeof prod === "string" ? prod : base}`,
    );
    return 2;
  }

  const mode = managed ? "managed" : rollback ? "rollback" : "prod";
  const profiles = composeProfiles(repoRoot);
  const problems = checkComposeConfig(prod, profiles, {
    base,
    mode,
    demo,
  });
  if (problems.length === 0) {
    console.error(
      `OK: ${mode === "prod" ? "production" : mode} compose config passes the ADR-023 checks (profiles: ${profiles.join(",") || "none"}).`,
    );
    return 0;
  }
  for (const problem of problems) console.error(`FAIL ${problem}`);
  return 1;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main();
}
