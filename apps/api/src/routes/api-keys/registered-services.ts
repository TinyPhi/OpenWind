import { z } from "zod";
import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { requireAuth, requireRole, requireIntrospection } from "@platform/auth";
import {
  withTenantContext,
  registeredServices,
  apiKeys,
  entityInstances,
  isUniqueViolation,
} from "@platform/db";
import { writeAuditEntry } from "@platform/audit";
import { zValidator } from "../../lib/validator.js";
import { factory } from "./factory.js";
import { lockSlugItemsForClaim } from "./slug-claim-cutoff.js";

const UpdateRegisteredServiceSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    contactEmail: z.string().trim().email().max(320).optional(),
    // Disable-only (#1508, D3/T3): no hard-delete route exists. A service can
    // be disabled immediately (revoking all of its keys on auth lookup) while
    // keeping its row and source_slug reserved.
    status: z.enum(["active", "disabled"]).optional(),
    // G-3 (#1473): re-enabling a disabled service brings its unrevoked,
    // unexpired keys back into use, so the caller must confirm it explicitly.
    confirmReactivateKeys: z.boolean().optional(),
    // Integration contract D3 / T3: set source_slug on an existing service that has none.
    // Strict subset of registered_services_source_slug_format CHECK (matches create.ts).
    sourceSlug: z
      .string()
      .trim()
      .regex(
        /^[a-z0-9](?:[a-z0-9]|-(?!-)){0,62}[a-z0-9]$|^[a-z0-9]$/,
        "sourceSlug must be 1-64 lowercase alphanumeric or single hyphen characters (no leading, trailing, or consecutive hyphens)",
      )
      .optional(),
  })
  .refine(
    (v) =>
      v.name !== undefined ||
      v.contactEmail !== undefined ||
      v.status !== undefined ||
      v.sourceSlug !== undefined,
    {
      message:
        "At least one of name, contactEmail, status, or sourceSlug is required",
    },
  );

// keyCount stays exact; the list is capped so the 409 body stays small.
const REACTIVATION_KEY_LIST_LIMIT = 50;

// A malformed id would reach Postgres as a uuid cast and fail with 22P02 (a 500).
const ServiceIdParamSchema = z.object({ id: z.guid() });

const TransferSlugSchema = z.object({
  // The same check as the :id param, so a service id is accepted or refused alike in both places.
  targetServiceId: z.guid(),
});

function refuseApiKeyCaller(userId: string): boolean {
  return userId.startsWith("apikey:");
}

export const listRegisteredServicesHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  requireIntrospection(),
  async (c) => {
    const { tenantId, userId } = c.get("auth");
    // G-3 (#1524): refuse API key callers from listing services and their
    // contact_email addresses — a signed-in human admin is required.
    if (refuseApiKeyCaller(userId)) {
      return c.json(
        {
          error: "FORBIDDEN",
          message:
            "API keys cannot list registered services; a signed-in person is required.",
        },
        403,
      );
    }
    const rows = await withTenantContext(tenantId, (tx) =>
      tx
        .select({
          id: registeredServices.id,
          name: registeredServices.name,
          sourceSlug: registeredServices.sourceSlug,
          sourceSlugTransferredAt: registeredServices.sourceSlugTransferredAt,
          ignoredSourceUpdatesCount:
            registeredServices.ignoredSourceUpdatesCount,
          revisionConflictCount: registeredServices.revisionConflictCount,
          lastSourceUpdateAt: registeredServices.lastSourceUpdateAt,
          contactEmail: registeredServices.contactEmail,
          status: registeredServices.status,
          createdBy: registeredServices.createdBy,
          createdAt: registeredServices.createdAt,
          updatedAt: registeredServices.updatedAt,
        })
        .from(registeredServices)
        .where(eq(registeredServices.tenantId, tenantId))
        .orderBy(desc(registeredServices.createdAt))
        .limit(200),
    );
    return c.json({ data: rows });
  },
);

