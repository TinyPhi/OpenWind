import { zValidator } from "../../lib/validator.js";
import { z } from "zod";
import { requireAuth, requireRole } from "@platform/auth";
import { withTenantContext } from "@platform/db";
import {
  bulkCreateEntities,
  BULK_MAX_ITEMS,
  TicketSeveritySchema,
} from "@platform/entity-engine";
import { factory } from "./factory.js";
import { handleEntityError } from "../../lib/handle-entity-error.js";
import { applyInternalSourceVisibility } from "../third-party/source-block.js";
import { bindUploadedFiles } from "../../lib/bind-uploaded-files.js";

const BulkCreateSchema = z.object({
  items: z
    .array(
      z.object({
        entityTypeId: z.guid(),
        fields: z.record(z.string(), z.unknown()),
        assignedTo: z.string().optional(),
        workflowId: z.guid().optional(),
        // docs/specs/mandatory-ticket-fields.md R4: the rest of the four mandatory values.
        // Optional here while MANDATORY_FIELDS_MODE is "log"; the engine reports or rejects
        // an item missing them.
        teamId: z.guid().optional(),
        dueDate: z.string().datetime().optional(),
        remark: z.string().trim().min(1).max(4000).optional(),
        severity: TicketSeveritySchema.optional(),
      }),
    )
    .min(1)
    .max(BULK_MAX_ITEMS),
});

export const bulkCreateHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin", "agent"),
  zValidator("json", BulkCreateSchema),
  async (c) => {
    const { tenantId, userId, roles } = c.get("auth");
    const { items } = c.req.valid("json");

    try {
      const itemsWithCreator = items.map((item) => ({
        ...item,
        createdBy: userId,
      }));
      const result = await withTenantContext(tenantId, async (tx) => {
        const outcome = await bulkCreateEntities(
          tx,
          tenantId,
          itemsWithCreator,
        );
        // Same as a single create: a file uploaded before the record existed is bound to it in
        // the same transaction. `created` holds the rows of the items that passed validation, in
        // input order (the engine pairs rows with its audit metadata the same way), so the
        // rejected indexes are skipped to find each row's own fields.
        const rejected = new Set(outcome.errors.map((e) => e.index));
        const accepted = items.filter((_, index) => !rejected.has(index));
        for (const [position, row] of outcome.created.entries()) {
          await bindUploadedFiles(tx, {
            tenantId,
            userId,
            entityId: row.id,
            entityTypeId: row.entityTypeId,
            fields: accepted[position]?.fields,
          });
        }
        return outcome;
      });
      return c.json(
        {
          data: {
            ...result,
            created: result.created.map((row) =>
              applyInternalSourceVisibility(row, roles),
            ),
          },
        },
        201,
      );
    } catch (err) {
      return handleEntityError(c, err);
    }
  },
);
