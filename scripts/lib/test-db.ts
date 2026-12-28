/**
 * The pure parts of `pnpm test:db`. The values mirror the `test` job in .github/workflows/ci.yml,
 * so a local run and CI see the same settings.
 */

/** Test-only passwords for containers that live for one run. */
export const PG_PASSWORD = "platform_test_password";
export const ANALYTICS_PASSWORD = "analytics_user_test_password";

/** What a child needs to find tools. Nothing else of the shell is passed on, so an exported .env cannot leak in. */
const PASS_THROUGH = [
  "PATH",
  "HOME",
  "USER",
  "SHELL",
  "TERM",
  "LANG",
  "TMPDIR",
  "FORCE_COLOR",
  "DOCKER_HOST",
  "DOCKER_CONTEXT",
  "PNPM_HOME",
  "COREPACK_HOME",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
];

export function testEnv(
  parent: Record<string, string | undefined>,
  pgPort: number,
  redisPort: number,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of PASS_THROUGH) {
    const value = parent[key];
    if (value !== undefined) env[key] = value;
  }
  const db = (user: string, password: string): string =>
    `postgresql://${user}:${password}@127.0.0.1:${pgPort}/platform_test`;
  return {
    ...env,
    DATABASE_URL: db("platform", PG_PASSWORD),
    DATABASE_MIGRATION_URL: db("platform", PG_PASSWORD),
    // Every name a tool reads must be set here. The migration runner prefers MIGRATION_DATABASE_URL
    // and fills any unset variable from .env.local, which points at the developer's own database.
    MIGRATION_DATABASE_URL: db("platform", PG_PASSWORD),
    DATABASE_DIRECT_URL: db("platform", PG_PASSWORD),
    // The config package and the migration runner would otherwise load .env.local themselves.
    OPENWIND_NO_ENV_FILE: "1",
    ANALYTICS_DATABASE_URL: db("analytics_user", ANALYTICS_PASSWORD),
    REDIS_URL: `redis://127.0.0.1:${redisPort}`,
    NODE_ENV: "test",
    APP_URL: "https://platform.example.com",
    OPENBAO_ADDR: "http://localhost:8200",
    OPENBAO_TRANSIT_KEY: "platform-test",
    OPENBAO_TOKEN: "dev-root-token",
    ANTHROPIC_API_KEY: "test_key_not_used_in_tests",
    S3_ENDPOINT: "http://localhost:9000",
    S3_BUCKET: "test-bucket",
    S3_ACCESS_KEY: "test",
    S3_SECRET_KEY: "test",
    ZITADEL_ISSUER: "http://localhost:8080",
    ZITADEL_AUDIENCE: "platform-api",
    NOVU_API_KEY: "test_key",
    NOVU_API_URL: "http://localhost:3010",
    // Set but empty: the migration runner reads .env.local and would otherwise install the key in it.
    REPORTING_BINDING_SECRET: "",
  };
}

/** Splits off `--keep`; the rest goes to `turbo run test`, with defaults the caller did not give. */
export function turboArgs(argv: string[]): { keep: boolean; args: string[] } {
  const keep = argv.includes("--keep");
  const rest = argv.filter((a) => a !== "--keep");
  const at = rest.indexOf("--");
  const own = at === -1 ? rest : rest.slice(0, at);
  const forwarded = at === -1 ? [] : rest.slice(at);
  const args = [...own];
  if (!own.some((a) => a.startsWith("--concurrency")))
    args.push("--concurrency=2");
  if (!own.includes("--continue")) args.push("--continue");
  // Turbo's strict mode passes a task only the variables turbo.json names. The environment here is
  // already built from nothing, so hand all of it on.
  args.push("--env-mode=loose");
  return { keep, args: [...args, ...forwarded] };
}

/** `docker port` prints lines such as `127.0.0.1:55001`. */
export function hostPort(output: string): number {
  const port = Number(output.trim().split("\n")[0]?.split(":").pop());
  if (!Number.isInteger(port) || port <= 0)
    throw new Error(`cannot read a port from "${output.trim()}"`);
  return port;
}
