import type React from "react";
import { useEffect, useState, useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  applyTheme,
  applyAccent,
  getSavedTheme,
  getSavedAccent,
  ACCENT_COLORS,
  makeCustomAccent,
  hslToHex,
  type ThemeMode,
  type AccentColor,
} from "../lib/theme.js";
import {
  useLocale,
  SUPPORTED_LANGUAGES,
  isTranslatedLanguage,
} from "../lib/language.js";
import { fetchWithAuth, API_URL } from "../lib/api.js";
import { userManager } from "../authProvider.js";
import { WhatsAppAlertsSection } from "../components/whatsapp-alerts-section.js";
import { WhatsAppTicketNameSetting } from "../components/whatsapp-ticket-name-setting.js";
import { SettingsIconRow } from "../components/settings-icon-row.js";
import {
  WhatsAppCredentialsForm,
  type OrgWhatsAppSettings,
} from "../components/whatsapp-credentials-form.js";
import { OutboundDataRegisterSection } from "../components/outbound-data-register-section.js";
import { rolesFromProfile } from "../lib/identity-claims.js";

type ModuleRow = {
  slug: string;
  name: string;
  isVisible: boolean;
};

type SettingsTab =
  | "appearance"
  | "language"
  | "organization"
  | "notifications"
  | "templates"
  | "data-register";

const TIMEZONES =
  typeof Intl !== "undefined" && typeof Intl.supportedValuesOf === "function"
    ? Intl.supportedValuesOf("timeZone")
    : [
        "UTC",
        "America/New_York",
        "America/Chicago",
        "America/Denver",
        "America/Los_Angeles",
        "Europe/London",
        "Europe/Paris",
        "Europe/Berlin",
        "Asia/Kolkata",
        "Asia/Tokyo",
        "Asia/Singapore",
        "Australia/Sydney",
      ];

const LANGUAGE_NAMES: Record<string, string> = {
  en: "English",
  hi: "हिन्दी",
  mr: "मराठी",
  bn: "বাংলা",
  ta: "தமிழ்",
  te: "తెలుగు",
  kn: "ಕನ್ನಡ",
  fr: "Français",
  de: "Deutsch",
  it: "Italiano",
  es: "Español",
};

