import { inArray, eq, desc, sql, and } from "drizzle-orm";
import { z } from "zod";
import { apiKeys, registeredServices, withTenantContext } from "@platform/db";
import { getUserById } from "./zitadel-management.js";

// A service key has no OIDC client, so its row stores the service's own
// identity, `service:<registered service id>`, as both the client and the
// performer (#1558). Such an id names a registered service, never a Zitadel
// user or an api_keys client.
const SERVICE_PREFIX = "service:";
const ServiceIdSchema = z.guid();

function serviceIdOf(id: string | null): string | null {
  if (!id?.startsWith(SERVICE_PREFIX)) return null;
  const parsed = ServiceIdSchema.safeParse(id.slice(SERVICE_PREFIX.length));
  return parsed.success ? parsed.data : null;
}

function isServiceIdentity(id: string | null): boolean {
  return id?.startsWith(SERVICE_PREFIX) ?? false;
}

// Tenant-filtered and under withTenantContext, for the same reasons as
// lookupApplicationName below. Returns `service:<id>` -> name.
async function lookupServiceNames(
  tenantId: string,
  identities: readonly string[],
): Promise<Map<string, string>> {
  const ids = [
    ...new Set(
      identities.map(serviceIdOf).filter((id): id is string => id !== null),
    ),
  ];
  if (ids.length === 0) return new Map();
  const rows = await withTenantContext(tenantId, (tx) =>
    tx
      .select({ id: registeredServices.id, name: registeredServices.name })
      .from(registeredServices)
      .where(
        and(
          eq(registeredServices.tenantId, tenantId),
          inArray(registeredServices.id, ids),
        ),
      ),
  );
  return new Map(rows.map((r) => [`${SERVICE_PREFIX}${r.id}`, r.name]));
}

export type OriginDisplay = {
  mechanism: "api" | "handoff";
  appName: string;
  performerUserId: string;
  performerDisplayName: string;
} | null;

type OriginColumns = {
  originMechanism: string | null;
  originOidcClientId: string | null;
  originPerformerUserId: string | null;
};

/**
 * docs/specs/third-party-api-origin-tagging.md §C — resolves the live
 * (never frozen) application name for an origin-tagged row's
 * origin_oidc_client_id, by joining to whichever api_keys row is CURRENTLY
 * active for that client id. A rename after the ticket was created shows
 * the new name; a rotation (which carries oidcClientId forward unchanged,
 * see rotate.ts) keeps resolving to the same application throughout.
 *
 * Falls back to a placeholder name if every key sharing that client id has
 * since been revoked/deleted (an edge case, not the common path) rather
 * than throwing — a read endpoint must never 500 because of stale
 * provenance data on an old row.
 */
export async function resolveOriginDisplay(
  tenantId: string,
  row: OriginColumns,
): Promise<OriginDisplay> {
  if (!row.originMechanism || !row.originOidcClientId) return null;

  if (isServiceIdentity(row.originOidcClientId)) {
    const names = await lookupServiceNames(
      tenantId,
      [row.originOidcClientId, row.originPerformerUserId].filter(
        (id): id is string => id !== null,
      ),
    );
    const performerUserId = row.originPerformerUserId ?? "";
    return {
      // Same reasoning as the cast below: migration 0091 allows only these.
      mechanism: row.originMechanism as "api" | "handoff",
      appName: names.get(row.originOidcClientId) ?? "Unknown application",
      performerUserId,
      performerDisplayName: names.get(performerUserId) ?? performerUserId,
    };
  }

  const [appName, performerDisplayName] = await Promise.all([
    lookupApplicationName(tenantId, row.originOidcClientId),
    lookupPerformerDisplayName(row.originPerformerUserId),
  ]);
  return {
    // Drizzle infers this text() column as string | null; the null case was
    // already ruled out by the guard above. Migration 0091's CHECK
    // constraint guarantees only these two literals (or null) are ever
    // stored, so the type system can't infer it but the DB does enforce it.
    mechanism: row.originMechanism as "api" | "handoff",
    appName,
    performerUserId: row.originPerformerUserId ?? "",
    performerDisplayName,
  };
}

// Same last-resort single-user lookup list-workflow-events.ts falls back to
// for actorId names not found in a batch — getUserById is itself 5-minute
// cached (packages/auth/src/zitadel-management.ts), so per-row calls here
// are cheap on repeat views. Falls back to the raw id (never throws) so a
// deactivated/deleted Zitadel user never 500s a read endpoint.
async function lookupPerformerDisplayName(
  performerUserId: string | null,
): Promise<string> {
  if (!performerUserId) return "";
  // Never ask Zitadel about a service identity (#1558).
  if (isServiceIdentity(performerUserId)) return performerUserId;
  const user = await getUserById(performerUserId);
  if (!user) return performerUserId;
  const name = user.displayName !== user.userId ? user.displayName : null;
  return (name ?? user.loginName) || performerUserId;
}

