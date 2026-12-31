/**
 * WhatsApp notifications for the whole organisation — an admin sets them up
 * and turns them on or off in Settings → Notifications (ADR-025 Decisions 3,
 * 6, 7, 9). Admin only.
 *
 * GET    /admin/whatsapp-settings              — the switch, whether the server has
 *                                                WhatsApp, and the saved credentials
 *                                                (never the key: only that one is set)
 * PUT    /admin/whatsapp-settings              — turn it on or off; on needs credentials
 * PUT    /admin/whatsapp-settings/credentials  — save or replace the NMS key, sender
 *                                                number and template mapping; when a key
 *                                                was sent, also says how many users
 *                                                already had WhatsApp on
 * DELETE /admin/whatsapp-settings/credentials  — remove them (turns WhatsApp off)
 *
 * Off = no WhatsApp alerts, no summaries and no consent pop-up for anyone in
 * this organisation. Each user's consent is kept, so turning it back on
 * resumes for them. No saved credentials = WhatsApp unavailable. Every change
 * is written to admin_audit_log, never with the key.
 */
import { z } from "zod";
import { requireAuth, requireRole } from "@platform/auth";
import { withTenantContext, type DbOrTx } from "@platform/db";
import { writeAuditEntry } from "@platform/audit";
import { logger } from "@platform/logger";
import {
  WhatsAppCredentialsError,
  WhatsAppCredentialsInputSchema,
  countWhatsAppConsents,
  encryptWhatsAppApiKey,
  getWhatsAppCredentialsMetadata,
  isWhatsAppEnabledForTenant,
  isWhatsAppServerEnabled,
  removeWhatsAppCredentials,
  saveWhatsAppCredentials,
  setWhatsAppEnabledForTenant,
  type WhatsAppCredentialsMetadata,
} from "@platform/notifications";
import { isEncryptionConfigured } from "@platform/secrets";
import { zValidator } from "../../lib/validator.js";
import { factory } from "./factory.js";

// Audit resource for the organisation-wide switch.
const WHATSAPP_SETTINGS_AUDIT_RESOURCE = "whatsapp_settings";
// Audit resource for the provider key, sender number and template mapping.
const WHATSAPP_CREDENTIALS_AUDIT_RESOURCE = "whatsapp_credentials";

const UpdateSchema = z.object({ enabled: z.boolean() }).strict();

interface WhatsAppSettingsResponse {
  /** On for this organisation: the admin switch is on AND credentials are saved. */
  enabled: boolean;
  /** Whether WhatsApp is switched on for this server (NOTIFY_WHATSAPP_ENABLED). */
  serverAvailable: boolean;
  /** False with SECRETS_PROVIDER=none: a key could not be saved, so the form is hidden. */
  credentialsCanBeSaved: boolean;
  /** The saved settings without the key; null = none saved (WhatsApp unavailable). */
  credentials: WhatsAppCredentialsMetadata | null;
}

interface SaveCredentialsResponse extends WhatsAppSettingsResponse {
  /**
   * How many users had WhatsApp on before this key was saved; 0 when no key
   * was sent. Their numbers are opted in at the project of the earlier key
   * only. The server cannot tell whether the new key is for the same project,
   * so the form warns the admin (#1407). A count only, never who they are.
   */
  consentsBeforeKey: number;
}

async function readSettings(
  tx: DbOrTx,
  tenantId: string,
): Promise<WhatsAppSettingsResponse> {
  const credentials = await getWhatsAppCredentialsMetadata(tx, tenantId);
  const orgSwitch = await isWhatsAppEnabledForTenant(tx, tenantId);
  return {
    enabled: orgSwitch && credentials !== null,
    serverAvailable: isWhatsAppServerEnabled(),
    credentialsCanBeSaved: isEncryptionConfigured(),
    credentials,
  };
}

// What the audit trail records about the credentials: never the key, only
// that one is set (and, in metadata, whether this change replaced it).
function auditView(
  metadata: WhatsAppCredentialsMetadata | null,
): Record<string, unknown> | null {
  if (metadata === null) return null;
  return {
    provider: metadata.provider,
    keySet: true,
    senderNumber: metadata.senderNumber,
    templateAlerts: Object.keys(metadata.templates).sort(),
  };
}

/**
 * Turns the organisation's switch off (audited) unless it is already off.
 * Used when credentials are first saved (an admin then turns it on
 * explicitly) and when they are removed.
 */
async function switchOff(
  tx: DbOrTx,
  tenantId: string,
  actor: { userId: string; displayName: string | undefined },
  reason: "credentials.created" | "credentials.removed",
): Promise<void> {
  if (!(await isWhatsAppEnabledForTenant(tx, tenantId))) return;
  await setWhatsAppEnabledForTenant(tx, tenantId, false);
  await writeAuditEntry(tx, {
    tenantId,
    actorId: actor.userId,
    actorType: "user",
    resourceType: WHATSAPP_SETTINGS_AUDIT_RESOURCE,
    resourceId: tenantId,
    action: "updated",
    beforeSnapshot: { enabled: true },
    afterSnapshot: { enabled: false },
    metadata: {
      type: "whatsapp.disabled",
      reason,
      actorName: actor.displayName,
    },
  });
}

