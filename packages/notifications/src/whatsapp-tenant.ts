import { z } from "zod";
import { eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@platform/db";
import { tenants } from "@platform/db";

/**
 * Each user's consent to WhatsApp alerts, kept in tenants.config under
 * `whatsapp_consent.{userId}` (the same per-user-in-tenant pattern as
 * notif_prefs; ADR-025 Decision 4). There is no entry until the user answers
 * the sign-in pop-up for the current communication-policy version: "I agree"
 * turns alerts on for the number on their profile (only once NMS accepted
 * it), "No thanks" records the refusal for that version so the pop-up does
 * not ask again. The user can turn alerts off (withdraw) or on again at any
 * time in Settings → Notifications. A new policy version asks again, and
 * nothing is sent on an agreement to an older version. Every change is also
 * written to admin_audit_log, with the number masked, as consent proof.
 *
 * Every write replaces only its own key with jsonb_set / #-, never the whole
 * tenants.config, so writes to different keys cannot lose each other.
 */

export const WHATSAPP_CONSENT_CONFIG_KEY = "whatsapp_consent";

// Resource type of the consent entries in admin_audit_log.
export const WHATSAPP_ALERTS_AUDIT_RESOURCE = "whatsapp_consent";

// E.164 with the leading "+", as NMS requires.
export const E164_PHONE = /^\+[1-9]\d{6,14}$/;

export const WhatsAppConsentSchema = z.object({
  enabled: z.boolean(),
  phone: z.string().regex(E164_PHONE).nullable(),
  updatedAt: z.string().nullable(),
  // Version of the communication policy the user agreed to; kept when they
  // later turn alerts off, so the pop-up does not ask again for it.
  policyVersion: z.string().min(1).max(32).nullable().optional(),
  // Version the user answered "No thanks" to; the pop-up does not ask again
  // until the policy version changes.
  declinedPolicyVersion: z.string().min(1).max(32).nullable().optional(),
});
export type WhatsAppConsent = z.infer<typeof WhatsAppConsentSchema>;

export const WHATSAPP_CONSENT_OFF: WhatsAppConsent = {
  enabled: false,
  phone: null,
  updatedAt: null,
};

function consentMap(config: unknown): Record<string, unknown> {
  if (config === null || typeof config !== "object") return {};
  const map = (config as Record<string, unknown>)[WHATSAPP_CONSENT_CONFIG_KEY];
  return map !== null && typeof map === "object"
    ? (map as Record<string, unknown>)
    : {};
}

/** Reads one user's consent from a tenants.config value; anything unexpected = off. */
export function parseWhatsAppConsent(
  config: unknown,
  userId: string,
): WhatsAppConsent {
  const parsed = WhatsAppConsentSchema.safeParse(consentMap(config)[userId]);
  return parsed.success ? parsed.data : { ...WHATSAPP_CONSENT_OFF };
}

async function readConfig(
  db: DbOrTx,
  tenantId: string,
  forUpdate: boolean,
): Promise<unknown> {
  const query = db
    .select({ config: tenants.config })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);
  const [row] = forUpdate ? await query.for("update") : await query;
  return row?.config;
}

export async function getWhatsAppConsent(
  db: DbOrTx,
  tenantId: string,
  userId: string,
  options: { forUpdate?: boolean } = {},
): Promise<WhatsAppConsent> {
  return parseWhatsAppConsent(
    await readConfig(db, tenantId, options.forUpdate ?? false),
    userId,
  );
}

// ── Organisation switch ─────────────────────────────────────────────────────
// An admin turns WhatsApp notifications on or off for the whole organisation
// (Settings → Notifications), stored as tenants.config.whatsapp_enabled. Off
// unless an admin turned it on (ADR-025 Decision 3): an unset or unexpected
// value is off. Off = no alerts, no summaries, no consent pop-up; every user's
// consent is kept, so turning it back on resumes for them.

export const WHATSAPP_ENABLED_CONFIG_KEY = "whatsapp_enabled";

export function parseWhatsAppOrgEnabled(config: unknown): boolean {
  if (config === null || typeof config !== "object") return false;
  return (
    (config as Record<string, unknown>)[WHATSAPP_ENABLED_CONFIG_KEY] === true
  );
}

export async function isWhatsAppEnabledForTenant(
  db: DbOrTx,
  tenantId: string,
): Promise<boolean> {
  return parseWhatsAppOrgEnabled(await readConfig(db, tenantId, false));
}