export function Settings(): React.ReactElement {
  const { t } = useTranslation();
  const [theme, setTheme] = useState<ThemeMode>(getSavedTheme);
  const [accent, setAccent] = useState<AccentColor>(getSavedAccent);
  const { locale, changeLocale } = useLocale();

  const [activeTab, setActiveTab] = useState<SettingsTab>("appearance");

  const [isAdmin, setIsAdmin] = useState(false);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [templateModules, setTemplateModules] = useState<ModuleRow[]>([]);
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const [togglingSlug, setTogglingSlug] = useState<string | null>(null);

  const [outboundEnabled, setOutboundEnabled] = useState(false);
  const [outboundLoading, setOutboundLoading] = useState(false);
  const [outboundToggling, setOutboundToggling] = useState(false);

  // WhatsApp notifications for the whole organisation (admin switch and the
  // organisation's own provider key, sender and templates).
  const [orgWhatsApp, setOrgWhatsApp] = useState<OrgWhatsAppSettings | null>(
    null,
  );
  const [orgWhatsAppToggling, setOrgWhatsAppToggling] = useState(false);
  const [orgWhatsAppError, setOrgWhatsAppError] = useState<string | null>(null);

  const [defaultTimezone, setDefaultTimezone] = useState<string>("");
  const [timezoneLoading, setTimezoneLoading] = useState(false);
  const [timezoneSaving, setTimezoneSaving] = useState(false);
  const [timezoneError, setTimezoneError] = useState<string | null>(null);
  const timezoneDirtyRef = useRef(false);
  const [memberDetailsVisible, setMemberDetailsVisible] = useState(true);
  const [memberDetailsSaving, setMemberDetailsSaving] = useState(false);
  const [memberDetailsError, setMemberDetailsError] = useState<string | null>(
    null,
  );

  useEffect(() => {
    setTimezoneLoading(true);
    void fetchWithAuth(`${API_URL}/admin/tenant-settings`)
      .then((res) => {
        const data = (
          res as {
            data?: {
              defaultTimezone?: string | null;
              memberDetailsVisible?: boolean;
            };
          }
        ).data;
        setMemberDetailsVisible(data?.memberDetailsVisible !== false);
        if (timezoneDirtyRef.current) return;
        setDefaultTimezone(data?.defaultTimezone ?? "");
      })
      .catch(() => {
        // Fallback gracefully if not yet created or configured
      })
      .finally(() => setTimezoneLoading(false));
  }, []);

  async function handleMemberDetailsChange(next: boolean): Promise<void> {
    if (!isAdmin) return;
    setMemberDetailsVisible(next);
    setMemberDetailsSaving(true);
    setMemberDetailsError(null);
    try {
      await fetchWithAuth(`${API_URL}/admin/tenant-settings`, {
        method: "PATCH",
        body: JSON.stringify({ memberDetailsVisible: next }),
      });
    } catch (err) {
      setMemberDetailsVisible(!next);
      setMemberDetailsError(
        err instanceof Error
          ? err.message
          : t("settings.memberDetailsSaveFailed"),
      );
    } finally {
      setMemberDetailsSaving(false);
    }
  }

  async function handleTimezoneChange(nextTz: string): Promise<void> {
    if (!isAdmin) return;
    timezoneDirtyRef.current = true;
    const prev = defaultTimezone;
    setDefaultTimezone(nextTz);
    setTimezoneSaving(true);
    setTimezoneError(null);
    try {
      await fetchWithAuth(`${API_URL}/admin/tenant-settings`, {
        method: "PATCH",
        body: JSON.stringify({ defaultTimezone: nextTz || null }),
      });
    } catch (err) {
      setDefaultTimezone(prev);
      setTimezoneError(
        err instanceof Error ? err.message : t("settings.failedToSaveTimezone"),
      );
    } finally {
      setTimezoneSaving(false);
    }
  }

  useEffect(() => {
    void userManager.getUser().then((u) => {
      if (!u) {
        setRoleLoaded(true);
        return;
      }
      const roles = rolesFromProfile(u.profile);
      setIsAdmin(roles.includes("admin"));
      setRoleLoaded(true);
    });
  }, []);

  // Fall back to Appearance if the active tab is admin-only and the user
  // turns out not to be an admin (or role hasn't loaded yet).
  useEffect(() => {
    if (
      !isAdmin &&
      activeTab !== "appearance" &&
      activeTab !== "language" &&
      activeTab !== "organization" &&
      activeTab !== "notifications"
    ) {
      setActiveTab("appearance");
    }
  }, [isAdmin, activeTab]);

  useEffect(() => {
    if (!roleLoaded || !isAdmin) return;
    setTemplatesLoading(true);
    void fetchWithAuth(`${API_URL}/modules?includeHidden=true`)
      .then((res) => {
        const list = (res as { data?: ModuleRow[] }).data ?? [];
        setTemplateModules(list);
      })
      .finally(() => setTemplatesLoading(false));
  }, [roleLoaded, isAdmin]);

  useEffect(() => {
    if (!roleLoaded || !isAdmin) return;
    setOutboundLoading(true);
    void fetchWithAuth(`${API_URL}/admin/platform-settings`)
      .then((res) => {
        const data = (
          res as { data?: { outboundNotificationsEnabled?: boolean } }
        ).data;
        setOutboundEnabled(data?.outboundNotificationsEnabled ?? false);
      })
      .finally(() => setOutboundLoading(false));
  }, [roleLoaded, isAdmin]);

  useEffect(() => {
    if (!roleLoaded || !isAdmin) return;
    void fetchWithAuth(`${API_URL}/admin/whatsapp-settings`)
      .then((res) => {
        const data = (res as { data?: OrgWhatsAppSettings }).data;
        if (data) setOrgWhatsApp(data);
      })
      .catch(() => setOrgWhatsApp(null));
  }, [roleLoaded, isAdmin]);

  async function toggleOrgWhatsApp(next: boolean): Promise<void> {
    if (!orgWhatsApp) return;
    setOrgWhatsAppToggling(true);
    setOrgWhatsAppError(null);
    // Optimistic update — reverted if the request fails, with the API's
    // message so the admin knows why.
    setOrgWhatsApp({ ...orgWhatsApp, enabled: next });
    try {
      await fetchWithAuth(`${API_URL}/admin/whatsapp-settings`, {
        method: "PUT",
        body: JSON.stringify({ enabled: next }),
      });
    } catch (err) {
      setOrgWhatsApp({ ...orgWhatsApp, enabled: !next });
      setOrgWhatsAppError(
        err instanceof Error && err.message
          ? err.message
          : t("whatsappSettings.orgSaveFailed"),
      );
    } finally {
      setOrgWhatsAppToggling(false);
    }
  }

  async function toggleOutboundNotifications(next: boolean): Promise<void> {
    setOutboundToggling(true);
    // Optimistic update — reverted if the request fails.
    setOutboundEnabled(next);
    try {
      await fetchWithAuth(`${API_URL}/admin/platform-settings`, {
        method: "PATCH",
        body: JSON.stringify({ outboundNotificationsEnabled: next }),
      });
    } catch {
      setOutboundEnabled(!next);
    } finally {
      setOutboundToggling(false);
    }
  }

  async function toggleVisibility(slug: string, next: boolean): Promise<void> {
    setTogglingSlug(slug);
    // Optimistic update — reverted if the request fails.
    setTemplateModules((list) =>
      list.map((m) => (m.slug === slug ? { ...m, isVisible: next } : m)),
    );
    try {
      await fetchWithAuth(`${API_URL}/modules/${slug}/visibility`, {
        method: "PATCH",
        body: JSON.stringify({ isVisible: next }),
      });
    } catch {
      setTemplateModules((list) =>
        list.map((m) => (m.slug === slug ? { ...m, isVisible: !next } : m)),
      );
    } finally {
      setTogglingSlug(null);
    }
  }

  function handleTheme(mode: ThemeMode): void {
    setTheme(mode);
    applyTheme(mode);
  }

  function handleAccent(color: AccentColor): void {
    setAccent(color);
    applyAccent(color);
  }

  function handleCustomAccent(hex: string): void {
    const custom = makeCustomAccent(hex);
    setAccent(custom);
    applyAccent(custom);
  }

  const tabs: Array<{
    id: SettingsTab;
    label: string;
    icon: React.ReactNode;
  }> = [
    {
      id: "appearance",
      label: t("settings.tabAppearance"),
      icon: (
        <svg
          xmlns="http://www.w3.org/2000/svg"
          fill="none"
          viewBox="0 0 24 24"
          strokeWidth="2"
          stroke="currentColor"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M12 3v2.25m6.364.386-1.591 1.591M21 12h-2.25m-.386 6.364-1.591-1.591M12 18.75V21m-4.773-4.227-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0Z"
          />
        </svg>
      ),
    },
    {
      id: "language" as const,
      label: t("settings.tabLanguage"),
      icon: (
        <svg
          xmlns="http://www.w3.org/2000/svg"
          fill="none"
          viewBox="0 0 24 24"
          strokeWidth="2"
          stroke="currentColor"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="m10.5 21 5.25-11.25L21 21m-9-3h7.5M3 5.621a48.474 48.474 0 0 1 6-.371m0 0c1.12 0 2.233.038 3.334.114M9 5.25V3m3.334 2.364C11.176 10.658 7.69 15.08 3 17.502m9.334-12.138c.896.061 1.785.147 2.666.257m-4.589 8.495a18.023 18.023 0 0 1-3.827-5.802"
          />
        </svg>
      ),
    },
    {
      id: "organization" as const,
      label: t("settings.tabOrganization", "Organization"),
      icon: (
        <svg
          xmlns="http://www.w3.org/2000/svg"
          fill="none"
          viewBox="0 0 24 24"
          strokeWidth="2"
          stroke="currentColor"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M3.75 21h16.5M4.5 3h15M5.25 3v18m13.5-18v18M9 6.75h1.5m-1.5 3h1.5m-1.5 3h1.5m3-6H15m-1.5 3H15m-1.5 3H15M9 21v-3.375c0-.621.504-1.125 1.125-1.125h3.75c.621 0 1.125.504 1.125 1.125V21"
          />
        </svg>
      ),
    },
    {
      id: "notifications" as const,
      label: t("settings.tabNotifications"),
      icon: (
        <svg
          xmlns="http://www.w3.org/2000/svg"
          fill="none"
          viewBox="0 0 24 24"
          strokeWidth="2"
          stroke="currentColor"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M14.857 17.082a23.848 23.848 0 0 0 5.454-1.31A8.967 8.967 0 0 1 18 9.75V9A6 6 0 0 0 6 9v.75a8.967 8.967 0 0 1-2.312 6.022c1.733.64 3.56 1.085 5.455 1.31m5.714 0a24.255 24.255 0 0 1-5.714 0m5.714 0a3 3 0 1 1-5.714 0"
          />
        </svg>
      ),
    },
    ...(isAdmin
      ? [
          {
            id: "templates" as const,
            label: t("settings.tabTemplates"),
            icon: (
              <svg
                xmlns="http://www.w3.org/2000/svg"
                fill="none"
                viewBox="0 0 24 24"
                strokeWidth="2"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M3.75 6A2.25 2.25 0 0 1 6 3.75h2.25A2.25 2.25 0 0 1 10.5 6v2.25a2.25 2.25 0 0 1-2.25 2.25H6a2.25 2.25 0 0 1-2.25-2.25V6ZM3.75 15.75A2.25 2.25 0 0 1 6 13.5h2.25a2.25 2.25 0 0 1 2.25 2.25V18a2.25 2.25 0 0 1-2.25 2.25H6A2.25 2.25 0 0 1 3.75 18v-2.25ZM13.5 6a2.25 2.25 0 0 1 2.25-2.25H18A2.25 2.25 0 0 1 20.25 6v2.25A2.25 2.25 0 0 1 18 10.5h-2.25a2.25 2.25 0 0 1-2.25-2.25V6ZM13.5 15.75a2.25 2.25 0 0 1 2.25-2.25H18a2.25 2.25 0 0 1 2.25 2.25V18A2.25 2.25 0 0 1 18 20.25h-2.25A2.25 2.25 0 0 1 13.5 18v-2.25Z"
                />
              </svg>
            ),
          },
          {
            id: "data-register" as const,
            label: t("settings.tabDataRegister"),
            icon: (
              <svg
                xmlns="http://www.w3.org/2000/svg"
                fill="none"
                viewBox="0 0 24 24"
                strokeWidth="2"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M9 12.75 11.25 15 15 9.75m-3-7.036A11.959 11.959 0 0 1 3.598 6 11.99 11.99 0 0 0 3 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285Z"
                />
              </svg>
            ),
          },
        ]
      : []),
  ];

  return (
    <div className="settings-page" style={{ animation: "fadeIn 0.3s ease" }}>
      <section className="data-panel settings-section">
        <div className="settings-tabs" role="tablist">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              className={`settings-tab ${activeTab === tab.id ? "settings-tab-active" : ""}`}
              onClick={() => setActiveTab(tab.id)}
            >
              <span className="settings-tab-icon">{tab.icon}</span>
              {tab.label}
            </button>
          ))}
        </div>

        {activeTab === "appearance" && (
          <div className="settings-section-body">
            {/* Theme toggle */}
            <div className="settings-field">
              <div className="settings-field-label">
                <span>{t("settings.colorMode")}</span>
                <span className="settings-field-hint">
                  {t("settings.colorModeHint")}
                </span>
              </div>
              <div className="theme-toggle-group">
                <button
                  className={`theme-option ${theme === "dark" ? "active" : ""}`}
                  onClick={() => handleTheme("dark")}
                  aria-pressed={theme === "dark"}
                >
                  <span className="theme-option-icon">
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      fill="none"
                      viewBox="0 0 24 24"
                      strokeWidth="2"
                      stroke="currentColor"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M21.752 15.002A9.72 9.72 0 0 1 18 15.75c-5.385 0-9.75-4.365-9.75-9.75 0-1.33.266-2.597.748-3.752A9.753 9.753 0 0 0 3 11.25C3 16.635 7.365 21 12.75 21a9.753 9.753 0 0 0 9.002-5.998Z"
                      />
                    </svg>
                  </span>
                  {t("settings.dark")}
                </button>
                <button
                  className={`theme-option ${theme === "light" ? "active" : ""}`}
                  onClick={() => handleTheme("light")}
                  aria-pressed={theme === "light"}
                >
                  <span className="theme-option-icon">
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      fill="none"
                      viewBox="0 0 24 24"
                      strokeWidth="2"
                      stroke="currentColor"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M12 3v2.25m6.364.386-1.591 1.591M21 12h-2.25m-.386 6.364-1.591-1.591M12 18.75V21m-4.773-4.227-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0Z"
                      />
                    </svg>
                  </span>
                  {t("settings.light")}
                </button>
              </div>
            </div>

            {/* Accent color */}
            <div className="settings-field">
              <div className="settings-field-label">
                <span>{t("settings.accentColor")}</span>
                <span className="settings-field-hint">
                  {t("settings.accentColorHint")}
                </span>
              </div>
              <div className="color-palette">
                {ACCENT_COLORS.map((color) => (
                  <button
                    key={color.id}
                    className={`color-swatch ${accent.id === color.id ? "selected" : ""}`}
                    title={color.label}
                    aria-label={color.label}
                    aria-pressed={accent.id === color.id}
                    onClick={() => handleAccent(color)}
                    style={
                      {
                        "--swatch-color": `hsl(${color.h}, ${color.s}%, ${color.l}%)`,
                      } as React.CSSProperties
                    }
                  />
                ))}
                <label
                  className={`color-swatch color-swatch-custom ${accent.id === "custom" ? "selected" : ""}`}
                  title={t("settings.customColor")}
                  aria-label={t("settings.customColor")}
                  style={
                    {
                      "--swatch-color": `hsl(${accent.h}, ${accent.s}%, ${accent.l}%)`,
                      background:
                        accent.id === "custom"
                          ? `hsl(${accent.h}, ${accent.s}%, ${accent.l}%)`
                          : undefined,
                    } as React.CSSProperties
                  }
                >
                  <input
                    type="color"
                    value={hslToHex(accent.h, accent.s, accent.l)}
                    onChange={(e) => handleCustomAccent(e.target.value)}
                    aria-label={t("settings.pickCustomColor")}
                  />
                </label>
              </div>
              <div className="color-preview">
                <span className="color-preview-name">{accent.label}</span>
                <span
                  className="color-preview-swatch"
                  style={{
                    background: `hsl(${accent.h}, ${accent.s}%, ${accent.l}%)`,
                  }}
                />
              </div>
            </div>
          </div>
        )}
        {/* Notifications — every user (their own WhatsApp alerts); the
            outbound row is admin only. Global kill switch for the outbound
            email/SMS/WhatsApp handoff
            (docs/specs/outbound-notifications-kill-switch.md). Not
            per-tenant: the failure mode this exists for (the external
            delivery service itself being down/misbehaving) affects every
            tenant identically. In-app notifications are unaffected either
            way. */}
        {activeTab === "notifications" && (
          <div className="settings-section-body">
            {isAdmin &&
              (outboundLoading ? (
                <div className="settings-field">
                  <span className="settings-field-hint">
                    {t("settings.loadingNotifications")}
                  </span>
                </div>
              ) : (
                <SettingsIconRow
                  first
                  icon={
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      width="20"
                      height="20"
                      fill="none"
                      viewBox="0 0 24 24"
                      strokeWidth="2"
                      stroke="currentColor"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M15.75 9V5.25A2.25 2.25 0 0 0 13.5 3h-6a2.25 2.25 0 0 0-2.25 2.25v13.5A2.25 2.25 0 0 0 7.5 21h6a2.25 2.25 0 0 0 2.25-2.25V15m3 0 3-3m0 0-3-3m3 3H9"
                      />
                    </svg>
                  }
                  iconBackground="var(--bg-tertiary)"
                  iconColor="var(--text-primary)"
                  title={t("settings.outboundNotifications")}
                  hint={
                    outboundEnabled
                      ? t("settings.outboundEnabled")
                      : t("settings.outboundDisabled")
                  }
                  control={
                    <label className="settings-toggle">
                      <input
                        type="checkbox"
                        checked={outboundEnabled}
                        disabled={outboundToggling}
                        onChange={(e) =>
                          void toggleOutboundNotifications(e.target.checked)
                        }
                      />
                      <span className="settings-toggle-track" />
                    </label>
                  }
                />
              ))}
            {/* Admin: WhatsApp notifications on or off for the whole
                organisation (alerts, summaries and the consent pop-up). */}
            {isAdmin && orgWhatsApp && (
              <SettingsIconRow
                icon={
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
                      d="M3.5 20.5l1.3-4.1A8.5 8.5 0 1 1 8 19.4l-4.5 1.1Z"
                    />
                  </svg>
                }
                iconBackground="#25D366"
                iconColor="#fff"
                title={t("whatsappSettings.orgTitle")}
                hint={
                  !orgWhatsApp.serverAvailable
                    ? t("whatsappSettings.orgServerUnavailable")
                    : orgWhatsApp.credentials === null
                      ? t("whatsappSettings.orgNeedsProvider")
                      : orgWhatsApp.enabled
                        ? t("whatsappSettings.orgOn")
                        : t("whatsappSettings.orgOff")
                }
                control={
                  <label className="settings-toggle">
                    <input
                      type="checkbox"
                      aria-label={t("whatsappSettings.orgTitle")}
                      checked={orgWhatsApp.enabled}
                      disabled={
                        orgWhatsAppToggling ||
                        !orgWhatsApp.serverAvailable ||
                        orgWhatsApp.credentials === null
                      }
                      onChange={(e) => void toggleOrgWhatsApp(e.target.checked)}
                    />
                    <span className="settings-toggle-track" />
                  </label>
                }
              >
                {orgWhatsAppError && (
                  <p
                    role="alert"
                    style={{
                      color: "var(--error-color, #e53935)",
                      fontSize: 12,
                      margin: 0,
                    }}
                  >
                    {orgWhatsAppError}
                  </p>
                )}
              </SettingsIconRow>
            )}
            {/* Admin: the organisation's own NMS key (write-only), sender
                number and template mapping (ADR-025 Decision 6). */}
            {isAdmin &&
              orgWhatsApp &&
              orgWhatsApp.credentialsCanBeSaved !== false && (
                <WhatsAppCredentialsForm
                  credentials={orgWhatsApp.credentials}
                  onSaved={setOrgWhatsApp}
                />
              )}
            {isAdmin && orgWhatsApp && (
              <WhatsAppTicketNameSetting
                disabled={!orgWhatsApp.serverAvailable || !orgWhatsApp.enabled}
              />
            )}
            {/* Each user's own WhatsApp alerts and ticket summary; reloads
                when the admin switch changes. */}
            <WhatsAppAlertsSection
              key={orgWhatsApp ? String(orgWhatsApp.enabled) : "user"}
            />
          </div>
        )}

        {activeTab === "language" && (
          <div className="settings-section-body">
            <div className="settings-field">
              <div className="settings-field-label">
                <span>{t("settings.displayLanguage")}</span>
                <span className="settings-field-hint">
                  {t("settings.displayLanguageHint")}
                </span>
              </div>
              <div
                className="language-list"
                role="listbox"
                aria-label={t("settings.selectDisplayLanguage")}
              >
                {SUPPORTED_LANGUAGES.map((lng) => {
                  const isTranslated = isTranslatedLanguage(lng);
                  return (
                    <button
                      key={lng}
                      type="button"
                      role="option"
                      aria-selected={locale === lng}
                      aria-disabled={!isTranslated}
                      disabled={!isTranslated}
                      className={`language-option ${locale === lng ? "language-option-active" : ""} ${!isTranslated ? "language-option-disabled" : ""}`}
                      onClick={() => {
                        if (isTranslated) {
                          void changeLocale(lng);
                        }
                      }}
                    >
                      <span className="language-option-name">
                        {LANGUAGE_NAMES[lng] ?? lng}
                      </span>
                      {!isTranslated && (
                        <span className="language-option-badge">
                          {t("settings.comingSoon")}
                        </span>
                      )}
                      {locale === lng && (
                        <svg
                          xmlns="http://www.w3.org/2000/svg"
                          fill="none"
                          viewBox="0 0 24 24"
                          strokeWidth="2.5"
                          stroke="currentColor"
                          style={{ width: 16, height: 16, flexShrink: 0 }}
                          aria-hidden="true"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            d="m4.5 12.75 6 6 9-13.5"
                          />
                        </svg>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* Organization — default timezone (#1158) */}
        {activeTab === "organization" && (
          <div className="settings-section-body">
            {isAdmin && (
              <div
                className="settings-field"
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "16px",
                }}
              >
                <div className="settings-field-label">
                  <span>{t("settings.memberDetails")}</span>
                  <span className="settings-field-hint">
                    {t("settings.memberDetailsHint")}
                  </span>
                  {memberDetailsError && (
                    <span role="alert">{memberDetailsError}</span>
                  )}
                </div>
                <input
                  type="checkbox"
                  aria-label={t("settings.memberDetails")}
                  checked={memberDetailsVisible}
                  disabled={timezoneLoading || memberDetailsSaving}
                  onChange={(e) =>
                    void handleMemberDetailsChange(e.target.checked)
                  }
                />
              </div>
            )}
            <div
              className="settings-field"
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "16px",
              }}
            >
              <div className="settings-field-label">
                <span>{t("settings.defaultTimezone", "Default Timezone")}</span>
                <span className="settings-field-hint">
                  {t(
                    "settings.defaultTimezoneHint",
                    "The organization default timezone used for schedule rules and on-call rotations.",
                  )}
                </span>
              </div>
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "flex-end",
                }}
              >
                <select
                  aria-label={t("settings.defaultTimezone", "Default Timezone")}
                  className="settings-select"
                  disabled={!isAdmin || timezoneLoading || timezoneSaving}
                  value={defaultTimezone}
                  onChange={(e) => void handleTimezoneChange(e.target.value)}
                  style={{
                    padding: "6px 12px",
                    borderRadius: "6px",
                    border: "1px solid var(--border-color, #ccc)",
                    background: "var(--bg-primary, #fff)",
                    color: "var(--text-primary, #000)",
                  }}
                >
                  <option value="">
                    {t("settings.defaultTimezoneUtc", "UTC (System Default)")}
                  </option>
                  {TIMEZONES.map((tz) => (
                    <option key={tz} value={tz}>
                      {tz}
                    </option>
                  ))}
                </select>
                {timezoneError && (
                  <div
                    style={{
                      color: "var(--error-color, #e53935)",
                      fontSize: 12,
                      marginTop: 4,
                    }}
                  >
                    {timezoneError}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Templates — admin only. Global, platform-wide toggle for which
            templates appear in every tenant's Templates page. */}
        {activeTab === "templates" && isAdmin && (
          <div className="settings-section-body">
            {templatesLoading ? (
              <div className="settings-field">
                <span className="settings-field-hint">
                  {t("settings.loadingTemplates")}
                </span>
              </div>
            ) : (
              templateModules.map((m) => (
                <div
                  className="settings-field"
                  key={m.slug}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "16px",
                  }}
                >
                  <div className="settings-field-label">
                    <span>{m.name}</span>
                    <span className="settings-field-hint">
                      {m.isVisible
                        ? t("settings.templateVisible")
                        : t("settings.templateHidden")}
                    </span>
                  </div>
                  <label className="settings-toggle">
                    <input
                      type="checkbox"
                      checked={m.isVisible}
                      disabled={togglingSlug === m.slug}
                      onChange={(e) =>
                        void toggleVisibility(m.slug, e.target.checked)
                      }
                    />
                    <span className="settings-toggle-track" />
                  </label>
                </div>
              ))
            )}
          </div>
        )}
        {activeTab === "data-register" && isAdmin && (
          <OutboundDataRegisterSection />
        )}
      </section>
    </div>
  );
}
