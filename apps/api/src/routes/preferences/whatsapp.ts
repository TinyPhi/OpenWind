/**
 * WhatsApp alerts — each user's consent to WhatsApp ticket alerts sent
 * through NMS (our notification platform), and when their ticket summary
 * comes (ADR-025 Decision 4, OQ-1 (a)).
 *
 * GET  /preferences/whatsapp           — the caller's state, profile number,
 *                                        the communication policy and whether
 *                                        the sign-in pop-up should ask them
 * POST /preferences/whatsapp/consent   — the caller's answer in the sign-in
 *                                        pop-up: "I agree" or "No thanks"
 * PUT  /preferences/whatsapp           — the caller turns alerts off
 *                                        (withdraws), on, or moves them to
 *                                        their new profile number
 * PUT  /preferences/whatsapp/summary   — the caller's summary schedule
 * GET  /preferences/whatsapp/activity  — the caller's own consent history
 *
 * Consent is each user's own. The pop-up asks once per policy version; "No
 * thanks" is stored with that version so it does not ask again. The user can
 * withdraw at any time in Settings (always allowed, even while WhatsApp is
 * off for the organisation); withdrawing opts the number out at NMS and
 * leaves in-app and email alerts alone. The organisation's admin switch
 * (/admin/whatsapp-settings) can turn WhatsApp off for everyone, but never on
 * for someone who did not agree.
 *
 * The number is the one on the user's profile (set by their admin/team),
 * never one from the request. Turning on opts that number in at NMS first and
 * saves only if NMS accepts it, so OpenWind never records "on" for a number
 * NMS refused. Moving to a new number opts the old one out. Every change is
 * an append-only admin_audit_log entry with the number masked, which is the
 * consent proof Activity shows.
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
import { optOutWhatsAppNumber } from "../../lib/whatsapp-opt-out.js";
import { factory } from "./factory.js";

const ACTIVITY_LIMIT = 50;

const PolicyVersionSchema = z.string().min(1).max(32);

const UpdateWhatsAppSchema = z
  .object({
    enabled: z.boolean(),
    // The policy version Settings showed when turning on: turning on there is
    // agreeing to it, needed when the user has not agreed to this version yet
    // (they said "No thanks", or the policy changed).
    policyVersion: PolicyVersionSchema.optional(),
  })
  .strict();

const ConsentSchema = z
  .object({
    // true = "I agree", false = "No thanks".
    agreed: z.boolean(),
    policyVersion: PolicyVersionSchema,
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
  /** The policy version this user said "No thanks" to; null = none. */
  declinedPolicyVersion: string | null;
  /** True while the user still has to agree (the sign-in pop-up shows). */
  consentRequired: boolean;
  /**
   * A consent or number is stored for the user, whatever `available` says:
   * Settings keeps "Turn off" while it is, so the user can withdraw at any
   * time (ADR-025 Decision 4), also while WhatsApp is off for the organisation.
   */
  consentStored: boolean;
  /**
   * A withdrawal can reach NMS to opt the number out: WhatsApp is on on the
   * server and the organisation's key is saved (the organisation switch does
   * not matter). Settings promises the opt-out only when this is true.
   */
  optOutAvailable: boolean;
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

/**
 * The number on the user's Zitadel profile. Reads for display go through the
 * profile cache (a few minutes, @platform/auth getUserById), so opening
 * Settings does not call Zitadel every time. Changes (agree, turn on) pass
 * `fresh`, so the number opted in at NMS is always the current one.
 */