/** Sets one boolean organisation option in tenants.config, nothing else. */
async function setOrgFlag(
  db: DbOrTx,
  tenantId: string,
  key: string,
  value: boolean,
): Promise<void> {
  await db
    .update(tenants)
    .set({
      config: sql`jsonb_set(
        COALESCE(config, '{}'::jsonb),
        ARRAY[${key}],
        ${JSON.stringify(value)}::jsonb,
        true
      )`,
      updatedAt: new Date(),
    })
    .where(eq(tenants.id, tenantId));
}

export async function setWhatsAppEnabledForTenant(
  db: DbOrTx,
  tenantId: string,
  enabled: boolean,
): Promise<void> {
  await setOrgFlag(db, tenantId, WHATSAPP_ENABLED_CONFIG_KEY, enabled);
}

// ── Ticket name in alerts (ADR-025 OQ-5 (c)) ────────────────────────────────
// By default an alert carries only the ticket's short id, the alert type and
// the severity. An admin can also send the ticket name (free text), stored as
// tenants.config.whatsapp_ticket_name. Off by default.

export const WHATSAPP_TICKET_NAME_CONFIG_KEY = "whatsapp_ticket_name";

export function parseWhatsAppTicketNameEnabled(config: unknown): boolean {
  if (config === null || typeof config !== "object") return false;
  return (
    (config as Record<string, unknown>)[WHATSAPP_TICKET_NAME_CONFIG_KEY] ===
    true
  );
}

export async function isWhatsAppTicketNameEnabled(
  db: DbOrTx,
  tenantId: string,
): Promise<boolean> {
  return parseWhatsAppTicketNameEnabled(await readConfig(db, tenantId, false));
}

export async function setWhatsAppTicketNameEnabled(
  db: DbOrTx,
  tenantId: string,
  enabled: boolean,
): Promise<void> {
  await setOrgFlag(db, tenantId, WHATSAPP_TICKET_NAME_CONFIG_KEY, enabled);
}

// ── Who may be messaged ─────────────────────────────────────────────────────

/**
 * The number this user may be messaged on right now, or null: they turned
 * alerts on, have a number, and agreed to the current policy version. The
 * organisation switch is checked separately (parseWhatsAppOrgEnabled); it can
 * turn WhatsApp off for everyone but never on for someone who did not agree.
 */
export function whatsAppSendablePhone(
  config: unknown,
  userId: string,
): string | null {
  const consent = parseWhatsAppConsent(config, userId);
  if (!consent.enabled || consent.phone === null) return null;
  return consent.policyVersion === parseCommunicationPolicy(config).version
    ? consent.phone
    : null;
}

/**
 * The users among `userIds` who may get WhatsApp alerts now; nobody while the
 * organisation has WhatsApp turned off. Only ids: the number is read again
 * when the alert is sent, so it never sits in a queue.
 */
export async function getWhatsAppRecipientIds(
  db: DbOrTx,
  tenantId: string,
  userIds: readonly string[],
): Promise<string[]> {
  if (userIds.length === 0) return [];
  const config = await readConfig(db, tenantId, false);
  if (!parseWhatsAppOrgEnabled(config)) return [];
  return userIds.filter(
    (userId) => whatsAppSendablePhone(config, userId) !== null,
  );
}

/** How many users have WhatsApp on: agreed to the current policy, with a number. */
export function parseWhatsAppConsentCount(config: unknown): number {
  return Object.keys(consentMap(config)).filter(
    (userId) => whatsAppSendablePhone(config, userId) !== null,
  ).length;
}

/**
 * How many users have WhatsApp on, whatever the organisation switch says: a
 * switch that is off keeps their consent. Only a number, never who they are.
 */
export async function countWhatsAppConsents(
  db: DbOrTx,
  tenantId: string,
): Promise<number> {
  return parseWhatsAppConsentCount(await readConfig(db, tenantId, false));
}

/**
 * Everything the flush job needs at send time for one user: the number to
 * use (null = do not send: the organisation turned WhatsApp off, or the user
 * withdrew, declined a new policy version or was erased) and whether the
 * ticket name may be sent.
 */
export async function getWhatsAppSendTarget(
  db: DbOrTx,
  tenantId: string,
  userId: string,
): Promise<{ phone: string | null; ticketName: boolean }> {
  const config = await readConfig(db, tenantId, false);
  return {
    phone: parseWhatsAppOrgEnabled(config)
      ? whatsAppSendablePhone(config, userId)
      : null,
    ticketName: parseWhatsAppTicketNameEnabled(config),
  };
}

