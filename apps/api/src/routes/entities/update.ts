import { zValidator } from "../../lib/validator.js";
import { z } from "zod";
import { eq, and } from "drizzle-orm";
import { requireAuth, requireRole } from "@platform/auth";
import { entityInstances, tenantUsers, withTenantContext } from "@platform/db";
import { MAX_EXPECTED_REVS, updateEntity } from "@platform/entity-engine";
import { getWorkflow, isWorkflowAdmin } from "@platform/workflow-engine";
import { factory } from "./factory.js";
import { handleEntityError } from "../../lib/handle-entity-error.js";
import { ensureUserRefsKnown } from "../../lib/ensure-user-refs.js";
import { bindUploadedFiles } from "../../lib/bind-uploaded-files.js";
import { applyInternalSourceVisibility } from "../third-party/source-block.js";

const UpdateEntitySchema = z.object({
  fields: z.record(z.string(), z.unknown()).optional(),
  // The revision each line-items table in `fields` was read at (ADR-026 Decision 7): required for a
  // table the request sets, ignored for any other field.
  expectedRevs: z
    .record(z.string(), z.number().int().min(0))
    .refine((revs) => Object.keys(revs).length <= MAX_EXPECTED_REVS, {
      message: `expectedRevs names too many fields (at most ${MAX_EXPECTED_REVS})`,
    })
    .optional(),
  // null unassigns; an unassigned ticket shows under the records list's "Unassigned" filter.
  assignedTo: z.string().nullable().optional(),
  // A ticket's due date can be changed, never removed (mandatory-ticket-fields R5).
  dueDate: z.string().datetime().optional(),
  currentState: z.string().optional(),
});

export const updateEntityHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin", "agent", "user"),
  zValidator("json", UpdateEntitySchema),
  async (c) => {
    const id = c.req.param("id") ?? "";
    const { tenantId, userId, roles, orgId } = c.get("auth");
    const input = c.req.valid("json");

    const isAdminOrAgent = roles.includes("admin") || roles.includes("agent");

    // Non-admin/agent users may only edit records they created, or where
    // they're an admin (creator/assigned_to) of the record's workflow — the
    // plain assignee is deliberately excluded (state/dueDate/assignedTo/fields
    // are all locked to admin+creator+workflow-admin; see docs/specs/due-date.md).
    if (!isAdminOrAgent) {
      const [row] = await withTenantContext(tenantId, (tx) =>
        tx
          .select({
            createdBy: entityInstances.createdBy,
            workflowId: entityInstances.workflowId,
          })
          .from(entityInstances)
          .where(
            and(
              eq(entityInstances.id, id),
              eq(entityInstances.tenantId, tenantId),
            ),
          )
          .limit(1),
      );

      const isCreator = row?.createdBy === userId;
      let isRecordWorkflowAdmin = false;
      if (row?.workflowId) {
        try {
          isRecordWorkflowAdmin = await withTenantContext(
            tenantId,
            async (tx) => {
              const workflow = await getWorkflow(
                tx,
                tenantId,
                row.workflowId as string,
                {
                  userId,
                  isGlobalAdmin: false,
                },
              );
              return isWorkflowAdmin(userId, workflow);
            },
          );
        } catch (err) {
          return handleEntityError(c, err);
        }
      }

      if (!isCreator && !isRecordWorkflowAdmin) {
        return c.json({ error: "NOT_FOUND", message: "Record not found" }, 404);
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
      // updateEntity's own validateUserRefs (tenant_users-only) wrongly
      // rejects them. Runs before the update transaction opens so the
      // Zitadel lookup never holds a database connection, and commits
      // first so updateEntity's validation sees the inserted rows.
      if (input.fields !== undefined) {
        const [existing] = await withTenantContext(tenantId, (tx) =>
          tx
            .select({ entityTypeId: entityInstances.entityTypeId })
            .from(entityInstances)
            .where(
              and(
                eq(entityInstances.id, id),
                eq(entityInstances.tenantId, tenantId),
              ),
            )
            .limit(1),
        );
        if (existing) {
          await ensureUserRefsKnown(
            tenantId,
            existing.entityTypeId,
            input.fields,
            orgId,
          );
        }
      }
      const instance = await withTenantContext(tenantId, async (tx) => {
        const updated = await updateEntity(tx, tenantId, id, {
          ...input,
          actorId: userId,
          actorType: "user",
          actorName: actorName ?? undefined,
        });
        // A file uploaded without an entityId is bound to this record in the same transaction, so it
        // fills a required file field (ADR-033 Decision 4: only a file bound to this record counts).
        await bindUploadedFiles(tx, {
          tenantId,
          userId,
          entityId: id,
          entityTypeId: updated.entityTypeId,
          fields: input.fields,
        });
        return updated;
      });
      return c.json({ data: applyInternalSourceVisibility(instance, roles) });
    } catch (err) {
      return handleEntityError(c, err);
    }
  },
);

export const updateEntityUserHandler = updateEntityHandler;