// PR #556 review (PrabhuVijit) — filtered by tenantId, matching security.md
// rule 1's explicit-filter requirement. api_keys.oidcClientId is not
// guaranteed globally unique across tenants (each tenant mints its own
// Zitadel application), so an unfiltered lookup could resolve to a
// different tenant's application name if two tenants' client ids ever
// collided.
//
// Also routed through withTenantContext (not the bare `db` client) — api_keys
// has RLS gated on app.tenant_id, and requireAuth() always runs its own
// withTenantContext block first on every authenticated request, which
// "poisons" that backend connection's app.tenant_id GUC into the ''-then-NULL
// reset state (migration 0091's own rationale) for any later bare query
// reusing the same pooled connection. Without this, the explicit tenantId
// filter above never even matters — RLS silently returns zero rows first,
// so every lookup fell back to "Unknown application" regardless of tenant.
async function lookupApplicationName(
  tenantId: string,
  oidcClientId: string,
): Promise<string> {
  // Prefer the currently-active (non-revoked) row sharing this client id --
  // a rotation lineage can have several historical rows, and only the
  // active one reflects the application's current name (a rename updates
  // the active row, not its now-revoked predecessors). Falls back to the
  // most recently created row if every one has since been revoked (edge
  // case: the whole lineage was decommissioned but old tickets still
  // reference it).
  const [key] = await withTenantContext(tenantId, (tx) =>
    tx
      .select({ applicationName: apiKeys.applicationName })
      .from(apiKeys)
      .where(
        and(
          eq(apiKeys.tenantId, tenantId),
          eq(apiKeys.oidcClientId, oidcClientId),
        ),
      )
      .orderBy(sql`${apiKeys.revokedAt} IS NULL DESC`, desc(apiKeys.createdAt))
      .limit(1),
  );
  return key?.applicationName ?? "Unknown application";
}

/**
 * Batch variant for list endpoints — one query instead of N. Returns
 * oidcClientId -> live application name; callers combine each row's own
 * originMechanism/originPerformerUserId (already on the row) with a lookup
 * into this map, so no fragile composite key is needed.
 */
export async function batchLookupApplicationNames(
  tenantId: string,
  rows: OriginColumns[],
): Promise<Map<string, string>> {
  const clientIds = [
    ...new Set(
      rows
        .filter((r) => r.originMechanism && r.originOidcClientId)
        .map((r) => r.originOidcClientId as string),
    ),
  ];
  if (clientIds.length === 0) return new Map();

  // A service's identity names a registered service, not an api_keys client
  // (#1558); it maps to the service's name, which also serves as the
  // performer's name in toOriginDisplay.
  const serviceClientIds = clientIds.filter(isServiceIdentity);
  const keyClientIds = clientIds.filter((id) => !isServiceIdentity(id));
  const nameByClientId = await lookupServiceNames(tenantId, serviceClientIds);
  if (keyClientIds.length === 0) return nameByClientId;

  // Same active-row-first, most-recent-fallback ordering as
  // lookupApplicationName above — first-wins below only picks the "best"
  // row per client id because this order guarantees it arrives first.
  // PR #556 review (PrabhuVijit) — explicit tenantId filter, same reasoning
  // as lookupApplicationName's single-row version above. Also routed through
  // withTenantContext for the same RLS-poisoning reason documented there.
  const keys = await withTenantContext(tenantId, (tx) =>
    tx
      .select({
        oidcClientId: apiKeys.oidcClientId,
        applicationName: apiKeys.applicationName,
      })
      .from(apiKeys)
      .where(
        and(
          eq(apiKeys.tenantId, tenantId),
          inArray(apiKeys.oidcClientId, keyClientIds),
        ),
      )
      .orderBy(sql`${apiKeys.revokedAt} IS NULL DESC`, desc(apiKeys.createdAt)),
  );

  for (const k of keys) {
    if (!k.oidcClientId) continue;
    if (!nameByClientId.has(k.oidcClientId) && k.applicationName) {
      nameByClientId.set(k.oidcClientId, k.applicationName);
    }
  }
  return nameByClientId;
}

/**
 * Batch variant of lookupPerformerDisplayName for list endpoints — one
 * round of (cached) getUserById calls instead of one per row rendered.
 */
export async function batchLookupPerformerNames(
  rows: OriginColumns[],
): Promise<Map<string, string>> {
  const performerIds = [
    ...new Set(
      rows
        .filter((r) => r.originMechanism && r.originPerformerUserId)
        .map((r) => r.originPerformerUserId as string)
        // A service is named from batchLookupApplicationNames (#1558).
        .filter((id) => !isServiceIdentity(id)),
    ),
  ];
  if (performerIds.length === 0) return new Map();

  const nameByUserId = new Map<string, string>();
  await Promise.all(
    performerIds.map(async (uid) => {
      const name = await lookupPerformerDisplayName(uid);
      if (name) nameByUserId.set(uid, name);
    }),
  );
  return nameByUserId;
}

export function toOriginDisplay(
  row: OriginColumns,
  nameByClientId: Map<string, string>,
  performerNameByUserId: Map<string, string> = new Map(),
): OriginDisplay {
  if (!row.originMechanism || !row.originOidcClientId) return null;
  const performerUserId = row.originPerformerUserId ?? "";
  return {
    // Drizzle infers this text() column as string | null; the null case was
    // already ruled out by the guard above. Migration 0091's CHECK
    // constraint guarantees only these two literals (or null) are ever
    // stored, so the type system can't infer it but the DB does enforce it.
    mechanism: row.originMechanism as "api" | "handoff",
    appName:
      nameByClientId.get(row.originOidcClientId) ?? "Unknown application",
    performerUserId,
    performerDisplayName:
      performerNameByUserId.get(performerUserId) ??
      // A service performer's name comes from the client map (#1558).
      (isServiceIdentity(performerUserId)
        ? nameByClientId.get(performerUserId)
        : undefined) ??
      performerUserId,
  };
}
