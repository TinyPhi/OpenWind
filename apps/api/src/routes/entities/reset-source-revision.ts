import { z } from "zod";
import { and, eq, isNull } from "drizzle-orm";
import { requireAuth, requireRole, requireIntrospection } from "@platform/auth";
import { withTenantContext, entityInstances } from "@platform/db";
import { writeAuditEntry } from "@platform/audit";
import { zValidator } from "../../lib/validator.js";
import { factory } from "./factory.js";

const IdParamSchema = z.object({ id: z.guid() });

/**
 * POST /entities/:id/reset-source-revision
 *
 * Integration contract T5 (R5, V10): allows a signed-in human tenant admin to
 * reset a source-linked work item's stored source_revision back to 1 (the DB
 * CHECK floor in migration 0192) when a source sent a runaway revision value.
 * Audited without logging raw externalRef or sourceUrl values.
 */
export const resetSourceRevisionHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  requireIntrospection(),
  zValidator("param", IdParamSchema),
  async (c) => {
    const { id } = c.req.valid("param");
    const { tenantId, userId } = c.get("auth");

    if (userId.startsWith("apikey:")) {
      return c.json(
        {
          error: "FORBIDDEN",
          message:
            "API keys cannot reset a work item's source revision; a signed-in admin is required.",
        },
        403,
      );
    }

    const result = await withTenantContext(tenantId, async (tx) => {
      const [instance] = await tx
        .select({
          id: entityInstances.id,
          sourceSystem: entityInstances.sourceSystem,
          sourceRevision: entityInstances.sourceRevision,
        })
        .from(entityInstances)
        .where(
          and(
            eq(entityInstances.id, id),
            eq(entityInstances.tenantId, tenantId),
            isNull(entityInstances.deletedAt),
          ),
        )
        .for("update")
        .limit(1);

      if (!instance) return { error: "not_found" as const };
      if (!instance.sourceSystem || instance.sourceRevision === null) {
        return { error: "no_source_block" as const };
      }

      const previousSourceRevision = instance.sourceRevision;
      const [updated] = await tx
        .update(entityInstances)
        .set({ sourceRevision: 1, updatedAt: new Date() })
        .where(
          and(
            eq(entityInstances.id, id),
            eq(entityInstances.tenantId, tenantId),
          ),
        )
        .returning({
          id: entityInstances.id,
          sourceSystem: entityInstances.sourceSystem,
          sourceRevision: entityInstances.sourceRevision,
        });

      await writeAuditEntry(tx, {
        tenantId,
        actorId: userId,
        actorType: "user",
        resourceType: "ticket",
        resourceId: id,
        action: "source.revision_reset",
        beforeSnapshot: {
          sourceSystem: instance.sourceSystem,
          sourceRevision: previousSourceRevision,
        },
        afterSnapshot: {
          sourceSystem: instance.sourceSystem,
          sourceRevision: 1,
        },
      });

      return { updated, previousSourceRevision };
    });

    if ("error" in result) {
      if (result.error === "no_source_block") {
        return c.json(
          {
            error: "VALIDATION_ERROR",
            message: "Work item has no source block",
          },
          422,
        );
      }
      return c.json({ error: "NOT_FOUND", message: "Record not found" }, 404);
    }

    return c.json({
      data: {
        id: result.updated?.id ?? id,
        sourceSystem: result.updated?.sourceSystem ?? null,
        previousSourceRevision: result.previousSourceRevision,
        sourceRevision: 1,
      },
    });
  },
);
