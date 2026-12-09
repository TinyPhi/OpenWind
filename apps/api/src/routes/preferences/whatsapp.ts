/**
 * WhatsApp alerts — each user's consent to WhatsApp ticket alerts sent
 * through NMS (our notification platform), and when their ticket summary
 * comes.
 *
 * GET  /preferences/whatsapp           — the caller's state, profile number,
 *                                        the communication policy and whether
 *                                        they still have to agree to it
 * POST /preferences/whatsapp/consent   — the caller agrees to the policy
 *                                        (the first sign-in pop-up)
 * PUT  /preferences/whatsapp           — the caller turns alerts on again or
 *                                        moves them to their new profile number
 * PUT  /preferences/whatsapp/summary   — the caller's summary schedule
 * GET  /preferences/whatsapp/activity  — the caller's own consent history
 *
 * Consent is given once, at sign-in, and governed by the organisation: a user
 * cannot withdraw it here (PUT with enabled=false is refused). WhatsApp is on
 * once they agree. A new policy version asks everyone again. An admin can turn
 * WhatsApp off for the whole organisation (/admin/whatsapp-settings); then
 * nothing here is available. The summary schedule is each user's own,
 * optional choice whenever WhatsApp is on for the organisation.
 *
 * The number is the one on the user's profile (set by their admin/team).
 * Turning on opts that number in at NMS first and only then saves, so
 * OpenWind never shows "on" for a number NMS would refuse. Every change is an
 * append-only admin_audit_log entry, which is the consent proof Activity shows.
 */
import { z } from "zod";
import { requireAuth, getUserById } from "@platform/auth";
import { withTenantContext } from "@platform/db";
import { queryAuditLog, writeAuditEntry } from "@platform/audit";
import { logger } from "@platform/logger";
import { env } from "@platform/config";
import {
  E164_PHONE,
  NmsError,
  SummaryScheduleSchema,
  WHATSAPP_ALERTS_AUDIT_RESOURCE,
  getCommunicationPolicy,
  getSummarySchedule,
  getWhatsAppConsent,
  getWhatsAppCredentialsMetadata,
  isWhatsAppEnabledForTenant,
  isWhatsAppServerEnabled,
  loadWhatsAppSender,
  maskPhone,
  setSummarySchedule,
  setWhatsAppConsent,
  type CommunicationPolicy,
  type NmsWhatsAppClient,
  type SummarySchedule,
  type WhatsAppConsent,
} from "@platform/notifications";
import { zValidator } from "../../lib/validator.js";
import { factory } from "./factory.js";

const ACTIVITY_LIMIT = 50;

const UpdateWhatsAppSchema = z.object({ enabled: z.boolean() }).strict();

const ConsentSchema = z
  .object({
    agreed: z.literal(true),
    policyVersion: z.string().min(1).max(32),
  })
  .strict();

interface WhatsAppPreferenceResponse {
  /** Set up on the server and on for the organisation. */
  available: boolean;
  /** The organisation's own switch (an admin sets it). */
  orgEnabled: boolean;
  enabled: boolean;
  /** The number on the user's profile now — what turning on would use. */
  profilePhone: string | null;
  /** The number the user agreed to, while on. */
  phone: string | null;
  updatedAt: string | null;
  senderNumber: string | null;
  policy: CommunicationPolicy;
  /** The policy version this user agreed to; null = never agreed. */
  agreedPolicyVersion: string | null;
  /** True while the user still has to agree (the sign-in pop-up shows). */
  consentRequired: boolean;
  /** The user's own summary schedule; null = the server default. */
  summary: SummarySchedule | null;
  /** The server default schedule, as a 5-field cron. */
  defaultSummaryCron: string;
  summaryTimezone: string;
}

interface StoredState {
  orgEnabled: boolean;
  /** The organisation's saved sender number; null = no credentials saved. */
  senderNumber: string | null;
  consent: WhatsAppConsent;
  policy: CommunicationPolicy;
  summary: SummarySchedule | null;
}