/** Replaces only `config[key][userId]`, leaving the rest of config alone. */
async function setUserEntry(
  db: DbOrTx,
  tenantId: string,
  key: string,
  userId: string,
  entry: string,
): Promise<void> {
  await db
    .update(tenants)
    .set({
      config: sql`jsonb_set(
        jsonb_set(
          COALESCE(config, '{}'::jsonb),
          ARRAY[${key}],
          COALESCE(config -> ${key}, '{}'::jsonb),
          true
        ),
        ARRAY[${key}, ${userId}],
        ${entry}::jsonb,
        true
      )`,
      updatedAt: new Date(),
    })
    .where(eq(tenants.id, tenantId));
}

/** Replaces only this user's entry, leaving the rest of config alone. */
export async function setWhatsAppConsent(
  db: DbOrTx,
  tenantId: string,
  userId: string,
  value: WhatsAppConsent,
): Promise<void> {
  await setUserEntry(
    db,
    tenantId,
    WHATSAPP_CONSENT_CONFIG_KEY,
    userId,
    JSON.stringify(WhatsAppConsentSchema.parse(value)),
  );
}

// ── Summary schedule ────────────────────────────────────────────────────────
// Each user's own choice of when the WhatsApp ticket summary comes, kept in
// tenants.config under `whatsapp_summary.{userId}`. No entry = the server
// default (NOTIFY_WHATSAPP_SUMMARY_CRON).

export const WHATSAPP_SUMMARY_CONFIG_KEY = "whatsapp_summary";

// "HH:MM" in 30-minute steps.
const SUMMARY_TIME = z.string().regex(/^([01]\d|2[0-3]):(00|30)$/);

export const SummaryScheduleSchema = z.discriminatedUnion("frequency", [
  z.object({ frequency: z.literal("off") }).strict(),
  z.object({ frequency: z.literal("daily"), time: SUMMARY_TIME }).strict(),
  z
    .object({
      frequency: z.literal("weekly"),
      time: SUMMARY_TIME,
      // 0 = Sunday … 6 = Saturday, as cron counts them.
      dayOfWeek: z.number().int().min(0).max(6),
    })
    .strict(),
  z
    .object({
      frequency: z.literal("monthly"),
      time: SUMMARY_TIME,
      // 1–28 so every month has that date.
      dayOfMonth: z.number().int().min(1).max(28),
    })
    .strict(),
]);
export type SummarySchedule = z.infer<typeof SummaryScheduleSchema>;

function summaryMap(config: unknown): Record<string, unknown> {
  if (config === null || typeof config !== "object") return {};
  const map = (config as Record<string, unknown>)[WHATSAPP_SUMMARY_CONFIG_KEY];
  return map !== null && typeof map === "object"
    ? (map as Record<string, unknown>)
    : {};
}

/** One user's schedule; null = not chosen (or unreadable) → server default. */
export function parseSummarySchedule(
  config: unknown,
  userId: string,
): SummarySchedule | null {
  const parsed = SummaryScheduleSchema.safeParse(summaryMap(config)[userId]);
  return parsed.success ? parsed.data : null;
}

/** The schedule as a 5-field cron, or null for "off". */
export function summaryScheduleToCron(
  schedule: SummarySchedule,
): string | null {
  if (schedule.frequency === "off") return null;
  const [hour, minute] = schedule.time.split(":").map(Number);
  switch (schedule.frequency) {
    case "daily":
      return `${minute} ${hour} * * *`;
    case "weekly":
      return `${minute} ${hour} * * ${schedule.dayOfWeek}`;
    case "monthly":
      return `${minute} ${hour} ${schedule.dayOfMonth} * *`;
  }
}

export async function getSummarySchedule(
  db: DbOrTx,
  tenantId: string,
  userId: string,
): Promise<SummarySchedule | null> {
  return parseSummarySchedule(await readConfig(db, tenantId, false), userId);
}

export async function setSummarySchedule(
  db: DbOrTx,
  tenantId: string,
  userId: string,
  value: SummarySchedule,
): Promise<void> {
  await setUserEntry(
    db,
    tenantId,
    WHATSAPP_SUMMARY_CONFIG_KEY,
    userId,
    JSON.stringify(SummaryScheduleSchema.parse(value)),
  );
}

