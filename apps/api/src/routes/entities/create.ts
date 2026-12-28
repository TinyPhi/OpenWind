import { zValidator } from "../../lib/validator.js";
import { z } from "zod";
import { eq, and, isNull } from "drizzle-orm";
import { requireAuth, requireRole } from "@platform/auth";
import {
  tenantUsers,
  apiKeys,
  teams,
  db,
  withTenantContext,
} from "@platform/db";
import {
  createEntity,
  TicketSeveritySchema,
  DEFAULT_TICKET_SEVERITY,
} from "@platform/entity-engine";
import { factory } from "./factory.js";
import { handleEntityError } from "../../lib/handle-entity-error.js";
import { applyInternalSourceVisibility } from "../third-party/source-block.js";
import { listUserIdsWithRole } from "../../lib/zitadel-management.js";
import { ensureUserRefsKnown } from "../../lib/ensure-user-refs.js";
import { postRemarkComment } from "../../lib/post-remark-comment.js";
import { bindUploadedFiles } from "../../lib/bind-uploaded-files.js";
import { logger } from "@platform/logger";

const CreateEntitySchema = z
  .object({
    entityTypeId: z.guid(),
    fields: z.record(z.string(), z.unknown()),
    // Mandatory platform-wide invariant on every creation path (admin-ui here,
    // third-party/tickets.ts, third-party/children.ts) -- title and dueDate
    // are required on every ticket, on every workflow, no exceptions.
    // assignedTo/teamId: at most one. Neither leaves the ticket unassigned, which is
    // allowed -- it stays on its workflow's records list under the "Unassigned" filter
    // (docs/specs/mandatory-ticket-fields.md, owner decision 2026-10-19).
    assignedTo: z.string().min(1).optional(),
    // docs/specs/team-assign-oncall-fallback.md R1/R3 -- alternative to
    // assignedTo. Resolved asynchronously to an on-call user (or a fallback
    // tier) by the existing entity.created -> resolve_oncall automation
    // pipeline; never resolved synchronously in this request. Written into
    // fields.team_id below (the JSONB slot resolve-oncall.ts already reads),
    // not a new entity_instances column.
    // PR #659 review (Vijit), G6: was z.string().min(1) -- a non-UUID value
    // passed schema validation and only failed at the team lookup below,
    // surfacing as "Must be an existing team in this tenant" rather than a
    // structured invalid-format error. TemplateSchema uses z.guid() for the
    // same field.
    teamId: z.guid().optional(),
    dueDate: z.string().datetime(),
    remark: z.string().trim().min(1).max(4000),
    workflowId: z.guid().optional(),
    currentState: z.string().optional(),
    // docs/specs/ticket-severity-and-tags.md R1 — optional on the wire; the
    // handler below defaults to Medium when omitted. Never NULL once past
    // this route (§V).
    severity: TicketSeveritySchema.optional(),
    // docs/specs/hosted-ticket-create-handoff.md R7 / third-party-api-origin-
    // tagging.md R2 — set ONLY when this create request arrives via the hosted
    // handoff flow (apps/admin-ui/src/pages/customer/record-create.tsx, threaded
    // from callback.tsx's state). Absent entirely on every normal, direct in-app
    // creation — those are never origin-tagged, by design (spec §V). When
    // present it is NOT trusted at face value: it must resolve to a real,
    // active, non-revoked api_keys row below, or creation is rejected outright.
    appClientId: z.string().trim().min(1).optional(),
  })
  .superRefine((input, ctx) => {
    // At most one of assignedTo/teamId, enforced server-side regardless of client behavior
    // (§V — never trust the toggle UI alone).
    const hasAssignedTo = input.assignedTo !== undefined;
    const hasTeamId = input.teamId !== undefined;
    if (hasAssignedTo && hasTeamId) {
      // Both set — attribute to teamId (the field whose presence conflicts
      // with an otherwise-valid assignedTo), not the field that's actually
      // fine on its own (/review finding, 2026-09-21).
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Set at most one of assignedTo or teamId",
        path: ["teamId"],
      });
    }
  });

