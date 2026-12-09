import { logger } from "@platform/logger";
import {
  NmsError,
  getNmsWhatsAppClient,
  maskPhone,
} from "@platform/notifications";

/**
 * Opts a number out at the organisation's NMS project (ADR-025 Decisions 4
 * and 5): when a user withdraws or says "No thanks", moves to a new number,
 * or is erased. Best effort: OpenWind already stops sending to the number,
 * so a failure is only logged (masked number, NMS error code) and never
 * thrown. Does nothing when WhatsApp is not set up.
 */
export async function optOutWhatsAppNumber(
  tenantId: string,
  phone: string,
  context: { userId: string; reason: string },
): Promise<void> {
  const client = getNmsWhatsAppClient();
  if (client === null) return;
  try {
    await client.optOut(phone);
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