async function readProfilePhone(userId: string): Promise<string | null> {
  const user = await getUserById(userId, { fresh: true });
  const phone = user?.phone?.replace(/[\s-]/g, "");
  return phone && E164_PHONE.test(phone) ? phone : null;
}

function readStored(tenantId: string, userId: string): Promise<StoredState> {
  return withTenantContext(tenantId, async (tx) => ({
    orgEnabled: await isWhatsAppEnabledForTenant(tx, tenantId),
    senderNumber:
      (await getWhatsAppCredentialsMetadata(tx, tenantId))?.senderNumber ??
      null,
    consent: await getWhatsAppConsent(tx, tenantId, userId),
    policy: await getCommunicationPolicy(tx, tenantId),
    summary: await getSummarySchedule(tx, tenantId, userId),
  }));
}

function toResponse(
  stored: StoredState,
  serverAvailable: boolean,
  profilePhone: string | null,
): WhatsAppPreferenceResponse {
  const { consent, policy, summary, orgEnabled, senderNumber } = stored;
  // No saved credentials = WhatsApp unavailable for the organisation (ADR-025).
  const available = serverAvailable && orgEnabled && senderNumber !== null;
  const agreedPolicyVersion = consent.policyVersion ?? null;
  return {
    available,
    orgEnabled,
    enabled: available && consent.enabled,
    profilePhone,
    phone: consent.enabled ? consent.phone : null,
    updatedAt: consent.updatedAt,
    senderNumber,
    policy,
    agreedPolicyVersion,
    consentRequired: available && agreedPolicyVersion !== policy.version,
    summary,
    defaultSummaryCron: env.NOTIFY_WHATSAPP_SUMMARY_CRON,
    summaryTimezone: env.NOTIFY_WHATSAPP_SUMMARY_TIMEZONE,
  };
}

function notConfigured(): { error: string; message: string } {
  return {
    error: "WHATSAPP_NOT_CONFIGURED",
    message: "WhatsApp alerts are not set up for your organisation",
  } as const;
}

function disabledByOrg(): { error: string; message: string } {
  return {
    error: "WHATSAPP_DISABLED_BY_ORG",
    message:
      "Your administrator turned WhatsApp notifications off for the organisation.",
  } as const;
}

/** Opts the number in at NMS; null on success, else NMS's error code. */
async function optIn(
  client: NmsWhatsAppClient,
  phone: string,
  log: { tenantId: string; userId: string },
): Promise<string | null> {
  try {
    await client.optIn(phone);
    return null;
  } catch (err) {
    const code = err instanceof NmsError ? err.code : "UNKNOWN";
    logger.warn(
      { ...log, code, phone: maskPhone(phone) },
      "whatsapp-preference: NMS opt-in failed",
    );
    return code;
  }
}

async function saveConsent(
  tenantId: string,
  userId: string,
  displayName: string | undefined,
  next: WhatsAppConsent,
  event: string,
): Promise<void> {
  await withTenantContext(tenantId, async (tx) => {
    const before = await getWhatsAppConsent(tx, tenantId, userId, {
      forUpdate: true,
    });
    await setWhatsAppConsent(tx, tenantId, userId, next);
    await writeAuditEntry(tx, {
      tenantId,
      actorId: userId,
      actorType: "user",
      resourceType: WHATSAPP_ALERTS_AUDIT_RESOURCE,
      // admin_audit_log.resource_id is a uuid and Zitadel user ids are not,
      // so the entry hangs off the tenant; actorId says whose consent it is.
      resourceId: tenantId,
      action: "updated",
      beforeSnapshot: {
        enabled: before.enabled,
        phone: before.phone,
        policyVersion: before.policyVersion ?? null,
      },
      afterSnapshot: {
        enabled: next.enabled,
        phone: next.phone,
        policyVersion: next.policyVersion ?? null,
      },
      metadata: { type: `whatsapp_consent.${event}`, actorName: displayName },
    });
  });
  logger.info(
    {
      tenantId,
      userId,
      event,
      phone: next.phone === null ? null : maskPhone(next.phone),
    },
    "whatsapp-preference: consent changed",
  );
}

