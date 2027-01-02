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
  if (!name.includes("@")) return name;
  return userId ? `Member ${userId.slice(-4)}` : "A member";
}

/**
 * Rebuilds every person in an org directory answer from the fields that may be shown, so a field
 * added to the node later stays hidden until someone lists it here. E-mail, title and department
 * stay as empty strings for the clients that read them.
 */
export function namesOnly<T>(value: T): T {
  if (Array.isArray(value)) return value.map(namesOnly) as T;
  if (typeof value !== "object" || value === null) return value;
  const source = value as Record<string, unknown>;
  const userId = source["userId"];
  if (typeof userId === "string") {
    const name = source["name"];
    return {
      userId,
      parentId: source["parentId"],
      name: typeof name === "string" ? safeMemberName(name, userId) : "",
      isRoot: source["isRoot"],
      title: "",
      department: "",
      email: "",
    } as T;
  }
  return Object.fromEntries(
    Object.entries(source).map(([key, entry]) => [key, namesOnly(entry)]),
  ) as T;
}

/**
 * For names resolved on read (record history, who raised a record), which fall back to a login
 * name or an address. The setting is only read when one of them looks like an address.
 */
export async function memberNameFilter(
  auth: AuthContext,
  names: readonly unknown[],
): Promise<(name: string, userId: string) => string> {
  const hidden =
    names.some((n) => typeof n === "string" && n.includes("@")) &&
    (await hidesMemberDetails(auth));
  return hidden ? safeMemberName : (name) => name;
}

/** The same, for a userId -> name map built by a route. Changes it in place. */
export async function maskMemberNames(
  auth: AuthContext,
  names: Map<string, string>,
): Promise<void> {
  const safeName = await memberNameFilter(auth, [...names.values()]);
  for (const [userId, name] of names) names.set(userId, safeName(name, userId));
}

/**
 * Metadata keys on `workflow_events` that non-staff (`!admin && !agent`) viewers
 * may receive from the history/events API (#1833, fail-closed allowlist).
 * Any key omitted here — including `performedByEmail`, `performedByUserId`,
 * `actingPersonId`, `apiKeyId`, `mentionIdentifiers`, and future fields — is
 * stripped automatically for non-staff callers.
 * (`performedByName` is only populated when `performedByMatched` is true for a
 * matched org-directory member; unmatched requests set `performedByEmail` only.)
 */
export const NON_STAFF_EVENT_METADATA_KEYS: ReadonlySet<string> = new Set([
  "type",
  "text",
  "fileIds",
  "mentions",
  "actorName",
  "changed",
  "targetUserId",
  "level",
  "severity",
  "tag",
  "fromSeverity",
  "toSeverity",
  "linkType",
  "targetInstanceId",
  "targetTitle",
  "fileId",
  "fileName",
  "filename",
  "performedByMatched",
  "performedByName",
  "override",
  "reason",
  "source",
]);

/**
 * Filters `workflow_events.metadata` to `NON_STAFF_EVENT_METADATA_KEYS` when
 * the caller is not staff (`admin` or `agent`), failing closed so unmatched
 * third-party emails (`performedByEmail`) and any future internal/PII keys are
 * never exposed to customer viewers over the history/events API (#1833).
 */
export function stripPerformedByEmailForNonStaff(
  roles: readonly string[],
  metadata: Record<string, unknown>,
): Record<string, unknown> {
  if (roles.includes("admin") || roles.includes("agent")) return metadata;
  const keys = Object.keys(metadata);
  if (keys.every((k) => NON_STAFF_EVENT_METADATA_KEYS.has(k))) {
    return metadata;
  }
  const filtered: Record<string, unknown> = {};
  for (const k of keys) {
    if (NON_STAFF_EVENT_METADATA_KEYS.has(k)) {
      filtered[k] = metadata[k];
    }
  }
  return filtered;
}