export const updateRegisteredServiceHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  requireIntrospection(),
  zValidator("param", ServiceIdParamSchema),
  zValidator("json", UpdateRegisteredServiceSchema),
  async (c) => {
    const { id } = c.req.valid("param");
    const { tenantId, userId } = c.get("auth");
    if (refuseApiKeyCaller(userId)) {
      return c.json(
        {
          error: "FORBIDDEN",
          message:
            "API keys cannot modify registered services; a signed-in person is required.",
        },
        403,
      );
    }
    const input = c.req.valid("json");

    const result = await withTenantContext(tenantId, async (tx) => {
      // Before the registered_services lock (see lockSlugItemsForClaim's lock order).
      const claim =
        input.sourceSlug !== undefined
          ? await lockSlugItemsForClaim(tx, tenantId, input.sourceSlug)
          : null;
      const [existing] = await tx
        .select({
          id: registeredServices.id,
          name: registeredServices.name,
          sourceSlug: registeredServices.sourceSlug,
          contactEmail: registeredServices.contactEmail,
          status: registeredServices.status,
        })
        .from(registeredServices)
        .where(
          and(
            eq(registeredServices.id, id),
            eq(registeredServices.tenantId, tenantId),
          ),
        )
        .for("update")
        .limit(1);

      if (!existing) return { error: "not_found" as const };

      if (input.sourceSlug !== undefined && existing.sourceSlug !== null) {
        return { error: "slug_already_set" as const };
      }

      const reactivating =
        input.status === "active" && existing.status === "disabled";
      let reactivatedKeyCount: number | undefined;
      if (reactivating) {
        const liveKeys = and(
          eq(apiKeys.tenantId, tenantId),
          eq(apiKeys.serviceId, id),
          isNull(apiKeys.revokedAt),
          or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, sql`now()`)),
        );
        const [row] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(apiKeys)
          .where(liveKeys);
        reactivatedKeyCount = row?.count ?? 0;
        if (reactivatedKeyCount > 0 && input.confirmReactivateKeys !== true) {
          const keys = await tx
            .select({
              id: apiKeys.id,
              name: apiKeys.name,
              lastUsedAt: apiKeys.lastUsedAt,
            })
            .from(apiKeys)
            .where(liveKeys)
            .orderBy(sql`${apiKeys.lastUsedAt} desc nulls last`)
            .limit(REACTIVATION_KEY_LIST_LIMIT);
          return {
            error: "confirmation_required" as const,
            keyCount: reactivatedKeyCount,
            keys,
          };
        }
      }

      let updated;
      try {
        [updated] = await tx
          .update(registeredServices)
          .set({
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.contactEmail !== undefined
              ? { contactEmail: input.contactEmail }
              : {}),
            ...(input.status !== undefined ? { status: input.status } : {}),
            ...(input.sourceSlug !== undefined
              ? {
                  sourceSlug: input.sourceSlug,
                  ...(claim?.cutoff
                    ? { sourceSlugTransferredAt: claim.cutoff }
                    : {}),
                }
              : {}),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(registeredServices.id, id),
              eq(registeredServices.tenantId, tenantId),
            ),
          )
          .returning({
            id: registeredServices.id,
            name: registeredServices.name,
            sourceSlug: registeredServices.sourceSlug,
            sourceSlugTransferredAt: registeredServices.sourceSlugTransferredAt,
            contactEmail: registeredServices.contactEmail,
            status: registeredServices.status,
            createdBy: registeredServices.createdBy,
            createdAt: registeredServices.createdAt,
            updatedAt: registeredServices.updatedAt,
          });
      } catch (err) {
        if (
          isUniqueViolation(
            err,
            "registered_services_tenant_name_active_unique",
          )
        ) {
          return { error: "name_in_use" as const };
        }
        if (
          isUniqueViolation(
            err,
            "registered_services_tenant_source_slug_unique",
          )
        ) {
          return { error: "slug_taken" as const };
        }
        throw err;
      }
      if (!updated) return { error: "not_found" as const };

      await writeAuditEntry(tx, {
        tenantId,
        actorId: userId,
        actorType: "user",
        resourceType: "registered_service",
        resourceId: updated.id,
        action: "updated",
        beforeSnapshot: {
          name: existing.name,
          sourceSlug: existing.sourceSlug,
          contactEmail: existing.contactEmail,
          status: existing.status,
        },
        afterSnapshot: {
          name: updated.name,
          sourceSlug: updated.sourceSlug,
          contactEmail: updated.contactEmail,
          status: updated.status,
        },
        ...(reactivatedKeyCount !== undefined
          ? { metadata: { reactivatedKeyCount } }
          : {}),
      });

      return { updated, reactivatedKeyCount };
    });

    if ("error" in result) {
      if (result.error === "confirmation_required") {
        return c.json(
          {
            error: "REACTIVATION_CONFIRMATION_REQUIRED",
            message: `Re-enabling this service brings ${result.keyCount} unrevoked API key(s) back into use. Revoke any compromised key first, then resend with confirmReactivateKeys: true.`,
            keyCount: result.keyCount,
            keys: result.keys,
          },
          409,
        );
      }
      if (result.error === "slug_already_set") {
        return c.json(
          {
            error: "SOURCE_SLUG_ALREADY_SET",
            message:
              "This service already has a sourceSlug. Use transfer-slug or release-slug instead.",
          },
          409,
        );
      }
      if (result.error === "slug_taken") {
        return c.json(
          {
            error: "SOURCE_SLUG_TAKEN",
            message: `sourceSlug "${input.sourceSlug ?? ""}" is already registered in this tenant`,
          },
          409,
        );
      }
      if (result.error === "name_in_use") {
        return c.json(
          {
            error: "SERVICE_NAME_IN_USE",
            message: `A service named "${input.name ?? ""}" is already active for this tenant`,
          },
          409,
        );
      }
      return c.json(
        {
          error: "NOT_FOUND",
          message: "Registered service not found for this tenant",
        },
        404,
      );
    }

    return c.json({
      data: {
        ...result.updated,
        ...(result.reactivatedKeyCount !== undefined
          ? { reactivatedKeyCount: result.reactivatedKeyCount }
          : {}),
      },
    });
  },
);

