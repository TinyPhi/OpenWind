import { and, eq, inArray } from "drizzle-orm";
import { requireAuth } from "@platform/auth";
import { tenantUsers, withTenantContext } from "@platform/db";
import { getEntity, EntityError } from "@platform/entity-engine";
import { getWorkflowEventLog } from "@platform/workflow-engine";
import { listOrgUsers, getUserById } from "../../lib/zitadel-management.js";
import { logger } from "@platform/logger";
import { factory } from "./factory.js";
import { handleEntityError } from "../../lib/handle-entity-error.js";
import { handleWorkflowError } from "../../lib/handle-workflow-error.js";
// Same hasEntityAccess gate get.ts/list-events.ts apply to this exact
// record — without it, any tenant member can read a ticket's full transition
// history (with resolved actor names) by guessing its ID. Must be the
// workflow-admin-aware hasEntityAccess (not the plain hasEntityReadAccess),
// or a workflow admin who can GET/PATCH the record gets locked out of its
// own transition history.
import { hasEntityAccess } from "../../lib/entity-access.js";
import {
  batchLookupApplicationNames,
  batchLookupPerformerNames,
  toOriginDisplay,
} from "../../lib/resolve-origin-display.js";
import {
  memberNameFilter,
  stripPerformedByEmailForNonStaff,
} from "../../lib/member-details.js";

function resolveDisplayName(
  userId: string,
  nameMap: Map<string, string>,
): string {
  return nameMap.get(userId) ?? userId.slice(0, 8) + "…";
}

