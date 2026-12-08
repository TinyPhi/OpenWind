import { requireAuth, requireRole } from "@platform/auth";
import { and, eq } from "drizzle-orm";
import { withTenantContext, workflowStates } from "@platform/db";
import { deleteWorkflowState } from "@platform/workflow-engine";
import { factory } from "../factory.js";
import { handleWorkflowError } from "../../../lib/handle-workflow-error.js";
import { toWorkflowCaller } from "../../../lib/workflow-caller.js";
import { auditStatesRemoved } from "../../../lib/audit-definition-edits.js";

export const deleteStateHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin", "agent", "user"),
  async (c) => {
    const workflowId = c.req.param("id") ?? "";
    const stateId = c.req.param("stateId") ?? "";
    const auth = c.get("auth");
    const { tenantId } = auth;
    try {
      await withTenantContext(tenantId, async (tx) => {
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
        await deleteWorkflowState(
          tx,
          tenantId,
          workflowId,
          stateId,
          toWorkflowCaller(auth),
        );
        if (before) {
          await auditStatesRemoved(tx, {
            tenantId,
            actorId: auth.userId,
            workflowId,
            states: [before],
          });
        }
      });
      return c.body(null, 204);
    } catch (err) {
      return handleWorkflowError(c, err);
    }
  },
);