/**
 * docs/specs/hosted-ticket-create-handoff.md R7 — the handoff URL's
 * appClientId param must resolve to a real, active, non-revoked api_keys row
 * before a ticket created through that flow can be tagged with it. Runs on
 * the bare `db` client (not withTenantContext) for the same reason
 * create.ts's own Client-ID uniqueness check does (see that file's comment):
 * a Zitadel Client ID identifies one external application, not one tenant's
 * registration of it, and the caller doesn't know the resolved tenant yet at
 * this point in the flow.
 */
// PR #556 review (PrabhuVijit) — must filter by tenantId. Unlike
// resolveOriginOidcClientId (which looks up the authenticating key's own,
// already-trusted client id), the caller supplies this appClientId directly
// in the request body with no prior proof it belongs to their tenant.
// Without this filter, a Tenant A caller who knows Tenant B's oidcClientId
// could pass validation and tag their own ticket with Tenant B's
// application name (false attribution across tenants).
async function isValidActiveAppClientId(
  tenantId: string,
  oidcClientId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(
      and(
        eq(apiKeys.tenantId, tenantId),
        eq(apiKeys.oidcClientId, oidcClientId),
        eq(apiKeys.oidcClientIdActive, true),
        isNull(apiKeys.revokedAt),
      ),
    )
    .limit(1);
  return !!row;
}

