/**
 * Whether WhatsApp ticket alerts may include the ticket name (ADR-025 OQ-5
 * (c)). The name is free text, so it is off by default: an alert then
 * carries only the ticket's short id, the alert type and the severity. An
 * admin turns it on in Settings → Notifications, next to the organisation's
 * WhatsApp switch.
 *
 * GET /admin/whatsapp-settings/ticket-name — the current choice
 * PUT /admin/whatsapp-settings/ticket-name — change it (admin only)
 *
 * Every change is written to admin_audit_log.
 */
import { z } from "zod";
import { requireAuth, requireRole } from "@platform/auth";
import { withTenantContext } from "@platform/db";
import { writeAuditEntry } from "@platform/audit";
import { logger } from "@platform/logger";
import {
  isWhatsAppTicketNameEnabled,
  setWhatsAppTicketNameEnabled,
} from "@platform/notifications";
import { zValidator } from "../../lib/validator.js";
import { factory } from "./factory.js";

// Same audit resource as the organisation switch: one history of the
// organisation's WhatsApp settings.
const WHATSAPP_SETTINGS_AUDIT_RESOURCE = "whatsapp_settings";

const UpdateSchema = z.object({ enabled: z.boolean() }).strict();

export const getWhatsAppTicketNameHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  async (c) => {
    const { tenantId } = c.get("auth");
    const enabled = await withTenantContext(tenantId, (tx) =>
      isWhatsAppTicketNameEnabled(tx, tenantId),
    );
    return c.json({ data: { enabled } });
  },
);

export const updateWhatsAppTicketNameHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  zValidator("json", UpdateSchema),
  async (c) => {
    const { tenantId, userId, displayName } = c.get("auth");
    const { enabled } = c.req.valid("json");

    const before = await withTenantContext(tenantId, async (tx) => {
      const current = await isWhatsAppTicketNameEnabled(tx, tenantId);
      if (current !== enabled) {
        await setWhatsAppTicketNameEnabled(tx, tenantId, enabled);
        await writeAuditEntry(tx, {
          tenantId,
          actorId: userId,
          actorType: "user",
          resourceType: WHATSAPP_SETTINGS_AUDIT_RESOURCE,
          resourceId: tenantId,
          action: "updated",
          beforeSnapshot: { ticketName: current },
          afterSnapshot: { ticketName: enabled },
          metadata: {
            type: enabled
              ? "whatsapp.ticket_name_on"
              : "whatsapp.ticket_name_off",
            actorName: displayName,
          },
        });
      }
      return current;
    });

    if (before !== enabled) {
      logger.info(
        { tenantId, userId, enabled },
        "whatsapp-settings: ticket name option changed",
      );
    }
    return c.json({ data: { enabled } });
  },
);