/**
 * POST /api-keys/services/:id/transfer-slug
 *
 * Atomically transfers a source_slug from a source service to an active
 * successor service in the same tenant (integration contract D3, R2):
 *   - disables the source service if not already disabled
 *   - clears the source service's source_slug
 *   - assigns that source_slug to the successor
 *   - writes audit entries for both rows
 */
export const transferRegisteredServiceSlugHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  requireIntrospection(),
  zValidator("param", ServiceIdParamSchema),
  zValidator("json", TransferSlugSchema),
  async (c) => {
    const { id: sourceId } = c.req.valid("param");
    const { tenantId, userId } = c.get("auth");
    if (refuseApiKeyCaller(userId)) {
      return c.json(
        {
          error: "FORBIDDEN",
          message:
            "API keys cannot transfer service source slugs; a signed-in person is required.",
        },
        403,
      );
    }
    const { targetServiceId } = c.req.valid("json");
    if (targetServiceId === sourceId) {
      return c.json(
        {
          error: "VALIDATION_ERROR",
          message: "Target service must differ from source service",
        },
        422,
      );
    }

    const [firstId, secondId] =
      sourceId < targetServiceId
        ? [sourceId, targetServiceId]
        : [targetServiceId, sourceId];

    let result;
    try {
      result = await withTenantContext(tenantId, async (tx) => {
        // The slug's work items are locked before the registered_services rows (see
        // lockSlugItemsForClaim's lock order), so read the slug unlocked first and check
        // below that the locked row still holds it.
        const [unlockedSource] = await tx
          .select({ sourceSlug: registeredServices.sourceSlug })
          .from(registeredServices)
          .where(
            and(
              eq(registeredServices.id, sourceId),
              eq(registeredServices.tenantId, tenantId),
            ),
          )
          .limit(1);
        const claim = unlockedSource?.sourceSlug
          ? await lockSlugItemsForClaim(
              tx,
              tenantId,
              unlockedSource.sourceSlug,
              { alwaysStampCutoff: true },
            )
          : null;

        // Lock both rows in deterministic id order so concurrent A->B and B->A
        // transfers can never deadlock.
        const [first] = await tx
          .select({
            id: registeredServices.id,
            name: registeredServices.name,
            sourceSlug: registeredServices.sourceSlug,
            status: registeredServices.status,
          })
          .from(registeredServices)
          .where(
            and(
              eq(registeredServices.id, firstId),
              eq(registeredServices.tenantId, tenantId),
            ),
          )
          .for("update")
          .limit(1);
        const [second] = await tx
          .select({
            id: registeredServices.id,
            name: registeredServices.name,
            sourceSlug: registeredServices.sourceSlug,
            status: registeredServices.status,
          })
          .from(registeredServices)
          .where(
            and(
              eq(registeredServices.id, secondId),
              eq(registeredServices.tenantId, tenantId),
            ),
          )
          .for("update")
          .limit(1);

        const source = firstId === sourceId ? first : second;
        const target = firstId === sourceId ? second : first;
        if (!source || !target) return { error: "not_found" as const };

        if (
          !source.sourceSlug ||
          !claim?.cutoff ||
          source.sourceSlug !== unlockedSource?.sourceSlug
        ) {
          return { error: "source_slug_missing" as const };
        }
        if (target.sourceSlug) {
          return { error: "target_has_slug" as const };
        }
        if (target.status !== "active") {
          return { error: "target_disabled" as const };
        }

        const now = new Date();
        const slug = source.sourceSlug;

        // Clear source first so the unique index on (tenant_id, source_slug)
        // never sees both rows holding the same slug simultaneously.
        const [updatedSource] = await tx
          .update(registeredServices)
          .set({
            sourceSlug: null,
            status: "disabled",
            updatedAt: now,
          })
          .where(
            and(
              eq(registeredServices.id, source.id),
              eq(registeredServices.tenantId, tenantId),
            ),
          )
          .returning({
            id: registeredServices.id,
            name: registeredServices.name,
            sourceSlug: registeredServices.sourceSlug,
            status: registeredServices.status,
          });

        let updatedTarget;
        try {
          [updatedTarget] = await tx
            .update(registeredServices)
            .set({
              sourceSlug: slug,
              sourceSlugTransferredAt: claim.cutoff,
              updatedAt: now,
            })
            .where(
              and(
                eq(registeredServices.id, target.id),
                eq(registeredServices.tenantId, tenantId),
              ),
            )
            .returning({
              id: registeredServices.id,
              name: registeredServices.name,
              sourceSlug: registeredServices.sourceSlug,
              status: registeredServices.status,
            });
        } catch (err) {
          if (
            isUniqueViolation(
              err,
              "registered_services_tenant_source_slug_unique",
            )
          ) {
            return { error: "target_has_slug" as const };
          }
          throw err;
        }

        await writeAuditEntry(tx, {
          tenantId,
          actorId: userId,
          actorType: "user",
          resourceType: "registered_service",
          resourceId: source.id,
          action: "updated",
          beforeSnapshot: { sourceSlug: slug, status: source.status },
          afterSnapshot: { sourceSlug: null, status: "disabled" },
          metadata: { transferredSlugTo: target.id },
        });
        await writeAuditEntry(tx, {
          tenantId,
          actorId: userId,
          actorType: "user",
          resourceType: "registered_service",
          resourceId: target.id,
          action: "updated",
          beforeSnapshot: { sourceSlug: null, status: target.status },
          afterSnapshot: { sourceSlug: slug, status: target.status },
          metadata: { transferredSlugFrom: source.id },
        });

        return {
          source: updatedSource,
          target: updatedTarget,
          sourceSlug: slug,
        };
      });
    } catch (err) {
      const code =
        (err as { code?: string; cause?: { code?: string } } | null)?.code ??
        (err as { cause?: { code?: string } } | null)?.cause?.code;
      if (code === "40P01") {
        return c.json(
          {
            error: "TRANSFER_CONFLICT",
            message: "Concurrent slug transfer detected; please retry",
          },
          409,
        );
      }
      throw err;
    }

    if ("error" in result) {
      if (result.error === "source_slug_missing") {
        return c.json(
          {
            error: "SOURCE_SLUG_MISSING",
            message: "Source service has no sourceSlug to transfer",
          },
          422,
        );
      }
      if (result.error === "target_has_slug") {
        return c.json(
          {
            error: "SOURCE_SLUG_IN_USE",
            message: "Target service already owns a sourceSlug",
          },
          409,
        );
      }
      if (result.error === "target_disabled") {
        return c.json(
          {
            error: "SERVICE_DISABLED",
            message: "Cannot transfer a sourceSlug to a disabled service",
          },
          422,
        );
      }
      return c.json(
        {
          error: "NOT_FOUND",
          message: "Registered service not found for this tenant",
        },
        404,
      );
    }

    return c.json({
      data: {
        ...result,
        note: "Source service has been disabled; its existing API keys stop authenticating immediately.",
      },
    });
  },
);