export const listWorkflowEventsHandler = factory.createHandlers(
  requireAuth(),
  async (c) => {
    const id = c.req.param("id") ?? "";
    const { tenantId, userId, roles, orgId } = c.get("auth");

    try {
      const instance = await withTenantContext(tenantId, (tx) =>
        getEntity(tx, tenantId, id),
      );

      const allowed = await withTenantContext(tenantId, (tx) =>
        hasEntityAccess(tx, tenantId, instance, userId, roles),
      );
      if (!allowed) {
        return c.json({ error: "NOT_FOUND", message: "Record not found" }, 404);
      }

      const events = await withTenantContext(tenantId, (tx) =>
        getWorkflowEventLog(tx, tenantId, id),
      );

      // Collect all user IDs referenced in events (actors + assignedTo changes)
      const userIds = new Set<string>();
      for (const e of events) {
        if (e.actorId) userIds.add(e.actorId);
        const meta = e.metadata as {
          changed?: Record<string, { old: unknown; new: unknown }>;
          mentions?: string[];
        };
        const changed = meta.changed;
        const at = changed?.["assignedTo"];
        if (at?.old && typeof at.old === "string") userIds.add(at.old);
        if (at?.new && typeof at.new === "string") userIds.add(at.new);
        if (meta.mentions) for (const m of meta.mentions) userIds.add(m);
      }

      // Build name map: Zitadel is source of truth, tenant_users fills gaps
      // (Same merge logic as GET /users — cached in Zitadel management layer)
      const nameMap = new Map<string, string>();
      if (userIds.size > 0) {
        const [zitadelUsers, dbRows] = await Promise.all([
          orgId ? listOrgUsers(orgId) : Promise.resolve([]),
          withTenantContext(tenantId, (tx) =>
            tx
              .select({
                userId: tenantUsers.userId,
                displayName: tenantUsers.displayName,
                email: tenantUsers.email,
              })
              .from(tenantUsers)
              .where(
                and(
                  eq(tenantUsers.tenantId, tenantId),
                  inArray(tenantUsers.userId, [...userIds]),
                ),
              ),
          ),
        ]);

        const dbByUserId = new Map(dbRows.map((r) => [r.userId, r]));

        for (const u of zitadelUsers) {
          if (!userIds.has(u.userId)) continue;
          const dbRow = dbByUserId.get(u.userId);
          const dbDisplayName =
            dbRow?.displayName && dbRow.displayName !== u.userId
              ? dbRow.displayName
              : null;
          // Prefer DB display name, then Zitadel display name (if it's not just the userId),
          // then loginName (usually email), then raw email.
          const zitadelName = u.displayName !== u.userId ? u.displayName : null;
          const name = (dbDisplayName ?? zitadelName ?? u.loginName) || null;
          if (name) nameMap.set(u.userId, name);
        }

        // Fill any IDs not in Zitadel from DB (e.g. instance admin)
        for (const r of dbRows) {
          if (nameMap.has(r.userId)) continue;
          const realName =
            r.displayName && r.displayName !== r.userId ? r.displayName : null;
          const name = realName ?? r.email;
          if (name) nameMap.set(r.userId, name);
        }

        // Last resort: for any actor still unresolved (e.g. instance admin, cross-org user),
        // fetch them individually from Zitadel's GetUserByID endpoint.
        const stillMissing = [...userIds].filter((id) => !nameMap.has(id));
        if (stillMissing.length > 0) {
          await Promise.all(
            stillMissing.map(async (uid) => {
              const u = await getUserById(uid);
              if (!u) return;
              const zitadelName = u.displayName !== uid ? u.displayName : null;
              const name = (zitadelName ?? u.loginName) || null;
              if (name) nameMap.set(uid, name);
            }),
          );
        }
      }

      logger.info(
        { userCount: userIds.size, resolvedCount: nameMap.size },
        "history-enrich: nameMap built",
      );

      // docs/specs/third-party-api-origin-tagging.md §C — one batch lookup
      // for the whole event list, resolving live application names for
      // R3 (comment tag) / R5 (activity-timeline tag).
      const [originNameByClientId, originPerformerNameByUserId] =
        await Promise.all([
          batchLookupApplicationNames(tenantId, events),
          batchLookupPerformerNames(events),
        ]);

      // A resolved name can be a login or an address (#1687).
      const safeName = await memberNameFilter(c.get("auth"), [
        ...nameMap.values(),
        ...originPerformerNameByUserId.values(),
        ...events.map((e) => (e.metadata as { actorName?: unknown }).actorName),
      ]);
      for (const names of [nameMap, originPerformerNameByUserId])
        for (const [uid, name] of names) names.set(uid, safeName(name, uid));

      // Enrich events with resolved display names
      const enriched = events.map((e) => {
        // Prefer snapshot stored in metadata (immutable truth for new events),
        // but discard if it's just the raw userId (old bad data or no name available).
        const rawSnapshot = (e.metadata as { actorName?: string | null })
          .actorName;
        const snapshotName =
          rawSnapshot && rawSnapshot !== e.actorId ? rawSnapshot : null;
        const actorDisplayName =
          (snapshotName && safeName(snapshotName, e.actorId ?? "")) ??
          (e.actorId ? resolveDisplayName(e.actorId, nameMap) : null);

        const changed = (
          e.metadata as {
            changed?: Record<string, { old: unknown; new: unknown }>;
          }
        ).changed;
        let enrichedChanged: Record<string, unknown> | undefined = changed;
        if (changed?.["assignedTo"]) {
          const at = changed["assignedTo"];
          enrichedChanged = {
            ...changed,
            assignedTo: {
              ...(at as Record<string, unknown>),
              oldName:
                at.old && typeof at.old === "string"
                  ? resolveDisplayName(at.old, nameMap)
                  : null,
              newName:
                at.new && typeof at.new === "string"
                  ? resolveDisplayName(at.new, nameMap)
                  : null,
            },
          };
        }

        return {
          ...e,
          actorDisplayName,
          metadata: stripPerformedByEmailForNonStaff(roles, {
            ...e.metadata,
            changed: enrichedChanged,
            ...(rawSnapshot
              ? { actorName: safeName(rawSnapshot, e.actorId ?? "") }
              : {}),
          }),
          origin: toOriginDisplay(
            e,
            originNameByClientId,
            originPerformerNameByUserId,
          ),
        };
      });

      return c.json({ data: enriched });
    } catch (err) {
      if (err instanceof EntityError) {
        return handleEntityError(c, err);
      }
      return handleWorkflowError(c, err);
    }
  },
);
