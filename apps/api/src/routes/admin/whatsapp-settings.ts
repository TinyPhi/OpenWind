/**
 * WhatsApp notifications for the whole organisation — an admin turns them on
 * or off in Settings → Notifications.
 *
 * GET /admin/whatsapp-settings — whether WhatsApp is on for this organisation
 * PUT /admin/whatsapp-settings — turn it on or off (admin only)
 *
 * Off = no WhatsApp alerts, no summaries and no consent pop-up for anyone in
 * this organisation. Each user's consent is kept, so turning it back on
 * resumes for them. Every change is written to admin_audit_log.
 */
import { z } from "zod";
import { requireAuth, requireRole } from "@platform/auth";
import { withTenantContext } from "@platform/db";
import { writeAuditEntry } from "@platform/audit";
import { logger } from "@platform/logger";
import {
  getNmsWhatsAppClient,
  isWhatsAppEnabledForTenant,
  setWhatsAppEnabledForTenant,
} from "@platform/notifications";
import { zValidator } from "../../lib/validator.js";
import { factory } from "./factory.js";

// Audit resource for the organisation-wide switch.
const WHATSAPP_SETTINGS_AUDIT_RESOURCE = "whatsapp_settings";

const UpdateSchema = z.object({ enabled: z.boolean() }).strict();

interface WhatsAppSettingsResponse {
  /** The organisation's own switch. */
  enabled: boolean;
  /** Whether WhatsApp is set up on this server at all (NOTIFY_* config). */
  serverAvailable: boolean;
}

export const getWhatsAppSettingsHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  async (c) => {
    const { tenantId } = c.get("auth");
    const enabled = await withTenantContext(tenantId, (tx) =>
      isWhatsAppEnabledForTenant(tx, tenantId),
    );
    const data: WhatsAppSettingsResponse = {
      enabled,
      serverAvailable: getNmsWhatsAppClient() !== null,
    };
    return c.json({ data });
  },
);

export const updateWhatsAppSettingsHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  zValidator("json", UpdateSchema),
  async (c) => {
    const { tenantId, userId, displayName } = c.get("auth");
    const { enabled } = c.req.valid("json");

    const before = await withTenantContext(tenantId, async (tx) => {
      const current = await isWhatsAppEnabledForTenant(tx, tenantId);
      if (current !== enabled) {
        await setWhatsAppEnabledForTenant(tx, tenantId, enabled);
        await writeAuditEntry(tx, {
          tenantId,
          actorId: userId,
          actorType: "user",
          resourceType: WHATSAPP_SETTINGS_AUDIT_RESOURCE,
          resourceId: tenantId,
          action: "updated",
          beforeSnapshot: { enabled: current },
          afterSnapshot: { enabled },
          metadata: {
            type: enabled ? "whatsapp.enabled" : "whatsapp.disabled",
            actorName: displayName,
          },
        });
      }
      return current;
    });

    if (before !== enabled) {
      logger.info(
        { tenantId, userId, enabled },
        "whatsapp-settings: organisation switch changed",
      );
    }
    const data: WhatsAppSettingsResponse = {
      enabled,
      serverAvailable: getNmsWhatsAppClient() !== null,
    };
    return c.json({ data });
  },
);
