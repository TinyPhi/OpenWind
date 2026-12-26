// The name of migration 0192's partial unique index (OPEN_SOURCE_REF_INDEX in @platform/db). It is
// repeated here, not imported, because many route tests mock @platform/db and the error handlers
// below run on every unexpected error; source-ref-violation.test.ts checks the two names agree.
export const OPEN_SOURCE_REF_INDEX_NAME =
  "entity_instances_open_source_ref_uidx";

/**
 * A write refused by the one-open-work-item-per-source-pair index (integration contract V3). Drizzle
 * puts the postgres-js error in .cause; a raw one carries code and constraint_name itself.
 */
export function isOpenSourceRefViolation(err: unknown): boolean {
  const pg = err instanceof Error && err.cause !== undefined ? err.cause : err;
  return (
    typeof pg === "object" &&
    pg !== null &&
    "code" in pg &&
    pg.code === "23505" &&
    "constraint_name" in pg &&
    pg.constraint_name === OPEN_SOURCE_REF_INDEX_NAME
  );
}
