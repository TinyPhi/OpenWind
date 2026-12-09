import { zValidator } from "../../../lib/validator.js";
import { z } from "zod";
import { requireAuth, requireRole } from "@platform/auth";
import { and, eq } from "drizzle-orm";
import { withTenantContext, workflowStates } from "@platform/db";
import { updateWorkflowState } from "@platform/workflow-engine";
import { factory } from "../factory.js";
import { handleWorkflowError } from "../../../lib/handle-workflow-error.js";
import { toWorkflowCaller } from "../../../lib/workflow-caller.js";
import { auditStateChanges } from "../../../lib/audit-definition-edits.js";

const UpdateStateSchema = z.object({
  name: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[a-z_][a-z0-9_]*$/, "must be snake_case")
    .optional(),
  label: z.string().min(1).max(200).optional(),
  color: z.string().optional(),
  isTerminal: z.boolean().optional(),
  slaHours: z.number().int().positive().nullable().optional(),
  sortOrder: z.number().int().min(0).optional(),
});

export const updateStateHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin", "agent", "user"),
  zValidator("json", UpdateStateSchema),
  async (c) => {
    const workflowId = c.req.param("id") ?? "";
    const stateId = c.req.param("stateId") ?? "";
    const input = c.req.valid("json");
    const auth = c.get("auth");
    const { tenantId } = auth;
    try {
      const state = await withTenantContext(tenantId, async (tx) => {
        const [before] = await tx
          .select({
            id: workflowStates.id,
            name: workflowStates.name,
            label: workflowStates.label,
            color: workflowStates.color,
            isTerminal: workflowStates.isTerminal,
            slaHours: workflowStates.slaHours,
            sortOrder: workflowStates.sortOrder,
          })
          .from(workflowStates)
          .where(
            and(
              eq(workflowStates.id, stateId),
              eq(workflowStates.workflowId, workflowId),
              eq(workflowStates.tenantId, tenantId),
            ),
          )
          .limit(1);
        const updated = await updateWorkflowState(
          tx,
          tenantId,
          workflowId,
          stateId,
          toWorkflowCaller(auth),
          input,
        );
        if (before) {
          await auditStateChanges(tx, {
            tenantId,
            actorId: auth.userId,
            workflowId,
            changes: [{ before, after: updated }],
          });
        }
        return updated;
      });
      return c.json({ data: state });
    } catch (err) {
      return handleWorkflowError(c, err);
    }
  },
);
