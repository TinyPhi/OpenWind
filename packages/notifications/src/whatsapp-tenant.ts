import { z } from "zod";
import { eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@platform/db";
import { tenants } from "@platform/db";

/**
 * Each user's consent to WhatsApp alerts, kept in tenants.config under
 * `whatsapp_consent.{userId}` (the same per-user-in-tenant pattern as
 * notif_prefs). A user turns it on in their own Settings → Notifications for
 * the number on their profile; it starts off. The number they agreed to is
 * stored with the consent, and every change is also written to
 * admin_audit_log as consent proof.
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
  // Version of the communication policy the user agreed to at sign-in;
  // absent on consent given before the sign-in pop-up existed.
  policyVersion: z.string().min(1).max(32).nullable().optional(),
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
// (Settings → Notifications), stored as tenants.config.whatsapp_enabled. On by
// default. Off = no alerts, no summaries, no consent pop-up; every user's
// consent is kept, so turning it back on resumes for them.

export const WHATSAPP_ENABLED_CONFIG_KEY = "whatsapp_enabled";

export function parseWhatsAppOrgEnabled(config: unknown): boolean {
  if (config === null || typeof config !== "object") return true;
  return (
    (config as Record<string, unknown>)[WHATSAPP_ENABLED_CONFIG_KEY] !== false
  );
}

export async function isWhatsAppEnabledForTenant(
  db: DbOrTx,
  tenantId: string,
): Promise<boolean> {
  return parseWhatsAppOrgEnabled(await readConfig(db, tenantId, false));
}

export async function setWhatsAppEnabledForTenant(
  db: DbOrTx,
  tenantId: string,
  enabled: boolean,
): Promise<void> {
  await db
    .update(tenants)
    .set({
      config: sql`jsonb_set(
        COALESCE(config, '{}'::jsonb),
        ARRAY[${WHATSAPP_ENABLED_CONFIG_KEY}],
        ${JSON.stringify(enabled)}::jsonb,
        true
      )`,
      updatedAt: new Date(),
    })
    .where(eq(tenants.id, tenantId));
}

/**
 * The users among `userIds` who have WhatsApp alerts on, with their number;
 * nobody while the organisation has WhatsApp turned off.
 */
export async function getWhatsAppRecipients(
  db: DbOrTx,
  tenantId: string,
  userIds: readonly string[],
): Promise<Array<{ userId: string; phone: string }>> {
  if (userIds.length === 0) return [];
  const config = await readConfig(db, tenantId, false);
  if (!parseWhatsAppOrgEnabled(config)) return [];
  return userIds.flatMap((userId) => {
    const consent = parseWhatsAppConsent(config, userId);
    return consent.enabled && consent.phone !== null
      ? [{ userId, phone: consent.phone }]
      : [];
  });
}

/**
 * Every user in the tenant who has WhatsApp alerts on, with their number;
 * nobody while the organisation has WhatsApp turned off.
 */
export async function getAllWhatsAppRecipients(
  db: DbOrTx,
  tenantId: string,
): Promise<Array<{ userId: string; phone: string }>> {
  const config = await readConfig(db, tenantId, false);
  if (!parseWhatsAppOrgEnabled(config)) return [];
  return Object.keys(consentMap(config)).flatMap((userId) => {
    const consent = parseWhatsAppConsent(config, userId);
    return consent.enabled && consent.phone !== null
      ? [{ userId, phone: consent.phone }]
      : [];
  });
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
    const consent = parseWhatsAppConsent(config, userId);
    return consent.enabled && consent.phone !== null
      ? [
          {
            userId,
            phone: consent.phone,
            schedule: parseSummarySchedule(config, userId),
          },
        ]
      : [];
  });
}

// ── Communication policy ────────────────────────────────────────────────────
// What a user agrees to at first sign-in. An organisation can set its own
// text in tenants.config.communication_policy; a new version asks everyone
// again at their next sign-in.

export const COMMUNICATION_POLICY_CONFIG_KEY = "communication_policy";

export const CommunicationPolicySchema = z.object({
  version: z.string().min(1).max(32),
  text: z.string().min(1).max(20_000),
});
export type CommunicationPolicy = z.infer<typeof CommunicationPolicySchema>;

export const DEFAULT_COMMUNICATION_POLICY: CommunicationPolicy = {
  version: "1",
  text: [
    "OpenWind sends work notifications about your tickets on WhatsApp, to the number on your profile.",
    "",
    "What we send: alerts when a High or Critical ticket is assigned to you, reopened, or mentions you; a reminder before a ticket's due date; and a ticket summary on the schedule you choose.",
    "",
    "We do not send marketing. Messages come from the organisation's official OpenWind WhatsApp number.",
    "",
    "Your organisation decides these communication rules. Contact your administrator about any change.",
  ].join("\n"),
};

export async function getCommunicationPolicy(
  db: DbOrTx,
  tenantId: string,
): Promise<CommunicationPolicy> {
  const config = await readConfig(db, tenantId, false);
  const raw =
    config !== null && typeof config === "object"
      ? (config as Record<string, unknown>)[COMMUNICATION_POLICY_CONFIG_KEY]
      : undefined;
  const parsed = CommunicationPolicySchema.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_COMMUNICATION_POLICY;
}

/** "+919876543210" -> "+91******3210", for logs. */
export function maskPhone(phone: string): string {
  return `${phone.slice(0, 3)}${"*".repeat(Math.max(0, phone.length - 7))}${phone.slice(-4)}`;
}
