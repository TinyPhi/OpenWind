import { requireAuth } from "@platform/auth";
import { withTenantContext, workflows, entityRelations } from "@platform/db";
import { and, eq, isNull, or } from "drizzle-orm";
import {
  getEntity,
  getParentId,
  countActiveChildren,
  RELATION_CHILD_OF,
} from "@platform/entity-engine";
import { factory } from "./factory.js";
import { handleEntityError } from "../../lib/handle-entity-error.js";
import { auditTicketAccessDenied } from "../../lib/audit-ticket-denial.js";
import { hasEntityAccess } from "../../lib/entity-access.js";
import { resolveOriginDisplay } from "../../lib/resolve-origin-display.js";
import { memberNameFilter } from "../../lib/member-details.js";
import { resolveTeamDisplayName } from "../../lib/resolve-team-display.js";
import { stripInternalFields } from "../../lib/strip-internal-fields.js";
import { applyInternalSourceVisibility } from "../third-party/source-block.js";

async function getAncestorDepth(
  db: Parameters<Parameters<typeof withTenantContext>[1]>[0],
  tenantId: string,
  instanceId: string,
): Promise<number> {
  let current = instanceId;
  let depth = 0;
  while (depth < 20) {
    const [parentRel] = await db
      .select({ toInstanceId: entityRelations.toInstanceId })
      .from(entityRelations)
      .where(
        and(
          eq(entityRelations.tenantId, tenantId),
          eq(entityRelations.fromInstanceId, current),
          eq(entityRelations.relationType, RELATION_CHILD_OF),
          isNull(entityRelations.deletedAt),
        ),
      )
      .limit(1);
    if (!parentRel) break;
    current = parentRel.toInstanceId;
    depth++;
  }
  return depth;
}

export const getEntityHandler = factory.createHandlers(
  requireAuth(),
  async (c) => {
    const id = c.req.param("id") ?? "";
    const { tenantId, userId, roles } = c.get("auth");

    try {
      const [instance, parentId, childCount, ancestorDepth] =
        await withTenantContext(tenantId, (tx) =>
          Promise.all([
            getEntity(tx, tenantId, id),
            getParentId(tx, tenantId, id),
            countActiveChildren(tx, tenantId, id),
            getAncestorDepth(tx, tenantId, id),
          ]),
        );

      const allowed = await withTenantContext(tenantId, (tx) =>
        hasEntityAccess(tx, tenantId, instance, userId, roles),
      );
      if (!allowed) {
        await auditTicketAccessDenied({
          tenantId,
          userId,
          instanceId: id,
          action: "ticket.view_denied",
        });
        return c.json({ error: "NOT_FOUND", message: "Record not found" }, 404);
      }

      let maxChildDepth = 0;
      if (instance.workflowId) {
        const [wf] = await withTenantContext(tenantId, (tx) =>
          tx
            .select({ maxChildDepth: workflows.maxChildDepth })
            .from(workflows)
            .where(
              and(
                eq(workflows.id, instance.workflowId ?? ""),
                or(
                  eq(workflows.tenantId, tenantId),
                  isNull(workflows.tenantId),
                ),
              ),
            )
            .limit(1),
        );
        maxChildDepth = wf?.maxChildDepth ?? 0;
      }

      const canAddChildren = maxChildDepth > 0 && ancestorDepth < maxChildDepth;

      // docs/specs/third-party-api-origin-tagging.md §C — resolves the live
      // application name for display (R1/R2/R4's ticket-detail tag), not
      // the raw oidc_client_id the record itself stores.
      const resolved = await resolveOriginDisplay(tenantId, instance);
      const safeName = await memberNameFilter(c.get("auth"), [
        resolved?.performerDisplayName,
      ]);
      const origin = resolved && {
        ...resolved,
        performerDisplayName: safeName(
          resolved.performerDisplayName,
          resolved.performerUserId,
        ),
      };
      // Resolves fields.team_id to the team's live name, same "resolve on
      // read" pattern as origin above — never a raw UUID on the page.
      const teamName = await resolveTeamDisplayName(tenantId, instance.fields);

      return c.json({
        data: {
          ...applyInternalSourceVisibility(instance, roles),
          // PR #659 review (Vijit), G1: __accessUsers (internal ACL
          // bookkeeping) was stripped from every third-party route but not
          // this first-party one -- any caller with read access, including
          // a "user"-role ticket creator, got the full grant-level map back.
          fields: stripInternalFields(instance.fields),
          parentId,
          childCount,
          canAddChildren,
          origin,
          teamName,
        },
      });
    } catch (err) {
      return handleEntityError(c, err);
    }
  },
);
