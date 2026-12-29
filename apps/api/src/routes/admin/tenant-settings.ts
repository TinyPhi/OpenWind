/**
 * Tenant settings routes — per-tenant organization configuration (#1158).
 *
 * GET   /admin/tenant-settings — read the tenant's settings (readable by authenticated tenant users)
 * PATCH /admin/tenant-settings — update the tenant's settings (admin only)
 */

import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireAuth, requireRole } from "@platform/auth";
import { tenantSettings, withTenantContext } from "@platform/db";
import { isValidTimezone } from "@platform/scheduler";
import { writeAuditEntry } from "@platform/audit";
import { logger } from "@platform/logger";
import { zValidator } from "../../lib/validator.js";
import { factory } from "./factory.js";

/** The runtime's own spelling of the zones it lists, by lower-case name. */
const ZONE_SPELLING = new Map(
  Intl.supportedValuesOf("timeZone").map((zone) => [zone.toLowerCase(), zone]),
);

/**
 * Canonicalize timezone casing without rewriting modern IANA zones to legacy aliases
 * (avoids ICU CLDR rewrites such as Asia/Kolkata -> Asia/Calcutta or Europe/Kyiv -> Europe/Kiev).
 * The spelling is looked up under the same name, so it never swaps one name for another. Names the
 * runtime does not list (it lists Asia/Calcutta, not Asia/Kolkata) get a capital on every word.
 */
export function canonicalizeTimezone(tz: string): string {
  const trimmed = tz.trim();
  if (trimmed.toUpperCase() === "UTC") return "UTC";
  const listed = ZONE_SPELLING.get(trimmed.toLowerCase());
  if (listed !== undefined) return listed;
  return trimmed
    .split("/")
    .map((seg) =>
      seg
        .split("_")
        .map((part) =>
          part
            ? part.charAt(0).toUpperCase() + part.slice(1).toLowerCase()
            : "",
        )
        .join("_"),
    )
    .join("/");
}

const TenantSettingsFieldsSchema = z.object({
  memberDetailsVisible: z.boolean().optional(),
  defaultTimezone: z
    .string()
    .trim()
    .max(64)
    .nullable()
    .refine(
      (tz) => {
        if (tz === null) return true;
        if (!isValidTimezone(tz)) return false;
        // Reject inverted Etc/GMT zones or legacy ambiguous zones
        if (tz.startsWith("Etc/GMT") || tz.includes(" ")) return false;
        return true;
      },
      {
        message: "Invalid or unsupported IANA timezone identifier",
      },
    )
    .optional(),
});

export const PatchTenantSettingsSchema = TenantSettingsFieldsSchema.refine(
  (body) =>
    body.defaultTimezone !== undefined ||
    body.memberDetailsVisible !== undefined,
  { message: "No setting to change" },
);

export const getTenantSettingsHandler = factory.createHandlers(
  requireAuth(),
  async (c) => {
    const { tenantId } = c.get("auth");
    try {
      const data = await withTenantContext(tenantId, async (tx) => {
        const [row] = await tx
          .select({
            defaultTimezone: tenantSettings.defaultTimezone,
            lineItemsEnabled: tenantSettings.lineItemsEnabled,
            memberDetailsVisible: tenantSettings.memberDetailsVisible,
          })
          .from(tenantSettings)
          .where(eq(tenantSettings.tenantId, tenantId))
          .limit(1);

        return {
          defaultTimezone: row?.defaultTimezone ?? null,
          memberDetailsVisible: row?.memberDetailsVisible ?? true,
          // Read-only here: only platform staff change a capability (PATCH /admin/tenants/:id/capabilities).
          capabilities: { lineItems: row?.lineItemsEnabled ?? false },
        };
      });

      return c.json({ data });
    } catch (err: unknown) {
      logger.error({ err, tenantId }, "getTenantSettings failed");
      return c.json(
        { error: "INTERNAL_ERROR", message: "Failed to load tenant settings" },
        500,
      );
    }
  },
);

export const updateTenantSettingsHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  zValidator("json", PatchTenantSettingsSchema),
  async (c) => {
    const { defaultTimezone, memberDetailsVisible } = c.req.valid("json");
    const { userId, tenantId } = c.get("auth");

    try {
      const data = await withTenantContext(tenantId, async (tx) => {
        // Read with row lock to prevent race conditions on concurrent saves (G4)
        const [before] = await tx
          .select({
            defaultTimezone: tenantSettings.defaultTimezone,
            memberDetailsVisible: tenantSettings.memberDetailsVisible,
          })
          .from(tenantSettings)
          .where(eq(tenantSettings.tenantId, tenantId))
          .for("update")
          .limit(1);

        // Canonicalize valid timezone identifiers (e.g. "asia/kolkata" -> canonical IANA zone) (G5)
        // Only the settings the request names are written; the others keep their value.
        const changes = {
          ...(defaultTimezone !== undefined
            ? {
                defaultTimezone: defaultTimezone
                  ? canonicalizeTimezone(defaultTimezone)
                  : null,
              }
            : {}),
          ...(memberDetailsVisible !== undefined
            ? { memberDetailsVisible }
            : {}),
          updatedAt: new Date(),
        };

        const [row] = await tx
          .insert(tenantSettings)
          .values({ tenantId, ...changes })
          .onConflictDoUpdate({
            target: tenantSettings.tenantId,
            set: changes,
          })
          .returning();

        if (!row) {
          throw new Error("Failed to save tenant settings");
        }

        // Only write audit entry if the setting actually changed (G4)
        const previous = {
          defaultTimezone: before?.defaultTimezone ?? null,
          memberDetailsVisible: before?.memberDetailsVisible ?? true,
        };
        const saved = {
          defaultTimezone: row.defaultTimezone,
          memberDetailsVisible: row.memberDetailsVisible,
        };
        if (
          previous.defaultTimezone !== saved.defaultTimezone ||
          previous.memberDetailsVisible !== saved.memberDetailsVisible
        ) {
          await writeAuditEntry(tx, {
            tenantId,
            actorId: userId,
            actorType: "user",
            resourceType: "tenant_settings",
            resourceId: tenantId,
            action: "updated",
            beforeSnapshot: previous,
            afterSnapshot: saved,
          });
        }

        return saved;
      });

      return c.json({ data });
    } catch (err: unknown) {
      logger.error({ err, tenantId }, "updateTenantSettings failed");
      return c.json(
        {
          error: "INTERNAL_ERROR",
          message: "Failed to update tenant settings",
        },
        500,
      );
    }
  },
);
