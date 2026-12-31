import type React from "react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { fetchWithAuth, API_URL } from "../lib/api.js";
import { SettingsIconRow } from "./settings-icon-row.js";

/**
 * Settings → Notifications, admin only: whether WhatsApp ticket alerts include
 * the ticket name (ADR-025 OQ-5 (c)). Off by default: alerts then carry only
 * the ticket's short id, the alert type and the severity. Shown under the
 * organisation's WhatsApp switch.
 */

const PATH = `${API_URL}/admin/whatsapp-settings/ticket-name`;

function TagIcon(): React.ReactElement {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="20"
      height="20"
      fill="none"
      viewBox="0 0 24 24"
      strokeWidth="2"
      stroke="currentColor"
      aria-hidden="true"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M4 6h16M4 12h10M4 18h7"
      />
    </svg>
  );
}

export function WhatsAppTicketNameSetting({
  disabled,
}: {
  /** True while WhatsApp is off for the organisation or the server. */
  disabled: boolean;
}): React.ReactElement | null {
  const { t } = useTranslation();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void fetchWithAuth(PATH)
      .then((res) => {
        const data = (res as { data?: { enabled?: unknown } }).data;
        if (typeof data?.enabled === "boolean") setEnabled(data.enabled);
      })
      .catch(() => setEnabled(null));
  }, []);

  async function toggle(next: boolean): Promise<void> {
    setSaving(true);
    // Optimistic update — reverted if the request fails.
    setEnabled(next);
    try {
      await fetchWithAuth(PATH, {
        method: "PUT",
        body: JSON.stringify({ enabled: next }),
      });
    } catch {
      setEnabled(!next);
    } finally {
      setSaving(false);
    }
  }

  if (enabled === null) return null;

  return (
    <SettingsIconRow
      icon={<TagIcon />}
      iconBackground="var(--bg-tertiary)"
      iconColor="var(--text-primary)"
      title={t("whatsappSettings.ticketName")}
      hint={
        enabled
          ? t("whatsappSettings.ticketNameOn")
          : t("whatsappSettings.ticketNameOff")
      }
      control={
        <label className="settings-toggle">
          <input
            type="checkbox"
            aria-label={t("whatsappSettings.ticketName")}
            checked={enabled}
            disabled={saving || disabled}
            onChange={(e) => void toggle(e.target.checked)}
          />
          <span className="settings-toggle-track" />
        </label>
      }
    />
  );
}
