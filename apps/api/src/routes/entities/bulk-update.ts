import { zValidator } from "../../lib/validator.js";
import { z } from "zod";
import { requireAuth, requireRole } from "@platform/auth";
import { withTenantContext } from "@platform/db";
import { bulkUpdateEntities, BULK_MAX_ITEMS } from "@platform/entity-engine";
import { factory } from "./factory.js";
import { handleEntityError } from "../../lib/handle-entity-error.js";
import { bindUploadedFiles } from "../../lib/bind-uploaded-files.js";
import { applyInternalSourceVisibility } from "../third-party/source-block.js";

const BulkUpdateSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.guid(),
        fields: z.record(z.string(), z.unknown()).optional(),
        assignedTo: z.string().nullable().optional(),
        // A ticket's due date can be changed, never removed (mandatory-ticket-fields R5).
        dueDate: z.string().datetime().optional(),
      }),
    )
    .min(1)
    .max(BULK_MAX_ITEMS),
});

export const bulkUpdateHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin", "agent"),
  zValidator("json", BulkUpdateSchema),
  async (c) => {
    const { tenantId, userId, roles } = c.get("auth");
    const { items } = c.req.valid("json");

    try {
      const updates = items.map(({ id, fields, assignedTo, dueDate }) => ({
        id,
        // Who did it, for the audit entry and the assignment notice, as on a single update.
        input: {
          fields,
          assignedTo,
          dueDate,
          actorId: userId,
          actorType: "user" as const,
        },
      }));
      const result = await withTenantContext(tenantId, async (tx) => {
        const outcome = await bulkUpdateEntities(tx, tenantId, updates);
        // Same as a single update: a file uploaded without an entityId is bound to the record it was
        // written into, in the same transaction, only for the items that were updated.
        const fieldsOf = new Map(items.map((i) => [i.id, i.fields]));
        for (const row of outcome.updated) {
          await bindUploadedFiles(tx, {
            tenantId,
            userId,
            entityId: row.id,
            entityTypeId: row.entityTypeId,
            fields: fieldsOf.get(row.id),
          });
        }
        return outcome;
      });
      return c.json({
        data: {
          ...result,
          updated: result.updated.map((row) =>
            applyInternalSourceVisibility(row, roles),
          ),
        },
      });
    } catch (err) {
      return handleEntityError(c, err);
    }
  },
);
