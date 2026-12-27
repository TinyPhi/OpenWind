import { eq } from "drizzle-orm";
import type { AuthContext } from "@platform/auth";
import { tenantSettings, withTenantContext } from "@platform/db";

/** Whether this caller may see other members' details, or only their names (#1687). */
export async function hidesMemberDetails(auth: AuthContext): Promise<boolean> {
  if (auth.roles.includes("admin") || auth.roles.includes("agent"))
    return false;
  const [row] = await withTenantContext(auth.tenantId, (tx) =>
    tx
      .select({ visible: tenantSettings.memberDetailsVisible })
      .from(tenantSettings)
      .where(eq(tenantSettings.tenantId, auth.tenantId))
      .limit(1),
  );
  return row?.visible === false;
}

/** A name that is really an address is replaced: it would give away what is being hidden. */
export function safeMemberName(name: string, userId: string): string {
  return name.includes("@") ? `Member ${userId.slice(-4)}` : name;
}

/**
 * Blanks e-mail, title and department, and any name that is an address, at every depth of an org
 * directory answer. Ids, names and the shape of the tree stay.
 */
export function namesOnly<T>(value: T): T {
  if (Array.isArray(value)) return value.map(namesOnly) as T;
  if (typeof value !== "object" || value === null) return value;
  const source = value as Record<string, unknown>;
  const userId = typeof source["userId"] === "string" ? source["userId"] : "";
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(source)) {
    if (key === "email" || key === "title" || key === "department")
      out[key] = "";
    else if (key === "name" && typeof entry === "string")
      out[key] = safeMemberName(entry, userId);
    else out[key] = namesOnly(entry);
  }
  return out as T;
}