export const getWhatsAppPreferenceHandler = factory.createHandlers(
  requireAuth(),
  async (c) => {
    const { tenantId, userId } = c.get("auth");
    const [stored, profilePhone] = await Promise.all([
      readStored(tenantId, userId),
      readProfilePhone(userId),
    ]);
    return c.json({
      data: toResponse(stored, isWhatsAppServerEnabled(), profilePhone),
    });
  },
);

/**
 * The sign-in pop-up: the user ticked "I agree" for this policy version.
 * WhatsApp turns on for the profile number. When NMS can't opt the number in
 * (or there is no number yet), the agreement is still saved — the user is
 * never blocked from OpenWind by NMS — and alerts stay off until they turn
 * them on again from Settings.
 */
export const agreeWhatsAppConsentHandler = factory.createHandlers(
  requireAuth(),
  zValidator("json", ConsentSchema),
  async (c) => {
    const { tenantId, userId, displayName } = c.get("auth");
    const { policyVersion } = c.req.valid("json");

    // The organisation's own NMS key, decrypted for this opt-in (ADR-025
    // Decision 6); null = off on the server or no credentials saved.
    const sender = await loadWhatsAppSender(tenantId);
    if (sender === null) return c.json(notConfigured(), 409);
    const { client } = sender;

    const [stored, profilePhone] = await Promise.all([
      readStored(tenantId, userId),
      readProfilePhone(userId),
    ]);
    if (!stored.orgEnabled) return c.json(disabledByOrg(), 409);
    if (policyVersion !== stored.policy.version) {
      return c.json(
        {
          error: "WHATSAPP_POLICY_CHANGED",
          message: "The communication policy changed. Please read it again.",
        },
        409,
      );
    }
    if (stored.consent.policyVersion === policyVersion) {
      return c.json({ data: toResponse(stored, true, profilePhone) });
    }

    const optInError =
      profilePhone === null
        ? null
        : await optIn(client, profilePhone, { tenantId, userId });
    const enabled = profilePhone !== null && optInError === null;
    const next: WhatsAppConsent = {
      enabled,
      phone: enabled ? profilePhone : stored.consent.phone,
      updatedAt: new Date().toISOString(),
      policyVersion,
    };
    await saveConsent(tenantId, userId, displayName, next, "agreed");

    return c.json({
      data: toResponse({ ...stored, consent: next }, true, profilePhone),
      ...(profilePhone === null
        ? { warning: "WHATSAPP_PHONE_MISSING" }
        : optInError !== null
          ? { warning: "WHATSAPP_OPTIN_FAILED" }
          : {}),
    });
  },
);

