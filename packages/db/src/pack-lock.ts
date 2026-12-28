import { sql } from "drizzle-orm";
import type { DbOrTx } from "./middleware.js";

/**
 * One lock per tenant for everything that writes a pack's rows: apply (solution and demo), owner
 * reassignment and user erasure (#1729). It is per tenant, not per pack, because a first apply has no
 * tenant_pack_versions row for erasure to find. Take it before the transaction's first write; it is
 * released at commit or rollback.
 */
export async function lockTenantPackWrites(
  tx: DbOrTx,
  tenantId: string,
): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`pack-writes:${tenantId}`}, 0))`,
  );
}
