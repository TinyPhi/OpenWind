import React, { useMemo, useState } from "react";
import { fetchWithAuth, API_URL } from "../lib/api.js";
import {
  WEEKDAYS,
  describeSchedule,
  scheduleFromCron,
  type SummarySchedule,
  type WhatsAppPreference,
} from "../lib/whatsapp-preference.js";

/**
 * The user's own choice of when the WhatsApp ticket summary comes: daily,
 * weekly or monthly at a time (30-minute steps), or off. Until they choose,
 * the organisation's default applies and is shown as the starting choice.
 */

type Frequency = SummarySchedule["frequency"];

const TIMES = Array.from({ length: 48 }, (_, i) => {
  const h = String(Math.floor(i / 2)).padStart(2, "0");
  return `${h}:${i % 2 === 0 ? "00" : "30"}`;
});
const MONTH_DAYS = Array.from({ length: 28 }, (_, i) => i + 1);

const selectStyle: React.CSSProperties = {
  height: 36,
  padding: "0 10px",
  borderRadius: "var(--radius-md, 10px)",
  border: "1px solid var(--border-color)",
  background: "var(--bg-secondary)",
  color: "var(--text-primary)",
  fontSize: 14,
};

const fieldStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 4,
  fontSize: 12,
  color: "var(--text-secondary)",
};

function build(
  frequency: Frequency,
  time: string,
  dayOfWeek: number,
  dayOfMonth: number,
): SummarySchedule {
  switch (frequency) {
    case "off":
      return { frequency };
    case "daily":
      return { frequency, time };
    case "weekly":
      return { frequency, time, dayOfWeek };
    case "monthly":
      return { frequency, time, dayOfMonth };
  }
}

export function WhatsAppSummarySchedule({
  pref,
  onSaved,
  onError,
}: {
  pref: WhatsAppPreference;
  onSaved: (next: WhatsAppPreference) => void;
  onError: (message: string) => void;
}): React.ReactElement {
  const orgDefault = useMemo(
    () => scheduleFromCron(pref.defaultSummaryCron),
    [pref.defaultSummaryCron],
  );
  const start: SummarySchedule = pref.summary ??
    orgDefault ?? { frequency: "weekly", time: "10:00", dayOfWeek: 1 };

  const [frequency, setFrequency] = useState<Frequency>(start.frequency);
  const [time, setTime] = useState(
    start.frequency === "off" ? "09:00" : start.time,
  );
  const [dayOfWeek, setDayOfWeek] = useState(
    start.frequency === "weekly" ? start.dayOfWeek : 1,
  );
  const [dayOfMonth, setDayOfMonth] = useState(
    start.frequency === "monthly" ? start.dayOfMonth : 1,
  );
  const [saving, setSaving] = useState(false);

  const chosen = build(frequency, time, dayOfWeek, dayOfMonth);
  const unchanged =
    pref.summary !== null &&
    JSON.stringify(chosen) === JSON.stringify(pref.summary);

  async function save(): Promise<void> {
    setSaving(true);
    try {
      const res = (await fetchWithAuth(
        `${API_URL}/preferences/whatsapp/summary`,
        { method: "PUT", body: JSON.stringify(chosen) },
      )) as { data?: WhatsAppPreference };
      if (res.data) onSaved(res.data);
    } catch (err) {
      onError(
        err instanceof Error
          ? err.message
          : "Could not save. Please try again.",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
        <label style={fieldStyle}>
          How often
          <select
            aria-label="Summary frequency"
            style={selectStyle}
            value={frequency}
            disabled={saving}
            onChange={(e) => setFrequency(e.target.value as Frequency)}
          >
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
            <option value="off">Off</option>
          </select>
        </label>

        {frequency === "weekly" && (
          <label style={fieldStyle}>
            Day
            <select
              aria-label="Summary day of the week"
              style={selectStyle}
              value={dayOfWeek}
              disabled={saving}
              onChange={(e) => setDayOfWeek(Number(e.target.value))}
            >
              {WEEKDAYS.map((day, i) => (
                <option key={day} value={i}>
                  {day}
                </option>
              ))}
            </select>
          </label>
        )}

        {frequency === "monthly" && (
          <label style={fieldStyle}>
            Date
            <select
              aria-label="Summary day of the month"
              style={selectStyle}
              value={dayOfMonth}
              disabled={saving}
              onChange={(e) => setDayOfMonth(Number(e.target.value))}
            >
              {MONTH_DAYS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </label>
        )}

        {frequency !== "off" && (
          <label style={fieldStyle}>
            Time
            <select
              aria-label="Summary time"
              style={selectStyle}
              value={time}
              disabled={saving}
              onChange={(e) => setTime(e.target.value)}
            >
              {TIMES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </label>
        )}

        <div style={{ display: "flex", alignItems: "flex-end" }}>
          <button
            type="button"
            className="btn btn-primary"
            disabled={saving || unchanged}
            onClick={() => void save()}
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>

      <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
        {pref.summary === null
          ? `Organisation default: ${orgDefault ? describeSchedule(orgDefault) : "set by your administrator"}.`
          : `Your summary comes ${describeSchedule(pref.summary)}.`}{" "}
        Times are in {pref.summaryTimezone}. Nothing is sent when you have no
        open, due or changed tickets.
      </span>
    </div>
  );
}