export const getWhatsAppSettingsHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  async (c) => {
    const { tenantId } = c.get("auth");
    const data = await withTenantContext(tenantId, (tx) =>
      readSettings(tx, tenantId),
    );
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

    const outcome = await withTenantContext(tenantId, async (tx) => {
      if (
        enabled &&
        (await getWhatsAppCredentialsMetadata(tx, tenantId)) === null
      ) {
        return null;
      }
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
      return {
        changed: current !== enabled,
        data: await readSettings(tx, tenantId),
      };
    });

    if (outcome === null) {
      return c.json(
        {
          error: "WHATSAPP_CREDENTIALS_REQUIRED",
          message:
            "Save your organisation's WhatsApp provider key, sender number and templates first.",
        },
        409,
      );
    }
    if (outcome.changed) {
      logger.info(
        { tenantId, userId, enabled },
        "whatsapp-settings: organisation switch changed",
      );
    }
    return c.json({ data: outcome.data });
  },
);

export const saveWhatsAppCredentialsHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  zValidator("json", WhatsAppCredentialsInputSchema),
  async (c) => {
    const { tenantId, userId, displayName } = c.get("auth");
    const input = c.req.valid("json");

    // Encrypted before the transaction (a call to OpenBao); the plaintext key
    // goes no further than this call.
    const apiKey =
      input.apiKey === undefined
        ? undefined
        : await encryptWhatsAppApiKey(tenantId, input.apiKey);
    const keyChanged = apiKey !== undefined;

    let result;
    try {
      result = await withTenantContext(tenantId, async (tx) => {
        const before = await getWhatsAppCredentialsMetadata(tx, tenantId);
        const saved = await saveWhatsAppCredentials(tx, tenantId, {
          ...(apiKey !== undefined ? { apiKey } : {}),
          senderNumber: input.senderNumber,
          templates: input.templates,
          updatedBy: userId,
        });
        const after = await getWhatsAppCredentialsMetadata(tx, tenantId);
        await writeAuditEntry(tx, {
          tenantId,
          actorId: userId,
          actorType: "user",
          resourceType: WHATSAPP_CREDENTIALS_AUDIT_RESOURCE,
          resourceId: tenantId,
          action: saved === "created" ? "created" : "updated",
          beforeSnapshot: auditView(before),
          afterSnapshot: auditView(after),
          metadata: {
            type:
              saved === "created"
                ? "whatsapp.credentials.created"
                : "whatsapp.credentials.updated",
            keyChanged,
            actorName: displayName,
          },
        });
        // Off by default (ADR-025 Decision 3): saving credentials makes
        // WhatsApp available; an admin then turns it on.
        if (saved === "created") {
          await switchOff(
            tx,
            tenantId,
            { userId, displayName },
            "credentials.created",
          );
        }
        // Consents outlive a removed key, so this also covers removing the
        // credentials and adding them again ("created").
        const data: SaveCredentialsResponse = {
          ...(await readSettings(tx, tenantId)),
          consentsBeforeKey: keyChanged
            ? await countWhatsAppConsents(tx, tenantId)
            : 0,
        };
        return { saved, data };
      });
    } catch (err) {
      if (err instanceof WhatsAppCredentialsError) {
        return c.json({ error: err.code, message: err.message }, 422);
      }
      throw err;
    }

    logger.info(
      { tenantId, userId, saved: result.saved, keyChanged },
      "whatsapp-settings: credentials saved",
    );
    return c.json({ data: result.data });
  },
);

export const removeWhatsAppCredentialsHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin"),
  async (c) => {
    const { tenantId, userId, displayName } = c.get("auth");

    const data = await withTenantContext(tenantId, async (tx) => {
      const before = await getWhatsAppCredentialsMetadata(tx, tenantId);
      if (!(await removeWhatsAppCredentials(tx, tenantId))) return null;
      await writeAuditEntry(tx, {
        tenantId,
        actorId: userId,
        actorType: "user",
        resourceType: WHATSAPP_CREDENTIALS_AUDIT_RESOURCE,
        resourceId: tenantId,
        action: "deleted",
        beforeSnapshot: auditView(before),
        afterSnapshot: null,
        metadata: {
          type: "whatsapp.credentials.removed",
          actorName: displayName,
        },
      });
      await switchOff(
        tx,
        tenantId,
        { userId, displayName },
        "credentials.removed",
      );
      return readSettings(tx, tenantId);
    });

    if (data === null) {
      return c.json(
        {
          error: "NOT_FOUND",
          message: "No WhatsApp credentials are saved for this organisation",
        },
        404,
      );
    }
    logger.info({ tenantId, userId }, "whatsapp-settings: credentials removed");
    return c.json({ data });
  },
);
