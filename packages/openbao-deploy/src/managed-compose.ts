import type { ComposeConfig, ComposeService } from "./check-prod-compose.js";

/*
 * The reviewed content of docker-compose.managed.yml. A render must match it exactly, so a new
 * setting, mount or option has to be added here as well, where a reviewer sees it.
 * Reviewer of record: @PrabhuVijit (#1799). Ask before changing what is pinned here.
 *
 *   "<NAME>"   ${NAME:?...}: Compose stops when it is not set
 *   null       passed through by name: optional, or checked by the start guard
 */
type Env = Record<string, string | null>;

interface Reviewed {
  env: Env;
  volumes?: string[];
  build?: { dockerfile: string; target?: string };
  image?: string;
  command?: string;
  entrypoint?: string;
  profiles?: string[];
}

const ZITADEL = "<ZITADEL_URL>";

const APP_ENV: Env = {
  NODE_ENV: "production",
  SECRETS_PROVIDER: "none",
  SUPERSET_DEPLOYMENT: "off",
  SKIP_AV_SCAN: "false",
  DATABASE_URL:
    "postgres://app_user:<APP_USER_PASSWORD>@pgbouncer:5432/platform",
  DATABASE_DIRECT_URL:
    "postgres://app_user:<APP_USER_PASSWORD>@postgres:5432/platform",
  REDIS_URL: "redis://redis:6379",
  REDIS_CACHE_URL: "redis://redis-cache:6379",
  FILES_STORAGE_PATH: "/data/files",
  APP_URL: "<APP_URL>",
  CORS_ORIGIN: "<APP_URL>",
  METRICS_TOKEN: "<METRICS_TOKEN>",
  ZITADEL_ISSUER: ZITADEL,
  ZITADEL_JWKS_URL: `${ZITADEL}/oauth/v2/keys`,
  ZITADEL_INTROSPECTION_URL: `${ZITADEL}/oauth/v2/introspect`,
  ZITADEL_AUDIENCE: null,
  ZITADEL_INTROSPECTION_CLIENT_ID: null,
  ZITADEL_INTROSPECTION_CLIENT_SECRET: null,
  ZITADEL_KEY_JSON: null,
  ZITADEL_PROVISIONING_KEY_JSON: null,
  NOTIFICATION_PROVIDER: null,
  NOVU_API_URL: null,
  NOVU_API_KEY: null,
  NOVU_WORKFLOW_ID: null,
  NOTIFICATION_SERVICE_URL: null,
  NOTIFICATION_ZITADEL_KEY_JSON: null,
  NOTIFICATION_ZITADEL_AUDIENCE: null,
  PLATFORM_ORG_ID: null,
  TRUST_PROXY: null,
  OPS_ALERT_EMAIL: null,
};

const FILES_MOUNT = "<FILES_STORAGE_PATH_HOST>:/data/files";
const INIT = "/docker-entrypoint-initdb.d";

