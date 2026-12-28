import { zValidator } from "../../lib/validator.js";
import { z } from "zod";
import { requireAuth, requireRole } from "@platform/auth";
import { withTenantContext } from "@platform/db";
import { setEntityState } from "@platform/entity-engine";
import { factory } from "./factory.js";
import { handleEntityError } from "../../lib/handle-entity-error.js";
import { applyInternalSourceVisibility } from "../third-party/source-block.js";

const SetStateSchema = z.object({
  state: z.string().min(1).max(100),
});

export const setEntityStateHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin", "agent"),
  zValidator("json", SetStateSchema),
  async (c) => {
    const id = c.req.param("id") ?? "";
    const { tenantId, userId, roles } = c.get("auth");
    const { state } = c.req.valid("json");

    try {
      const instance = await withTenantContext(tenantId, (tx) =>
        setEntityState(tx, tenantId, id, state, userId),
      );
      return c.json({ data: applyInternalSourceVisibility(instance, roles) });
    } catch (err) {
      return handleEntityError(c, err);
    }
  },
);
