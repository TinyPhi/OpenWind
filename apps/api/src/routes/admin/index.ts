import { Hono } from "hono";
import type { AuthContext } from "@platform/auth";
import { getAuditLogHandler } from "./audit.js";
import { getThirdPartyAccessLogsHandler } from "./third-party-access-logs.js";
import { getSystemLogsHandler } from "./system-logs.js";
import {
  getViewConfigHandler,
  updateViewConfigHandler,
} from "./view-configs.js";
import {
  getPlatformSettingsHandler,
  updatePlatformSettingsHandler,
} from "./platform-settings.js";
import {
  getTenantSettingsHandler,
  updateTenantSettingsHandler,
} from "./tenant-settings.js";
import {
  getWhatsAppSettingsHandler,
  updateWhatsAppSettingsHandler,
  saveWhatsAppCredentialsHandler,
  removeWhatsAppCredentialsHandler,
} from "./whatsapp-settings.js";
import {
  getWhatsAppTicketNameHandler,
  updateWhatsAppTicketNameHandler,
} from "./whatsapp-ticket-name.js";
import {
  listTenantsHandlers,
  createTenantHandlers,
  getTenantHandlers,
  suspendTenantHandlers,
  reactivateTenantHandlers,
  deleteTenantHandlers,
  updateTenantRateLimitHandlers,
  updateTenantRetentionHandlers,
  updateTenantCapabilitiesHandlers,
} from "./tenants.js";

const router = new Hono<{ Variables: { auth: AuthContext } }>();

router.get("/audit", ...getAuditLogHandler);
router.get("/third-party-access-logs", ...getThirdPartyAccessLogsHandler);
router.get("/system-logs", ...getSystemLogsHandler);
router.get("/view-configs/:entityType", ...getViewConfigHandler);
router.patch("/view-configs/:entityType", ...updateViewConfigHandler);
router.get("/platform-settings", ...getPlatformSettingsHandler);
router.patch("/platform-settings", ...updatePlatformSettingsHandler);
router.get("/tenant-settings", ...getTenantSettingsHandler);
router.patch("/tenant-settings", ...updateTenantSettingsHandler);
router.get("/whatsapp-settings", ...getWhatsAppSettingsHandler);
router.put("/whatsapp-settings", ...updateWhatsAppSettingsHandler);
router.put("/whatsapp-settings/credentials", ...saveWhatsAppCredentialsHandler);
router.delete(
  "/whatsapp-settings/credentials",
  ...removeWhatsAppCredentialsHandler,
);
router.get("/whatsapp-settings/ticket-name", ...getWhatsAppTicketNameHandler);
router.put(
  "/whatsapp-settings/ticket-name",
  ...updateWhatsAppTicketNameHandler,
);

// Tenant lifecycle
router.get("/tenants", ...listTenantsHandlers);
router.post("/tenants", ...createTenantHandlers);
router.get("/tenants/:id", ...getTenantHandlers);
router.patch("/tenants/:id/suspend", ...suspendTenantHandlers);
router.patch("/tenants/:id/reactivate", ...reactivateTenantHandlers);
router.patch("/tenants/:id/rate-limit", ...updateTenantRateLimitHandlers);
router.patch("/tenants/:id/retention", ...updateTenantRetentionHandlers);
router.patch("/tenants/:id/capabilities", ...updateTenantCapabilitiesHandlers);
router.delete("/tenants/:id", ...deleteTenantHandlers);

export { router as adminRouter };
