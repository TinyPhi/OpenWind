/**
 * GET /admin/third-party-access-logs — ADR-012 Phase F.
 *
 * Admin-only, tenant-scoped read over the existing admin_audit_log rows
 * written by every third-party route (Phases B-E). Adds application-name
 * resolution and outcome classification on top of the existing
 * `queryAuditLog` — no new query engine, no new write path.
 */
import { zValidator } from "../../lib/validator.js";
import { z } from "zod";
import { requireAuth, requireRole } from "@platform/auth";
import { withTenantContext, apiKeys, registeredServices } from "@platform/db";
import {
  queryAuditLog,
  classifyOutcome,
  classifyRequestKind,
} from "@platform/audit";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { factory } from "./factory.js";

const AccessLogsQuerySchema = z.object({
  // Admin-UI API Keys card view — an "application" can span multiple key
  // rows (rotations), so its access-log filter needs to match any one of
  // several application (api key) ids, not just a single exact one. Accepts
  // either a single uuid (unchanged from before) or a comma-separated list.
  application: z
    .string()
    .transform((s) =>
      s
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.guid()).min(1))
    .optional(),
  // PR #489 review, F-02 -- a cleared form field submits "" not undefined;
  // .min(1) rejects it at the boundary instead of silently generating
  // WHERE acting_person_id = '' (zero rows, no explanation to the admin).
  personId: z.string().min(1).optional(),
  ticketId: z.guid().optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  outcome: z.enum(["allowed", "denied"]).optional(),
  // Read vs write is derived from the action name (classifyRequestKind), not
  // stored -- same "filter by the set of actions matching a derived
  // property" shape as `outcome` above.
  type: z.enum(["read", "write"]).optional(),
  cursor: z.guid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

function serviceRowKeyId(entry: {
  actorType: string;
  metadata: Record<string, unknown> | null;
}): string | undefined {
  if (entry.actorType !== "service") return undefined;
  const keyId = entry.metadata?.["apiKeyId"];
  return typeof keyId === "string" ? keyId : undefined;
}

export const getThirdPartyAccessLogsHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  zValidator("query", AccessLogsQuerySchema),
  async (c) => {
    const { tenantId } = c.get("auth");
    const q = c.req.valid("query");

    const result = await withTenantContext(tenantId, async (tx) => {
      // A service key's rows carry the service as actor_id (#1473), so a
      // filter on key ids also matches `service:<id>` for the services those
      // keys belong to.
      let actorIdFilter = q.application;
      if (q.application !== undefined) {
        const keyServices = await tx
          .select({ serviceId: apiKeys.serviceId })
          .from(apiKeys)
          .where(
            and(
              inArray(apiKeys.id, q.application),
              eq(apiKeys.tenantId, tenantId),
              isNotNull(apiKeys.serviceId),
            ),
          );
        actorIdFilter = [
          ...new Set([
            ...q.application,
            ...keyServices.map((k) => `service:${k.serviceId ?? ""}`),
          ]),
        ];
      }
      const logResult = await queryAuditLog(tx, {
        tenantId,
        actorType: ["api_key", "service"],
        actorId: actorIdFilter,
        actingPersonId: q.personId,
        // resourceType is only pinned to "ticket" when filtering by a
        // specific ticketId (so that id can't coincidentally match a
        // workflow/tenant/attachment resourceId under a different
        // resourceType) -- otherwise left unset, since Phase F follow-up's
        // read actions can carry resourceType 'workflow'/'tenant'/
        // 'attachment' and must still show up in the unfiltered list.
        resourceType: q.ticketId !== undefined ? "ticket" : undefined,
        resourceId: q.ticketId,
        outcome: q.outcome,
        requestKind: q.type,
        from: q.from !== undefined ? new Date(q.from) : undefined,
        to: q.to !== undefined ? new Date(q.to) : undefined,
        cursor: q.cursor,
        limit: q.limit,
      });

      // A pre-fix bug (see engine.ts's createEntity audit hook) once wrote a
      // person id into actor_id on some rows despite actor_type='api_key'.
      // Those legacy rows still exist and will never match a real
      // api_keys.id -- filtering to well-formed uuids before the query
      // avoids Postgres rejecting the whole statement with "invalid input
      // syntax for type uuid" on a non-uuid literal. Unmatched ids simply
      // resolve to "(unknown application)" below, same as any other miss.
      const UUID_RE =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const keyIds = [
        ...new Set(
          logResult.entries
            .filter((e) => e.actorType !== "service")
            .map((e) => e.actorId)
            .filter((id) => UUID_RE.test(id)),
        ),
      ];
      const serviceIds = [
        ...new Set(
          logResult.entries
            .filter((e) => e.actorType === "service")
            .map((e) =>
              e.actorId.startsWith("service:")
                ? e.actorId.slice("service:".length)
                : e.actorId,
            )
            .filter((id) => UUID_RE.test(id)),
        ),
      ];
      const applicationNames = new Map<string, string | null>();
      if (keyIds.length > 0) {
        // Explicit tenant filter (security.md rule 1) -- RLS already scopes
        // this via withTenantContext, but the explicit WHERE is the primary
        // guard and must not be dropped on the assumption RLS alone covers
        // it (keyIds is derived from already-tenant-scoped audit rows today,
        // but that's incidental to this query, not enforced by it).
        const keys = await tx
          .select({ id: apiKeys.id, applicationName: apiKeys.applicationName })
          .from(apiKeys)
          .where(
            and(inArray(apiKeys.id, keyIds), eq(apiKeys.tenantId, tenantId)),
          );
        for (const key of keys) {
          applicationNames.set(key.id, key.applicationName);
        }
      }
      if (serviceIds.length > 0) {
        const svcs = await tx
          .select({
            id: registeredServices.id,
            name: registeredServices.name,
          })
          .from(registeredServices)
          .where(
            and(
              inArray(registeredServices.id, serviceIds),
              eq(registeredServices.tenantId, tenantId),
            ),
          );
        for (const svc of svcs) {
          applicationNames.set(`service:${svc.id}`, svc.name);
          applicationNames.set(svc.id, svc.name);
        }
      }

      return { logResult, applicationNames };
    });

    const data = result.logResult.entries.map((entry) => ({
      id: entry.id,
      timestamp: entry.createdAt.toISOString(),
      applicationName: result.applicationNames.get(entry.actorId) ?? null,
      // A service row's actor is the service; the key that made the call
      // is in metadata.apiKeyId (#1473).
      applicationKeyId: serviceRowKeyId(entry) ?? entry.actorId,
      actingPersonId: entry.actingPersonId ?? null,
      // null for the Phase F follow-up's non-ticket resource types
      // ('workflow'/'tenant'/'attachment') -- resourceId is still that
      // row's own id, but it isn't a ticket, so it isn't exposed under a
      // field name that implies one.
      ticketId: entry.resourceType === "ticket" ? entry.resourceId : null,
      resourceType: entry.resourceType,
      resourceId: entry.resourceId,
      action: entry.action,
      outcome: classifyOutcome(entry.action),
      type: classifyRequestKind(entry.action),
    }));

    return c.json({ data, nextCursor: result.logResult.nextCursor });
  },
);
