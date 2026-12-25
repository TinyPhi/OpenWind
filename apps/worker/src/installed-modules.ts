/** A module slug, the same rule as SLUG_RE in apps/api's module-service.ts. */
const SLUG_RE = /^[a-z0-9-]+$/;

/**
 * The module slugs in a tenant config's `installed_modules`. A hand-edited list can hold other
 * values; they are not modules, so they are left out, as the API does (#1547).
 */
export function installedModuleSlugs(
  config: Record<string, unknown>,
): string[] {
  const list: unknown = config["installed_modules"];
  if (!Array.isArray(list)) return [];
  return list.filter(
    (entry): entry is string =>
      typeof entry === "string" && SLUG_RE.test(entry),
  );
}