async function readProfilePhone(
  userId: string,
  options: { fresh?: boolean } = {},
): Promise<string | null> {
  const user = await getUserById(userId, { fresh: options.fresh ?? false });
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
  const declinedPolicyVersion = consent.declinedPolicyVersion ?? null;
  // On only with an agreement to the current version: a new version stops
  // alerts until the user answers again.
  const on =
    consent.enabled &&
    consent.phone !== null &&
    agreedPolicyVersion === policy.version;
  return {
    available,
    orgEnabled,
    enabled: available && on,
    profilePhone,
    phone: on ? consent.phone : null,
    updatedAt: consent.updatedAt,
    senderNumber,
    policy,
    agreedPolicyVersion,
    declinedPolicyVersion,
    // Asks once per version, and only when there is a number to agree for.
    consentRequired:
      available &&
      profilePhone !== null &&
      agreedPolicyVersion !== policy.version &&
      declinedPolicyVersion !== policy.version,
    // The same test withdraw() uses to decide there is something to withdraw.
    consentStored: consent.enabled || consent.phone !== null,
    // The same two conditions loadWhatsAppSender needs to opt a number out.
    optOutAvailable: serverAvailable && senderNumber !== null,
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

/**
 * Opts the number in at NMS; null on success, else NMS's error code. A reply
 * that does not say the number is opted in counts as a refusal, so "on" is
 * never saved for a number NMS did not accept.
 */
async function optIn(
  client: NmsWhatsAppClient,
  phone: string,
  log: { tenantId: string; userId: string },
): Promise<string | null> {
  try {
    const result = await client.optIn(phone);
    if (result.optedIn) return null;
    logger.warn(
      { ...log, code: "NOT_OPTED_IN", phone: maskPhone(phone) },
      "whatsapp-preference: NMS did not opt the number in",
    );
    return "NOT_OPTED_IN";
  } catch (err) {
    const code = err instanceof NmsError ? err.code : "UNKNOWN";
    logger.warn(
      { ...log, code, phone: maskPhone(phone) },
      "whatsapp-preference: NMS opt-in failed",
    );
    return code;
  }
}

/** What an audit entry keeps of a consent: never the full number. */
function auditSnapshot(consent: WhatsAppConsent): Record<string, unknown> {
  return {
    enabled: consent.enabled,
    phone: consent.phone === null ? null : maskPhone(consent.phone),
    policyVersion: consent.policyVersion ?? null,
    declinedPolicyVersion: consent.declinedPolicyVersion ?? null,
  };
}

interface ConsentChange {
  next: WhatsAppConsent;
  event: string;
}

interface SavedConsent {
  /** The consent as stored when the row was locked. */
  before: WhatsAppConsent;
  /** What is stored now: `before` when nothing changed. */
  next: WhatsAppConsent;
  changed: boolean;
}

/**
 * Saves a consent change. `change` gets the consent read under the row lock
 * and returns the new consent (or null: nothing to change), so two changes by
 * the same user at the same moment (two tabs, a double click) never build on
 * a stale read. Callers decide what to opt out at NMS from the returned
 * `before`, for the same reason.
 */
async function saveConsent(
  tenantId: string,
  userId: string,
  displayName: string | undefined,
  change: (before: WhatsAppConsent) => ConsentChange | null,
): Promise<SavedConsent> {
  const saved = await withTenantContext(tenantId, async (tx) => {
    const before = await getWhatsAppConsent(tx, tenantId, userId, {
      forUpdate: true,
    });
    const result = change(before);
    if (result === null) return { before, next: before, event: null };
    await setWhatsAppConsent(tx, tenantId, userId, result.next);
    await writeAuditEntry(tx, {
      tenantId,
      actorId: userId,
      actorType: "user",
      resourceType: WHATSAPP_ALERTS_AUDIT_RESOURCE,
      // admin_audit_log.resource_id is a uuid and Zitadel user ids are not,
      // so the entry hangs off the tenant; actorId says whose consent it is.
      resourceId: tenantId,
      action: "updated",
      beforeSnapshot: auditSnapshot(before),
      afterSnapshot: auditSnapshot(result.next),
      metadata: {
        type: `whatsapp_consent.${result.event}`,
        actorName: displayName,
      },
    });
    return { before, next: result.next, event: result.event };
  });
  if (saved.event !== null) {
    logger.info(
      {
        tenantId,
        userId,
        event: saved.event,
        phone: saved.next.phone === null ? null : maskPhone(saved.next.phone),
      },
      "whatsapp-preference: consent changed",
    );
  }
  return {
    before: saved.before,
    next: saved.next,
    changed: saved.event !== null,
  };
}

function optInFailed(code: string): {
  error: string;
  message: string;
  code: string;
} {
  return {
    error: "WHATSAPP_OPTIN_FAILED",
    message:
      "The WhatsApp service did not accept your number, so WhatsApp alerts stay off. Please try again.",
    code,
  };
}

function phoneMissing(): { error: string; message: string } {
  return {
    error: "WHATSAPP_PHONE_MISSING",
    message:
      "Your profile has no WhatsApp number yet. Ask your admin to add it.",
  };
}

function policyChanged(): { error: string; message: string } {
  return {
    error: "WHATSAPP_POLICY_CHANGED",
    message: "The communication policy changed. Please read it again.",
  };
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
 * The sign-in pop-up. "I agree" opts the profile number in at NMS and saves
 * the agreement, with alerts on, only if NMS accepts it; otherwise nothing is
 * saved and the pop-up stays, so the user can try again or say "No thanks".
 * "No thanks" records the refusal for this policy version (the pop-up does
 * not ask again until the version changes); if alerts were on under an older
 * version, they go off and the number is opted out.
 */
export const agreeWhatsAppConsentHandler = factory.createHandlers(
  requireAuth(),
  zValidator("json", ConsentSchema),
  async (c) => {
    const { tenantId, userId, displayName } = c.get("auth");
    const { agreed, policyVersion } = c.req.valid("json");

    // The organisation's own NMS key (ADR-025 Decision 6), decrypted only for
    // "I agree": "No thanks" never needs it. null = off on the server or no
    // credentials saved.
    const sender = agreed ? await loadWhatsAppSender(tenantId) : null;
    if (agreed && sender === null) return c.json(notConfigured(), 409);
    const client = sender?.client ?? null;

    const [stored, profilePhone] = await Promise.all([
      readStored(tenantId, userId),
      readProfilePhone(userId, { fresh: agreed }),
    ]);
    if (agreed && !stored.orgEnabled) return c.json(disabledByOrg(), 409);
    if (policyVersion !== stored.policy.version) {
      return c.json(policyChanged(), 409);
    }
    const current = stored.consent;
    const serverAvailable = isWhatsAppServerEnabled();

    if (!agreed) {
      if (!current.enabled && current.declinedPolicyVersion === policyVersion) {
        return c.json({
          data: toResponse(stored, serverAvailable, profilePhone),
        });
      }
      const saved = await saveConsent(
        tenantId,
        userId,
        displayName,
        (before) =>
          !before.enabled && before.declinedPolicyVersion === policyVersion
            ? null
            : {
                next: {
                  enabled: false,
                  phone: null,
                  updatedAt: new Date().toISOString(),
                  policyVersion: before.policyVersion ?? null,
                  declinedPolicyVersion: policyVersion,
                },
                event: "declined",
              },
      );
      const { before } = saved;
      if (saved.changed && before.enabled && before.phone !== null) {
        await optOutWhatsAppNumber(tenantId, before.phone, {
          userId,
          reason: "declined",
        });
      }
      return c.json({
        data: toResponse(
          { ...stored, consent: saved.next },
          serverAvailable,
          profilePhone,
        ),
      });
    }

    if (
      current.policyVersion === policyVersion &&
      current.enabled &&
      current.phone === profilePhone
    ) {
      return c.json({ data: toResponse(stored, true, profilePhone) });
    }
    if (profilePhone === null) return c.json(phoneMissing(), 400);
    // Checked above for "I agree"; repeated here so the type narrows.
    if (client === null) return c.json(notConfigured(), 409);

    const optInError = await optIn(client, profilePhone, { tenantId, userId });
    if (optInError !== null) return c.json(optInFailed(optInError), 502);

    const saved = await saveConsent(tenantId, userId, displayName, () => ({
      next: {
        enabled: true,
        phone: profilePhone,
        updatedAt: new Date().toISOString(),
        policyVersion,
        declinedPolicyVersion: null,
      },
      event: "agreed",
    }));
    await optOutOldNumber(tenantId, userId, saved.before, profilePhone);

    return c.json({
      data: toResponse({ ...stored, consent: saved.next }, true, profilePhone),
    });
  },
);

/** A number change opts the old number out (best effort). */
async function optOutOldNumber(
  tenantId: string,
  userId: string,
  before: WhatsAppConsent,
  newPhone: string,
): Promise<void> {
  if (before.enabled && before.phone !== null && before.phone !== newPhone) {
    await optOutWhatsAppNumber(tenantId, before.phone, {
      userId,
      reason: "number_changed",
    });
  }
}

/**
 * The user withdraws: alerts go off right away and the number they agreed to
 * is opted out at NMS. Always allowed — also while WhatsApp is off for the
 * organisation or on the server. The agreed policy version is kept, so the
 * pop-up does not ask again for the same version.
 */
async function withdraw(
  tenantId: string,
  userId: string,
  displayName: string | undefined,
): Promise<{ stored: StoredState; profilePhone: string | null }> {
  const [stored, profilePhone] = await Promise.all([
    readStored(tenantId, userId),
    readProfilePhone(userId),
  ]);
  const saved = await saveConsent(tenantId, userId, displayName, (before) =>
    !before.enabled && before.phone === null
      ? null
      : {
          next: {
            ...before,
            enabled: false,
            phone: null,
            updatedAt: new Date().toISOString(),
          },
          event: "disabled",
        },
  );
  if (saved.changed && saved.before.phone !== null) {
    await optOutWhatsAppNumber(tenantId, saved.before.phone, {
      userId,
      reason: "withdrawn",
    });
  }
  return { stored: { ...stored, consent: saved.next }, profilePhone };
}

export const updateWhatsAppPreferenceHandler = factory.createHandlers(
  requireAuth(),
  zValidator("json", UpdateWhatsAppSchema),
  async (c) => {
    const { tenantId, userId, displayName } = c.get("auth");
    const { enabled, policyVersion } = c.req.valid("json");

    // Turning off never needs the organisation's key: the opt-out reads it
    // itself, best effort, after the withdrawal is saved.
    if (!enabled) {
      const { stored, profilePhone } = await withdraw(
        tenantId,
        userId,
        displayName,
      );
      return c.json({
        data: toResponse(stored, isWhatsAppServerEnabled(), profilePhone),
      });
    }

    // The organisation's own NMS key, decrypted for this opt-in (ADR-025
    // Decision 6); null = off on the server or no credentials saved.
    const sender = await loadWhatsAppSender(tenantId);
    if (sender === null) return c.json(notConfigured(), 409);
    const { client } = sender;

    const [stored, profilePhone] = await Promise.all([
      readStored(tenantId, userId),
      readProfilePhone(userId, { fresh: true }),
    ]);
    const current = stored.consent;
    if (!stored.orgEnabled) return c.json(disabledByOrg(), 409);
    if (profilePhone === null) return c.json(phoneMissing(), 400);

    const version = stored.policy.version;
    if (policyVersion !== undefined && policyVersion !== version) {
      return c.json(policyChanged(), 409);
    }
    const agreedCurrent = current.policyVersion === version;
    if (!agreedCurrent && policyVersion === undefined) {
      return c.json(
        {
          error: "WHATSAPP_CONSENT_REQUIRED",
          message:
            "Please read and agree to the communication policy to turn on WhatsApp alerts.",
        },
        409,
      );
    }

    // Nothing changes: answer with the current state, no audit noise.
    if (agreedCurrent && current.enabled && profilePhone === current.phone) {
      return c.json({ data: toResponse(stored, true, profilePhone) });
    }

    const optInError = await optIn(client, profilePhone, { tenantId, userId });
    if (optInError !== null) return c.json(optInFailed(optInError), 502);

    const saved = await saveConsent(
      tenantId,
      userId,
      displayName,
      (before) => ({
        next: {
          enabled: true,
          phone: profilePhone,
          updatedAt: new Date().toISOString(),
          policyVersion: version,
          declinedPolicyVersion: null,
        },
        event:
          before.policyVersion !== version
            ? "agreed"
            : before.enabled && before.phone !== null
              ? "number_changed"
              : "enabled",
      }),
    );
    await optOutOldNumber(tenantId, userId, saved.before, profilePhone);

    return c.json({
      data: toResponse({ ...stored, consent: saved.next }, true, profilePhone),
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
        // Entries hold masked numbers; mask again in case an older one
        // kept the full number (masking is idempotent).
        phone: typeof phone === "string" ? maskPhone(phone) : null,
        policyVersion: typeof policyVersion === "string" ? policyVersion : null,
        actorId: entry.actorId,
        actorName: name,
      };
    });

    return c.json({ data });
  },
);
