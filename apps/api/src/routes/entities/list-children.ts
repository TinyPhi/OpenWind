import { zValidator } from "../../lib/validator.js";
import { z } from "zod";
import { requireAuth } from "@platform/auth";
import { withTenantContext } from "@platform/db";
import {
  getEntity,
  listChildInstances,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
} from "@platform/entity-engine";
import { factory } from "./factory.js";
import { handleEntityError } from "../../lib/handle-entity-error.js";
import { applyInternalSourceVisibility } from "../third-party/source-block.js";
import {
  batchLookupApplicationNames,
  batchLookupPerformerNames,
  toOriginDisplay,
} from "../../lib/resolve-origin-display.js";
// Uses the same hasEntityAccess gate get.ts applies to this exact parent
// record — not canUserReadInstance (which lacks createdBy/__accessUsers ACL
// checks) nor the plain hasEntityReadAccess (which leaves out workflow admins):
// both would be stricter than get.ts's own gate on the parent.
import { hasEntityAccess } from "../../lib/entity-access.js";
import { maskMemberNames } from "../../lib/member-details.js";

const ListChildrenQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_PAGE_SIZE)
    .default(DEFAULT_PAGE_SIZE),
});

export const listChildrenHandler = factory.createHandlers(
  requireAuth(),
  zValidator("query", ListChildrenQuerySchema),
  async (c) => {
    const parentId = c.req.param("id") ?? "";
    const query = c.req.valid("query");
    const { tenantId, userId, roles } = c.get("auth");

    try {
      const parent = await withTenantContext(tenantId, (tx) =>
        getEntity(tx, tenantId, parentId),
      );

      const allowed = await withTenantContext(tenantId, (tx) =>
        hasEntityAccess(tx, tenantId, parent, userId, roles),
      );
      if (!allowed) {
        return c.json({ error: "NOT_FOUND", message: "Record not found" }, 404);
      }

      const page = await withTenantContext(tenantId, (tx) =>
        listChildInstances(tx, tenantId, parentId, {
          ...(query.cursor !== undefined && { cursor: query.cursor }),
          limit: query.limit,
        }),
      );
      // docs/specs/third-party-api-origin-tagging.md R4 -- sub-tickets get
      // their own independent tag, same live-resolution as the parent list.
      const [nameByClientId, performerNameByUserId] = await Promise.all([
        batchLookupApplicationNames(tenantId, page.data),
        batchLookupPerformerNames(page.data),
      ]);
      await maskMemberNames(c.get("auth"), performerNameByUserId);
      const data = page.data.map((row) => ({
        ...applyInternalSourceVisibility(row, roles),
        origin: toOriginDisplay(row, nameByClientId, performerNameByUserId),
      }));

      return c.json({ data, nextCursor: page.nextCursor });
    } catch (err) {
      return handleEntityError(c, err);
    }
  },
);
