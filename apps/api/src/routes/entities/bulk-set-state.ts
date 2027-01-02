import { zValidator } from "../../lib/validator.js";
import { z } from "zod";
import { requireAuth, requireRole } from "@platform/auth";
import { withTenantContext } from "@platform/db";
import {
  bulkSetState,
  BULK_MAX_ITEMS,
  type StateChangeClassifier,
} from "@platform/entity-engine";
import {
  classifyStateChangeByTransitions,
  isTransitionOutcome,
} from "@platform/workflow-engine";
import { factory } from "./factory.js";
import { handleEntityError } from "../../lib/handle-entity-error.js";

const BulkSetStateSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.guid(),
        state: z.string().min(1).max(100),
      }),
    )
    .min(1)
    .max(BULK_MAX_ITEMS),
});

const classifyBulkStateChange: StateChangeClassifier = (
  transitionsBetween,
  targetIsTerminal,
) =>
  classifyStateChangeByTransitions(
    transitionsBetween.map((t) => ({
      outcome: t.outcome && isTransitionOutcome(t.outcome) ? t.outcome : null,
    })),
    targetIsTerminal,
  );

export const bulkSetStateHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin", "agent"),
  zValidator("json", BulkSetStateSchema),
  async (c) => {
    const { tenantId, userId } = c.get("auth");
    const { items } = c.req.valid("json");

    try {
      const result = await withTenantContext(tenantId, (tx) =>
        bulkSetState(tx, tenantId, items, userId, classifyBulkStateChange),
      );
      return c.json({ data: result });
    } catch (err) {
      return handleEntityError(c, err);
    }
  },
);
