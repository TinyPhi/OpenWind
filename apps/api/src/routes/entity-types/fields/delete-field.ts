import { requireAuth, requireRole } from "@platform/auth";
import { withTenantContext } from "@platform/db";
import { deleteEntityField, listEntityFields } from "@platform/entity-engine";
import { factory } from "../factory.js";
import { handleEntityError } from "../../../lib/handle-entity-error.js";
import { assertFieldWorkflowAccess } from "../../../lib/assert-field-workflow-access.js";
import { toWorkflowCaller } from "../../../lib/workflow-caller.js";
import { auditFieldRemoved } from "../../../lib/audit-definition-edits.js";

export const deleteEntityFieldHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin", "agent", "user"),
  async (c) => {
    const typeId = c.get("typeId");
    const fieldId = c.req.param("fieldId") ?? "";
    const auth = c.get("auth");
    const { tenantId } = auth;
    const caller = toWorkflowCaller(auth);

    try {
      await withTenantContext(tenantId, async (tx) => {
        await assertFieldWorkflowAccess(tx, tenantId, typeId, caller);
        const before = (await listEntityFields(tx, tenantId, typeId)).find(
          (f) => f.id === fieldId,
        );
        await deleteEntityField(tx, tenantId, typeId, fieldId);
        if (before) {
          await auditFieldRemoved(tx, {
            tenantId,
            actorId: auth.userId,
            entityTypeId: typeId,
            field: before,
          });
        }
      });
      return c.body(null, 204);
    } catch (err) {
      return handleEntityError(c, err);
    }
  },
);
