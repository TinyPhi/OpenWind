import { requireAuth, requireRole, requireIntrospection } from "@platform/auth";
import { withTenantContext, apiKeys } from "@platform/db";
import { writeAuditEntry } from "@platform/audit";
import { and, eq, isNull } from "drizzle-orm";
import { zValidator } from "../../lib/validator.js";
import { factory } from "./factory.js";
import { ApiKeyIdParamSchema } from "./id-param.js";

export const deleteApiKeyHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  requireIntrospection(),
  zValidator("param", ApiKeyIdParamSchema),
  async (c) => {
    const { id } = c.req.valid("param");
    const { tenantId, userId } = c.get("auth");

    // ADR-008 Decision #4: soft-revoke instead of a hard delete, preserving
    // the forensic record (last_used_at, that the key existed) an incident
    // investigation needs. The `isNull(revokedAt)` guard makes this idempotent
    // — an already-revoked key affects 0 rows here, same as one that never
    // existed or belongs to another tenant, so this returns 404 either way
    // rather than leaking "this key existed but was already revoked."
    const revoked = await withTenantContext(tenantId, async (tx) => {
      const rows = await tx
        .update(apiKeys)
        .set({ revokedAt: new Date(), revokedBy: userId })
        .where(
          and(
            eq(apiKeys.id, id),
            eq(apiKeys.tenantId, tenantId),
            isNull(apiKeys.revokedAt),
          ),
        )
        .returning({
          id: apiKeys.id,
          name: apiKeys.name,
          scopes: apiKeys.scopes,
        });

      const revokedRow = rows[0];
      if (revokedRow) {
        // beforeSnapshot records which key (name, scopes) was revoked -
        // without it an auditor can't tell without joining to the surviving
        // row, which soft-revoke (unlike the old hard delete) does leave.
        await writeAuditEntry(tx, {
          tenantId,
          actorId: userId,
          actorType: "user",
          resourceType: "api_key",
          resourceId: id,
          action: "deleted",
          beforeSnapshot: { name: revokedRow.name, scopes: revokedRow.scopes },
        });
      }

      return rows;
    });

    if (revoked.length === 0) {
      return c.json({ error: "NOT_FOUND", message: "API key not found" }, 404);
    }

    return c.body(null, 204);
  },
);