/**
 * Every user with WhatsApp on, with their number and summary schedule;
 * nobody while the organisation has WhatsApp turned off.
 */
export async function getAllWhatsAppSummaryTargets(
  db: DbOrTx,
  tenantId: string,
): Promise<
  Array<{ userId: string; phone: string; schedule: SummarySchedule | null }>
> {
  const config = await readConfig(db, tenantId, false);
  if (!parseWhatsAppOrgEnabled(config)) return [];
  return Object.keys(consentMap(config)).flatMap((userId) => {
    const phone = whatsAppSendablePhone(config, userId);
    return phone !== null
      ? [{ userId, phone, schedule: parseSummarySchedule(config, userId) }]
      : [];
  });
}

// ── Communication policy ────────────────────────────────────────────────────
// What a user agrees to (or declines) in the sign-in pop-up. An organisation
// can set its own text in tenants.config.communication_policy; a new version
// asks everyone again at their next sign-in.

export const COMMUNICATION_POLICY_CONFIG_KEY = "communication_policy";

export const CommunicationPolicySchema = z.object({
  version: z.string().min(1).max(32),
  text: z.string().min(1).max(20_000),
});
export type CommunicationPolicy = z.infer<typeof CommunicationPolicySchema>;

export const DEFAULT_COMMUNICATION_POLICY: CommunicationPolicy = {
  version: "2",
  text: [
    "OpenWind can send work notifications about your tickets on WhatsApp, to the number on your profile, if you agree.",
    "",
    "What we send: alerts when a High or Critical ticket is assigned to you, reopened, or mentions you; a reminder before a ticket's due date; and a ticket summary on the schedule you choose. An alert shows the ticket's short id, the alert type and the severity; your organisation can choose to include the ticket name.",
    "",
    "We do not send marketing. Messages come from the WhatsApp number your organisation uses for OpenWind.",
    "",
    "It is your choice. You can say no, and you can turn WhatsApp alerts off at any time in Settings → Notifications. Your alerts in OpenWind and by email do not change either way.",
  ].join("\n"),
};

/** The organisation's policy from a tenants.config value, or the default. */
export function parseCommunicationPolicy(config: unknown): CommunicationPolicy {
  const raw =
    config !== null && typeof config === "object"
      ? (config as Record<string, unknown>)[COMMUNICATION_POLICY_CONFIG_KEY]
      : undefined;
  const parsed = CommunicationPolicySchema.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_COMMUNICATION_POLICY;
}

export async function getCommunicationPolicy(
  db: DbOrTx,
  tenantId: string,
): Promise<CommunicationPolicy> {
  return parseCommunicationPolicy(await readConfig(db, tenantId, false));
}

// ── Erasure and purge (ADR-025 Decision 5) ──────────────────────────────────

/** The tenants.config keys that hold people's numbers or choices. */
export const WHATSAPP_PERSONAL_CONFIG_KEYS: readonly string[] = [
  WHATSAPP_CONSENT_CONFIG_KEY,
  WHATSAPP_SUMMARY_CONFIG_KEY,
];

/**
 * Removes one user's consent and summary entries from tenants.config (user
 * erasure), leaving every other key alone. Returns the number the user had
 * agreed to (null if none), so the caller can opt it out at NMS. Must run in
 * the caller's transaction; the read locks the row so a concurrent consent
 * write cannot slip in between.
 */
export async function removeWhatsAppUserEntries(
  db: DbOrTx,
  tenantId: string,
  userId: string,
): Promise<string | null> {
  const consent = await getWhatsAppConsent(db, tenantId, userId, {
    forUpdate: true,
  });
  await db
    .update(tenants)
    .set({
      config: sql`(COALESCE(config, '{}'::jsonb)
        #- ARRAY[${WHATSAPP_CONSENT_CONFIG_KEY}, ${userId}]::text[])
        #- ARRAY[${WHATSAPP_SUMMARY_CONFIG_KEY}, ${userId}]::text[]`,
      updatedAt: new Date(),
    })
    .where(eq(tenants.id, tenantId));
  return consent.phone;
}

/** "+919876543210" -> "+91******3210", for logs and audit snapshots. */
export function maskPhone(phone: string): string {
  return `${phone.slice(0, 3)}${"*".repeat(Math.max(0, phone.length - 7))}${phone.slice(-4)}`;
}
