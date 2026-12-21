import { logger } from "@platform/logger";
import {
  NmsError,
  loadWhatsAppSender,
  maskPhone,
} from "@platform/notifications";

/**
 * Opts a number out at the organisation's NMS project (ADR-025 Decisions 4
 * and 5): when a user withdraws or says "No thanks", moves to a new number,
 * or is erased. Best effort: OpenWind already stops sending to the number,
 * so a failure is only logged (masked number, NMS error code) and never
 * thrown. Uses the organisation's own NMS key (ADR-025 Decision 6); when
 * WhatsApp is off on the server or no key is saved it cannot reach NMS, so
 * the number may stay opted in there: that is logged too.
 */
export async function optOutWhatsAppNumber(
  tenantId: string,
  phone: string,
  context: { userId: string; reason: string },
): Promise<void> {
  try {
    const sender = await loadWhatsAppSender(tenantId);
    if (sender === null) {
      logger.warn(
        {
          tenantId,
          userId: context.userId,
          reason: context.reason,
          code: "no_sender",
          phone: maskPhone(phone),
        },
        "whatsapp: NMS opt-out skipped — WhatsApp off on the server or no credentials saved",
      );
      return;
    }
    await sender.client.optOut(phone);
  } catch (err) {
    logger.warn(
      {
        tenantId,
        userId: context.userId,
        reason: context.reason,
        code: err instanceof NmsError ? err.code : "UNKNOWN",
        phone: maskPhone(phone),
      },
      "whatsapp: NMS opt-out failed",
    );
  }
}
