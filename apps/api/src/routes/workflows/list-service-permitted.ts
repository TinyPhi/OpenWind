import { requireAuth, requireRole } from "@platform/auth";
import { withTenantContext } from "@platform/db";
import { listServicePermittedTransitions } from "@platform/workflow-engine";
import { factory } from "./factory.js";

/**
 * GET /workflows/service-permitted-transitions — integration contract R17 /
 * transition-outcomes R6 (#1607).
 *
 * Admin-only, tenant-scoped list of every transition flagged `servicePermitted`
 * plus every transition whose flag was cleared when a deciding outcome was saved
 * (with when and by whom).
 */
export const listServicePermittedTransitionsHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  async (c) => {
    const { tenantId } = c.get("auth");
    const items = await withTenantContext(tenantId, (tx) =>
      listServicePermittedTransitions(tx, tenantId),
    );
    return c.json({ data: items });
  },
);
