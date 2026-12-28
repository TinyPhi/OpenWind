/**
 * Whether to fill unset variables from `.env.local`. Never in production, where every setting comes
 * from the container environment (ADR-023 Decision 2), and not when a runner such as `pnpm test:db`
 * says its environment is complete: the file points at the developer's own services.
 */
export function readsEnvFile(env: Record<string, string | undefined>): boolean {
  return (
    env["NODE_ENV"] !== "production" && env["OPENWIND_NO_ENV_FILE"] !== "1"
  );
}
