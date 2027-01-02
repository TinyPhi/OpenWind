import { sql } from "drizzle-orm";
import { db } from "./client.js";

/**
 * Whether any tenant has a connector, WhatsApp or event subscription secret saved (migration 0204). A yes or no
 * across all tenants, for the startup check of SECRETS_PROVIDER=none; it never says whose.
 */
export async function hasStoredCredentials(): Promise<boolean> {
  const [row] = await db.execute<{ stored: boolean }>(
    sql`SELECT public.stored_credentials_exist() AS stored`,
  );
  if (typeof row?.stored !== "boolean") {
    throw new Error("stored_credentials_exist() gave no answer");
  }
  return row.stored;
}
