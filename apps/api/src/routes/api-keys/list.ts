import { zValidator } from "../../lib/validator.js";
import { z } from "zod";
import { requireAuth, requireRole, requireIntrospection } from "@platform/auth";
import { withTenantContext, apiKeys } from "@platform/db";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  isNotNull,
  isNull,
  lte,
  sql,
} from "drizzle-orm";
import { factory } from "./factory.js";

const ListApiKeysQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
  // ADR-012 Phase A (PR A5): opt-in only — every other caller keeps ADR-008
  // Decision #4's default (revoked keys excluded, since without that filter
  // they'd reappear here forever). The Key Management UI passes this
  // explicitly so it can show the full active/rotating/expired/revoked
  // lifecycle per spec R10, without changing the default for anyone else.
  includeRevoked: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  // Only keys that expire within this many days, soonest first: active (not revoked, not yet
  // expired) and not already being replaced, the same rule the expiry notices use (#1254). The
  // expiry banner asks for this instead of reading a page of keys and filtering in the browser,
  // which could miss the keys that expire first once a tenant has more than a page of them (#1311).
  expiringWithinDays: z.coerce.number().int().min(1).max(365).optional(),
});

export const listApiKeysHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  requireIntrospection(),
  zValidator("query", ListApiKeysQuerySchema),
  async (c) => {
    const { tenantId } = c.get("auth");
    const { limit, offset, includeRevoked, expiringWithinDays } =
      c.req.valid("query");
    const now = new Date();

    const rows = await withTenantContext(tenantId, (tx) =>
      tx
        .select({
          id: apiKeys.id,
          name: apiKeys.name,
          scopes: apiKeys.scopes,
          scopesFormat: apiKeys.scopesFormat,
          applicationName: apiKeys.applicationName,
          applicationDescription: apiKeys.applicationDescription,
          applicationContactEmail: apiKeys.applicationContactEmail,
          rotatedFrom: apiKeys.rotatedFrom,
          lastUsedAt: apiKeys.lastUsedAt,
          createdAt: apiKeys.createdAt,
          createdBy: apiKeys.createdBy,
          expiresAt: apiKeys.expiresAt,
          revokedAt: apiKeys.revokedAt,
        })
        .from(apiKeys)
        .where(
          expiringWithinDays !== undefined
            ? and(
                eq(apiKeys.tenantId, tenantId),
                isNull(apiKeys.revokedAt),
                isNotNull(apiKeys.expiresAt),
                gt(apiKeys.expiresAt, now),
                lte(
                  apiKeys.expiresAt,
                  new Date(now.getTime() + expiringWithinDays * 86_400_000),
                ),
                sql`NOT EXISTS (
                  SELECT 1 FROM api_keys successor
                  WHERE successor.tenant_id = ${tenantId}
                    AND successor.rotated_from = ${apiKeys.id}
                    AND successor.revoked_at IS NULL
                    AND (successor.expires_at IS NULL OR successor.expires_at > ${now.toISOString()}::timestamptz)
                )`,
              )
            : includeRevoked
              ? eq(apiKeys.tenantId, tenantId)
              : and(eq(apiKeys.tenantId, tenantId), isNull(apiKeys.revokedAt)),
        )
        .orderBy(
          expiringWithinDays !== undefined
            ? asc(apiKeys.expiresAt)
            : desc(apiKeys.createdAt),
        )
        .limit(limit)
        .offset(offset),
    );

    return c.json({ data: rows });
  },
);