/**
 * POST /api-keys/services/:id/release-slug
 *
 * Releases a service's source_slug ONLY when none of its work items is open
 * (integration contract D3, R2). Human admin only; refuses apikey: callers.
 */
export const releaseRegisteredServiceSlugHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  requireIntrospection(),
  zValidator("param", ServiceIdParamSchema),
  async (c) => {
    const { id } = c.req.valid("param");
    const { tenantId, userId } = c.get("auth");
    if (refuseApiKeyCaller(userId)) {
      return c.json(
        {
          error: "FORBIDDEN",
          message:
            "API keys cannot release service source slugs; a signed-in person is required.",
        },
        403,
      );
    }

    const result = await withTenantContext(tenantId, async (tx) => {
      const [service] = await tx
        .select({
          id: registeredServices.id,
          name: registeredServices.name,
          sourceSlug: registeredServices.sourceSlug,
          status: registeredServices.status,
        })
        .from(registeredServices)
        .where(
          and(
            eq(registeredServices.id, id),
            eq(registeredServices.tenantId, tenantId),
          ),
        )
        .for("update")
        .limit(1);

      if (!service) return { error: "not_found" as const };
      if (!service.sourceSlug) return { error: "slug_missing" as const };

      const [openItem] = await tx
        .select({ id: entityInstances.id })
        .from(entityInstances)
        .where(
          and(
            eq(entityInstances.tenantId, tenantId),
            eq(entityInstances.sourceSystem, service.sourceSlug),
            isNull(entityInstances.closedAt),
            isNull(entityInstances.deletedAt),
          ),
        )
        .limit(1);

      if (openItem) {
        return { error: "has_open_items" as const };
      }

      const [updated] = await tx
        .update(registeredServices)
        .set({
          sourceSlug: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(registeredServices.id, id),
            eq(registeredServices.tenantId, tenantId),
          ),
        )
        .returning({
          id: registeredServices.id,
          name: registeredServices.name,
          sourceSlug: registeredServices.sourceSlug,
          sourceSlugTransferredAt: registeredServices.sourceSlugTransferredAt,
          status: registeredServices.status,
        });

      await writeAuditEntry(tx, {
        tenantId,
        actorId: userId,
        actorType: "user",
        resourceType: "registered_service",
        resourceId: id,
        action: "updated",
        beforeSnapshot: { sourceSlug: service.sourceSlug },
        afterSnapshot: { sourceSlug: null },
        metadata: { releasedSlug: service.sourceSlug },
      });

      return { updated, releasedSlug: service.sourceSlug };
    });

    if ("error" in result) {
      if (result.error === "slug_missing") {
        return c.json(
          {
            error: "SOURCE_SLUG_MISSING",
            message: "Service has no sourceSlug to release",
          },
          422,
        );
      }
      if (result.error === "has_open_items") {
        return c.json(
          {
            error: "SOURCE_SLUG_HAS_OPEN_ITEMS",
            message:
              "Cannot release sourceSlug while open work items exist for this source",
          },
          409,
        );
      }
      return c.json(
        {
          error: "NOT_FOUND",
          message: "Registered service not found for this tenant",
        },
        404,
      );
    }

    return c.json({ data: result });
  },
);
