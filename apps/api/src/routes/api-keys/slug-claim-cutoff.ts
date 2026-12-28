import { and, eq, sql, type SQL } from "drizzle-orm";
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
 * FOR SHARE on the slug's work items stops an item closing between this check and the
 * claim's commit: a close already in flight is waited for and seen, and a later one waits
 * for the claim. The cutoff is clock_timestamp(), taken after the locks, so it is later
 * than the closed_at of every close this saw. A close that waited on the lock keeps its
 * own transaction's start time as closed_at, which can fall before the cutoff; that item
 * is then read-only to the new holder, the fail-closed side.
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
  const items = await tx
    .select({ closedAt: entityInstances.closedAt })
    .from(entityInstances)
    .where(
      and(
        eq(entityInstances.tenantId, tenantId),
        eq(entityInstances.sourceSystem, sourceSlug),
      ),
    )
    .for("share");
  const hasClosedItems = items.some((item) => item.closedAt !== null);
  const stamp = hasClosedItems || options.alwaysStampCutoff === true;
  return { hasClosedItems, cutoff: stamp ? sql`clock_timestamp()` : null };
}