export const updateWhatsAppPreferenceHandler = factory.createHandlers(
  requireAuth(),
  zValidator("json", UpdateWhatsAppSchema),
  async (c) => {
    const { tenantId, userId, displayName } = c.get("auth");
    const { enabled } = c.req.valid("json");

    if (!enabled) {
      return c.json(
        {
          error: "WHATSAPP_CONSENT_MANAGED",
          message:
            "Your organisation manages WhatsApp alerts. Contact your administrator.",
        },
        403,
      );
    }

    // The organisation's own NMS key, decrypted for this opt-in (ADR-025
    // Decision 6); null = off on the server or no credentials saved.
    const sender = await loadWhatsAppSender(tenantId);
    if (sender === null) return c.json(notConfigured(), 409);
    const { client } = sender;

    const [stored, profilePhone] = await Promise.all([
      readStored(tenantId, userId),
      readProfilePhone(userId),
    ]);
    const current = stored.consent;
    if (!stored.orgEnabled) return c.json(disabledByOrg(), 409);

    if (profilePhone === null) {
      return c.json(
        {
          error: "WHATSAPP_PHONE_MISSING",
          message:
            "Your profile has no WhatsApp number yet. Ask your admin to add it.",
        },
        400,
      );
    }

    // Nothing changes: answer with the current state, no audit noise.
    if (current.enabled && profilePhone === current.phone) {
      return c.json({ data: toResponse(stored, true, profilePhone) });
    }

    const optInError = await optIn(client, profilePhone, { tenantId, userId });
    if (optInError !== null) {
      return c.json(
        {
          error: "WHATSAPP_OPTIN_FAILED",
          message:
            "The WhatsApp service did not accept your number. Please try again.",
          code: optInError,
        },
        502,
      );
    }

    const next: WhatsAppConsent = {
      enabled: true,
      phone: profilePhone,
      updatedAt: new Date().toISOString(),
      policyVersion: current.policyVersion ?? null,
    };
    await saveConsent(
      tenantId,
      userId,
      displayName,
      next,
      current.enabled ? "number_changed" : "enabled",
    );

    // The old number stops getting alerts. Best effort — OpenWind already
    // won't send to it.
    const oldPhone =
      current.enabled && current.phone !== null ? current.phone : null;
    if (oldPhone !== null) {
      await client.optOut(oldPhone).catch((err: unknown) => {
        logger.warn(
          {
            tenantId,
            userId,
            code: err instanceof NmsError ? err.code : "UNKNOWN",
            phone: maskPhone(oldPhone),
          },
          "whatsapp-preference: NMS opt-out failed",
        );
      });
    }

    return c.json({
      data: toResponse({ ...stored, consent: next }, true, profilePhone),
    });
  },
);

export const updateWhatsAppSummaryHandler = factory.createHandlers(
  requireAuth(),
  zValidator("json", SummaryScheduleSchema),
  async (c) => {
    const { tenantId, userId } = c.get("auth");
    const schedule = c.req.valid("json");
    const orgEnabled = await withTenantContext(tenantId, async (tx) => {
      if (!(await isWhatsAppEnabledForTenant(tx, tenantId))) return false;
      await setSummarySchedule(tx, tenantId, userId, schedule);
      return true;
    });
    if (!orgEnabled) return c.json(disabledByOrg(), 409);
    const [stored, profilePhone] = await Promise.all([
      readStored(tenantId, userId),
      readProfilePhone(userId),
    ]);
    return c.json({
      data: toResponse(stored, isWhatsAppServerEnabled(), profilePhone),
    });
  },
);

export const getWhatsAppActivityHandler = factory.createHandlers(
  requireAuth(),
  async (c) => {
    const { tenantId, userId, displayName, email } = c.get("auth");
    const { entries } = await withTenantContext(tenantId, (tx) =>
      queryAuditLog(tx, {
        tenantId,
        resourceType: WHATSAPP_ALERTS_AUDIT_RESOURCE,
        resourceId: tenantId,
        actorId: userId,
        limit: ACTIVITY_LIMIT,
      }),
    );

    // The login token often carries no name, so displayName can just be the
    // user id; fall back to the email rather than show a bare id as the name.
    const name =
      displayName && displayName !== userId ? displayName : email || null;

    const data = entries.map((entry) => {
      const type = entry.metadata?.["type"];
      const event =
        typeof type === "string" && type.startsWith("whatsapp_consent.")
          ? type.slice("whatsapp_consent.".length)
          : "updated";
      const phone = entry.afterSnapshot?.["phone"];
      const policyVersion = entry.afterSnapshot?.["policyVersion"];
      return {
        id: entry.id,
        at: entry.createdAt.toISOString(),
        event,
        phone: typeof phone === "string" ? phone : null,
        policyVersion: typeof policyVersion === "string" ? policyVersion : null,
        actorId: entry.actorId,
        actorName: name,
      };
    });

    return c.json({ data });
  },
);