const REVIEWED: Record<string, Reviewed> = {
  postgres: {
    image: "postgres:",
    entrypoint: "password-guard",
    command: "postgres ",
    env: {
      POSTGRES_USER: "platform",
      POSTGRES_DB: "platform",
      POSTGRES_INITDB_ARGS: "--data-checksums",
      POSTGRES_PASSWORD: "<POSTGRES_PASSWORD>",
      APP_USER_PASSWORD: "<APP_USER_PASSWORD>",
      MIGRATION_USER_PASSWORD: "<MIGRATION_USER_PASSWORD>",
    },
    volumes: [
      "postgres_data:/var/lib/postgresql/data",
      `docker/postgres/init/001_setup.sql:${INIT}/001_setup.sql`,
      `docker/postgres/managed/002_role_passwords.sql:${INIT}/002_role_passwords.sql`,
    ],
  },
  pgbouncer: {
    image: "edoburu/pgbouncer@",
    env: {
      DB_HOST: "postgres",
      DB_PORT: "5432",
      DB_NAME: "platform",
      DB_USER: "app_user",
      DB_PASSWORD: "<APP_USER_PASSWORD>",
      POOL_MODE: "transaction",
      MAX_CLIENT_CONN: "1000",
      DEFAULT_POOL_SIZE: "20",
      AUTH_TYPE: "scram-sha-256",
      SERVER_TLS_SSLMODE: "disable",
    },
  },
  redis: {
    image: "redis:",
    command: "redis-server ",
    env: {},
    volumes: ["redis_data:/data"],
  },
  "redis-cache": { image: "redis:", command: "redis-server ", env: {} },
  clamav: {
    image: "clamav/clamav@",
    env: {},
    volumes: ["clamav_data:/var/lib/clamav"],
  },
  "ow-backend": {
    build: { target: "runtime", dockerfile: "apps/api/Dockerfile" },
    entrypoint: "login-guard",
    command: "node dist/index.js",
    env: APP_ENV,
    volumes: [FILES_MOUNT],
  },
  "ow-worker": {
    build: { target: "runtime", dockerfile: "apps/worker/Dockerfile" },
    entrypoint: "login-guard",
    command: "node dist/index.js",
    env: { ...APP_ENV, CLAMAV_HOST: "clamav", CLAMAV_PORT: "3310" },
    volumes: [FILES_MOUNT],
  },
  "ow-frontend": {
    build: { dockerfile: "apps/admin-ui/Dockerfile" },
    entrypoint: "client-guard",
    env: {
      ZITADEL_URL: ZITADEL,
      ZITADEL_OIDC_CLIENT_ID: null,
      APP_URL: "<APP_URL>",
      VITE_IDLE_LOGOUT_ENABLED: null,
      VITE_IDLE_LOGOUT_TIMEOUT_MINUTES: null,
    },
  },
  bootstrap: {
    build: { dockerfile: "Dockerfile.bootstrap" },
    profiles: ["bootstrap"],
    env: {
      NODE_ENV: "production",
      RUNNING_IN_DOCKER: "true",
      DATABASE_URL:
        "postgres://app_user:<APP_USER_PASSWORD>@pgbouncer:5432/platform",
      MIGRATION_DATABASE_URL:
        "postgres://migration_user:<MIGRATION_USER_PASSWORD>@postgres:5432/platform",
      REDIS_URL: "redis://redis:6379",
      REPORTING_BINDING_SECRET: "<REPORTING_BINDING_SECRET>",
      ZITADEL_DEPLOYMENT: "external",
      ZITADEL_URL: ZITADEL,
      BOOTSTRAP_DEMO_USERS: "false",
      APP_URL: "<APP_URL>",
      ZITADEL_SETUP_PAT: null,
      ZITADEL_KEY_JSON: null,
      ZITADEL_AUDIENCE: null,
      ZITADEL_INTROSPECTION_CLIENT_ID: null,
      ZITADEL_INTROSPECTION_CLIENT_SECRET: null,
      NOVU_API_URL: null,
      NOVU_API_KEY: null,
      NOVU_WORKFLOW_ID: null,
      BOOTSTRAP_SECRETS_OUT: "/run/bootstrap-out/new-secrets.env",
    },
    volumes: ["<OPENWIND_BOOTSTRAP_OUT_DIR>:/run/bootstrap-out"],
  },
};

/** Every service docker-compose.managed.yml may have, and the settings each one gets. */
export const MANAGED_ENV: Record<string, readonly string[]> =
  Object.fromEntries(
    Object.entries(REVIEWED).map(([name, { env }]) => [name, Object.keys(env)]),
  );

const ZITADEL_NETWORK = "openwind_zitadel";
/** Volumes with names of their own, so the development stack cannot attach them. */
const DATA_VOLUMES = ["postgres_data", "redis_data", "clamav_data"];
// Anything else (env_file, network_mode, privileged, cap_add, secrets...) is refused by name.
const SERVICE_KEYS = new Set([
  "build",
  "command",
  "container_name",
  "depends_on",
  "dns",
  "entrypoint",
  "environment",
  "extra_hosts",
  "healthcheck",
  "image",
  "networks",
  "ports",
  "profiles",
  "restart",
  "volumes",
]);

/** Writes ${NAME:?message} as <NAME>. Every other form, such as a default, stays as it is and so never matches. */
const reviewedForm = (value: string): string =>
  value.replace(/\$\{([A-Z_]+):\?[^}]*\}/g, "<$1>");

