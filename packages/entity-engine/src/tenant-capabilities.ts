import { eq } from "drizzle-orm";
import { tenantSettings, type DbOrTx } from "@platform/db";

/**
 * Whether this tenant may define a line-items field (ADR-026, ADR-030 Decision 7). Platform staff turn it
 * on per tenant; a tenant with no settings row is off. Read only when a line-items field is created, a
 * rare admin write, so no read path of a record pays for it.
 */
export async function isLineItemsEnabledForTenant(
  db: DbOrTx,
  tenantId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ enabled: tenantSettings.lineItemsEnabled })
    .from(tenantSettings)
    .where(eq(tenantSettings.tenantId, tenantId))
    .limit(1);
  return row?.enabled ?? false;
}
