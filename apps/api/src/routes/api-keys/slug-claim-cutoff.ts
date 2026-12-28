import { and, eq, isNotNull, sql, type SQL } from "drizzle-orm";
import { entityInstances, type DbOrTx } from "@platform/db";

export type SlugClaimCutoff = {
  hasClosedItems: boolean;
  /** Value for `registered_services.source_slug_transferred_at`, or null for none. */
  cutoff: SQL | null;
};

/**
 * Integration contract D3 / R2: work items that closed before a service claims a source
 * slug stay read-only to it. Call this inside the claiming transaction, before the
 * registered_services row is written, for every way a slug changes hands (inline
 * registration, PATCH, transfer).
 *
 * Only an open item can still close, so only open items are locked: FOR SHARE on the
 * slug's open items stops one closing between this check and the claim's commit. A close
 * already in flight is waited for; its row then no longer matches `closed_at IS NULL`, and
 * the EXISTS that runs next (a new snapshot under READ COMMITTED) sees it closed. Items
 * already closed are only checked, not locked. The cutoff is clock_timestamp(), taken
 * after the locks, so it is later than the closed_at of every close this saw. A close that
 * waited on the lock keeps its own transaction's start time as closed_at, which can fall
 * before the cutoff; that item is then read-only to the new holder, the fail-closed side.
 *
 * Lock order: call this before locking any registered_services row. The owning service's
 * source updates lock a work item and then its registered_services row, so the reverse
 * order could deadlock a transfer.
 */
export async function lockSlugItemsForClaim(
  tx: DbOrTx,
  tenantId: string,
  sourceSlug: string,
  options: { alwaysStampCutoff?: boolean } = {},
): Promise<SlugClaimCutoff> {
  // Counted in the database, so no row of the slug is loaded into memory.
  await tx.execute(sql`
    SELECT count(*) FROM (
      SELECT 1 FROM ${entityInstances}
       WHERE ${entityInstances.tenantId} = ${tenantId}
         AND ${entityInstances.sourceSystem} = ${sourceSlug}
         AND ${entityInstances.closedAt} IS NULL
         FOR SHARE
    ) AS locked_open_items
  `);
  const [closed] = await tx
    .select({ id: entityInstances.id })
    .from(entityInstances)
    .where(
      and(
        eq(entityInstances.tenantId, tenantId),
        eq(entityInstances.sourceSystem, sourceSlug),
        isNotNull(entityInstances.closedAt),
      ),
    )
    .limit(1);
  const hasClosedItems = closed !== undefined;
  const stamp = hasClosedItems || options.alwaysStampCutoff === true;
  return { hasClosedItems, cutoff: stamp ? sql`clock_timestamp()` : null };
}
