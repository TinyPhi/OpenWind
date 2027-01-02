import { requireAuth, requireRole } from "@platform/auth";
import { withTenantContext } from "@platform/db";
import { deleteAutomationRule } from "@platform/automation-engine";
import { factory } from "./factory.js";
import { handleAutomationError } from "../../lib/handle-automation-error.js";

export const deleteAutomationRuleHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  async (c) => {
    const id = c.req.param("id") ?? "";
    const { tenantId, userId, roles, authMethod } = c.get("auth");
    try {
      await withTenantContext(tenantId, (tx) =>
        deleteAutomationRule(tx, tenantId, id, {
          actorId: userId,
          isAdmin: authMethod === "jwt" && roles.includes("admin"),
        }),
      );
      return new Response(null, { status: 204 });
    } catch (err) {
      return handleAutomationError(c, err);
    }
  },
);
