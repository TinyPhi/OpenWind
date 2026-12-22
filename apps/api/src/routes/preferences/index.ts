import { Hono } from "hono";
import type { AuthContext } from "@platform/auth";
import {
  getNotificationPrefsHandler,
  updateNotificationPrefsHandler,
} from "./notifications.js";
import {
  getWhatsAppPreferenceHandler,
  updateWhatsAppPreferenceHandler,
  agreeWhatsAppConsentHandler,
  updateWhatsAppSummaryHandler,
  getWhatsAppActivityHandler,
} from "./whatsapp.js";

const router = new Hono<{ Variables: { auth: AuthContext } }>();

router.get("/notifications", ...getNotificationPrefsHandler);
router.patch("/notifications", ...updateNotificationPrefsHandler);
router.get("/whatsapp", ...getWhatsAppPreferenceHandler);
router.put("/whatsapp", ...updateWhatsAppPreferenceHandler);
router.post("/whatsapp/consent", ...agreeWhatsAppConsentHandler);
router.put("/whatsapp/summary", ...updateWhatsAppSummaryHandler);
router.get("/whatsapp/activity", ...getWhatsAppActivityHandler);

export { router as preferencesRouter };