function envEntries(service: ComposeService): Env {
  const env = service.environment ?? {};
  if (!Array.isArray(env)) {
    return Object.fromEntries(
      Object.entries(env).map(([k, v]) => [
        k,
        v === null || v === undefined ? null : reviewedForm(String(v)),
      ]),
    );
  }
  return Object.fromEntries(
    env.map((entry) => {
      const at = entry.indexOf("=");
      return at === -1
        ? [entry, null]
        : [entry.slice(0, at), reviewedForm(entry.slice(at + 1))];
    }),
  );
}

const words = (value: string[] | string | null | undefined): string =>
  [value ?? []].flat().join(" ").replace(/\s+/g, " ").trim();

function volumesMatch(service: ComposeService, reviewed: string[]): boolean {
  const mounts = (service.volumes ?? []).map(
    (v) =>
      `${reviewedForm(v.source ?? "").replace(/\\/g, "/")}:${v.target ?? ""}`,
  );
  return (
    mounts.length === reviewed.length &&
    reviewed.every((want) =>
      mounts.some(
        (have) =>
          have === want ||
          // Compose writes a path in the repository as an absolute one.
          (want.startsWith("docker/") && have.endsWith(`/${want}`)),
      ),
    )
  );
}

function serviceProblems(
  service: ComposeService,
  reviewed: Reviewed,
): string[] {
  const problems: string[] = [];
  const extra = Object.keys(service).filter((key) => !SERVICE_KEYS.has(key));
  if (extra.length > 0) {
    problems.push(`has options nobody reviewed: ${extra.join(", ")}`);
  }

  const networks = Array.isArray(service.networks)
    ? service.networks
    : Object.keys(service.networks ?? {});
  if (networks.includes(ZITADEL_NETWORK)) {
    problems.push(`joins ${ZITADEL_NETWORK}`);
  }

  const env = envEntries(service);
  for (const [key, wanted] of Object.entries(reviewed.env)) {
    if (!(key in env)) problems.push(`${key} is missing`);
    else if (env[key] !== wanted) {
      problems.push(`${key} is not the reviewed setting`);
    }
  }

  if (!volumesMatch(service, reviewed.volumes ?? [])) {
    problems.push("does not have exactly the reviewed mounts");
  }
  if (words(service.profiles) !== words(reviewed.profiles)) {
    problems.push("does not have the reviewed profiles");
  }

  if (
    service.build?.dockerfile !== reviewed.build?.dockerfile ||
    service.build?.target !== reviewed.build?.target ||
    !(service.image ?? "").startsWith(reviewed.image ?? "") ||
    (service.image && !reviewed.image)
  ) {
    problems.push("does not use its production image");
  }

  const command = words(service.command);
  const wanted = reviewed.command ?? "";
  // The options of Postgres and Redis come from docker-compose.yml; only the program is fixed here.
  const commandOk = wanted.endsWith(" ")
    ? command.startsWith(wanted) && !/password|requirepass/i.test(command)
    : command === wanted;
  if (!commandOk) problems.push("does not start with the reviewed command");
  const entrypoint = [service.entrypoint ?? []].flat();
  if (entrypoint.at(-1) !== reviewed.entrypoint) {
    problems.push("does not start with the reviewed entrypoint");
  }
  return problems;
}

/** The rules only docker-compose.managed.yml has. Names keys, never values. */
export function managedProblems(config: ComposeConfig): string[] {
  const services = config.services ?? {};
  const problems: string[] = [];
  if (config.networks && ZITADEL_NETWORK in config.networks) {
    problems.push(`networks: ${ZITADEL_NETWORK} is declared`);
  }
  for (const volume of DATA_VOLUMES) {
    if (config.volumes?.[volume]?.name !== `openwind-managed_${volume}`) {
      problems.push(`volumes: ${volume} does not have its own name`);
    }
  }
  for (const name of Object.keys(REVIEWED).filter((n) => !(n in services))) {
    problems.push(`${name}: missing`);
  }
  for (const [name, service] of Object.entries(services)) {
    const reviewed = REVIEWED[name];
    if (!reviewed) problems.push(`${name}: not part of this setup`);
    else {
      problems.push(
        ...serviceProblems(service, reviewed).map((p) => `${name}: ${p}`),
      );
    }
  }
  return problems;
}