export const createEntityHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin", "agent", "user"),
  zValidator("json", CreateEntitySchema),
  async (c) => {
    const { tenantId, userId, orgId, roles } = c.get("auth");
    const input = c.req.valid("json");

    // assignedTo must resolve to a real tenant member holding the "user" role —
    // the same pool GET /platform/users exposes. Role membership is Zitadel-side
    // (tenant_users has no role column), scoped by orgId, so this also rejects a
    // cross-tenant user id (they simply won't appear in this org's role set).
    // Fail closed (no orgId → reject) rather than silently skipping the check.
    // Only runs when assignedTo was set -- CreateEntitySchema's superRefine
    // guarantees it's the mutually-exclusive alternative to teamId, not that
    // it's always present (docs/specs/team-assign-oncall-fallback.md R1).
    if (input.assignedTo !== undefined) {
      const usersWithRole = orgId
        ? await listUserIdsWithRole(orgId, "user")
        : new Set<string>();
      if (!usersWithRole.has(input.assignedTo)) {
        return c.json(
          {
            error: "VALIDATION_ERROR",
            message: "Validation failed",
            fields: {
              assignedTo:
                "Must be an existing tenant member with the 'user' role",
            },
          },
          422,
        );
      }
    }

    // docs/specs/team-assign-oncall-fallback.md R1 — teamId must resolve to a
    // real team in the caller's own tenant. resolve_oncall's own schedule
    // lookup is already tenant-scoped and would silently no-op (fail open to
    // the workflow-admin fallback) on a bogus/cross-tenant id, so this isn't
    // closing a cross-tenant leak -- it's failing fast with a clear 422
    // instead of creating a ticket that's silently unresolvable.
    if (input.teamId !== undefined) {
      const [team] = await withTenantContext(tenantId, (tx) =>
        tx
          .select({ id: teams.id })
          .from(teams)
          .where(
            and(
              eq(teams.id, input.teamId as string),
              eq(teams.tenantId, tenantId),
              isNull(teams.deletedAt),
            ),
          )
          .limit(1),
      );
      if (!team) {
        return c.json(
          {
            error: "VALIDATION_ERROR",
            message: "Validation failed",
            fields: {
              teamId: "Must be an existing team in this tenant",
            },
          },
          422,
        );
      }
    }

    // docs/specs/hosted-ticket-create-handoff.md R7 — reject outright, never
    // silently create untagged, when the caller sent an appClientId that
    // doesn't resolve. Checked before any other work so a bad handoff
    // identity can't leave a partially-processed side effect behind.
    if (input.appClientId !== undefined) {
      const valid = await isValidActiveAppClientId(tenantId, input.appClientId);
      if (!valid) {
        return c.json(
          {
            error: "VALIDATION_ERROR",
            message: "Validation failed",
            fields: {
              appClientId:
                "Does not resolve to a real, active, registered application",
            },
          },
          422,
        );
      }
    }

    try {
      const [dbUser] = await withTenantContext(tenantId, (tx) =>
        tx
          .select({
            displayName: tenantUsers.displayName,
            email: tenantUsers.email,
          })
          .from(tenantUsers)
          .where(
            and(
              eq(tenantUsers.userId, userId),
              eq(tenantUsers.tenantId, tenantId),
            ),
          )
          .limit(1),
      );
      const actorName =
        dbUser?.displayName && dbUser.displayName !== userId
          ? dbUser.displayName
          : dbUser?.email && dbUser.email !== userId
            ? dbUser.email
            : null;

      // Upsert tenant_users for any user_ref field referencing a genuine
      // org member who hasn't logged into this app yet - otherwise
      // createEntity's own validateUserRefs (tenant_users-only) wrongly
      // rejects them. Runs before the create transaction opens so the
      // Zitadel lookup never holds a database connection, and commits
      // first so createEntity's validation sees the inserted rows.
      await ensureUserRefsKnown(
        tenantId,
        input.entityTypeId,
        input.fields,
        orgId,
      );

      const instance = await withTenantContext(tenantId, async (tx) => {
        // createEntity stores teamId in fields.team_id (docs/specs/team-assign-oncall-fallback.md
        // R1/§I), the slot resolve_oncall reads, even when the type defines no team_id field.
        const { appClientId, ...createInput } = input;
        const created = await createEntity(tx, tenantId, {
          ...createInput,
          enforceInitialState: true,
          severity: createInput.severity ?? DEFAULT_TICKET_SEVERITY,
          actorId: userId,
          actorName: actorName ?? undefined,
          createdBy: userId,
          // appClientId was already validated above (or is undefined, the
          // normal non-handoff case) — every third-party-origin-tagging.md
          // §V branch here is set together or not at all, matching the
          // migration 0091 DB CHECK.
          ...(appClientId
            ? {
                originMechanism: "handoff" as const,
                originOidcClientId: appClientId,
                originPerformerUserId: userId,
              }
            : {}),
        });
        // Link file/files custom-field values uploaded before this entity existed, in the same
        // transaction, so the record never exists without them (see bindUploadedFiles).
        await bindUploadedFiles(tx, {
          tenantId,
          userId,
          entityId: created.id,
          entityTypeId: created.entityTypeId,
          fields: input.fields,
        });
        return created;
      });

      // Best-effort, outside the create transaction (already committed by
      // this point) -- a failure here must never surface as a failed ticket
      // creation. See post-remark-comment.ts.
      const warnings: string[] = [];
      if (instance.workflowId) {
        try {
          await withTenantContext(tenantId, (tx) =>
            postRemarkComment(tx, {
              tenantId,
              instanceId: instance.id,
              workflowId: instance.workflowId as string,
              currentState: instance.currentState,
              actorId: userId,
              actorName: actorName ?? undefined,
              text: input.remark,
            }),
          );
        } catch (remarkErr) {
          logger.warn(
            { remarkErr, tenantId, instanceId: instance.id },
            "entity create: failed to post remark as first comment",
          );
          warnings.push("remark_comment_failed");
        }
      }

      const visible = applyInternalSourceVisibility(instance, roles);
      return c.json(
        warnings.length > 0 ? { data: visible, warnings } : { data: visible },
        201,
      );
    } catch (err) {
      return handleEntityError(c, err);
    }
  },
);
