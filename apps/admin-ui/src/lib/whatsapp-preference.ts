/**
 * Shapes of GET /preferences/whatsapp — shared by the sign-in consent pop-up
 * and Settings → Notifications.
 */

export type SummarySchedule =
  | { frequency: "off" }
  | { frequency: "daily"; time: string }
  | { frequency: "weekly"; time: string; dayOfWeek: number }
  | { frequency: "monthly"; time: string; dayOfMonth: number };

export interface WhatsAppPreference {
  /** Set up on the server and on for the organisation. */
  available: boolean;
  /** The organisation's own switch (an admin sets it). */
  orgEnabled: boolean;
  enabled: boolean;
  profilePhone: string | null;
  phone: string | null;
  updatedAt: string | null;
  senderNumber: string | null;
  policy: { version: string; text: string };
  /** The policy version the user agreed to; null = never agreed. */
  agreedPolicyVersion: string | null;
  /** The policy version the user said "No thanks" to; null = none. */
  declinedPolicyVersion: string | null;
  /** True while the sign-in pop-up should ask the user. */
  consentRequired: boolean;
  /**
   * A consent or number is stored, whatever `available` says: Settings then
   * keeps "Turn off", so the user can always withdraw.
   */
  consentStored: boolean;
  /** A withdrawal can opt the number out at NMS (server on, key saved). */
  optOutAvailable: boolean;
  summary: SummarySchedule | null;
  defaultSummaryCron: string;
  summaryTimezone: string;
}

export const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * The organisation's default schedule (a 5-field cron) as a schedule the
 * picker can show; null when it is not a plain daily/weekly/monthly time.
 */
export function scheduleFromCron(cron: string): SummarySchedule | null {
  const m = /^(\d{1,2}) (\d{1,2}) (\*|\d{1,2}) \* (\*|\d)$/.exec(cron.trim());
  if (!m) return null;
  const [, minute, hour, dom, dow] = m;
  const time = `${pad(Number(hour))}:${pad(Number(minute))}`;
  if (dom === "*" && dow === "*") return { frequency: "daily", time };
  if (dom === "*") return { frequency: "weekly", time, dayOfWeek: Number(dow) };
  if (dow === "*") {
    return { frequency: "monthly", time, dayOfMonth: Number(dom) };
  }
  return null;
}

/** "every Monday at 10:00", "every day at 09:00", "on day 1 of each month at 09:00". */
export function describeSchedule(schedule: SummarySchedule): string {
  switch (schedule.frequency) {
    case "off":
      return "off";
    case "daily":
      return `every day at ${schedule.time}`;
    case "weekly":
      return `every ${WEEKDAYS[schedule.dayOfWeek] ?? "week"} at ${schedule.time}`;
    case "monthly":
      return `on day ${schedule.dayOfMonth} of each month at ${schedule.time}`;
  }
}
