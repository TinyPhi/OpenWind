import type React from "react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { fetchWithAuth, API_URL } from "../lib/api.js";

/**
 * Settings → Notifications (admin): the organisation's own WhatsApp provider
 * settings (ADR-025 Decisions 6, 7, 9) — its NMS project key, the sender
 * number it chose at NMS, and which approved template each alert uses.
 *
 * The key is write-only: the API never returns it, not even masked, so this
 * form only shows that one is saved and when. Leaving the key blank on a
 * later save keeps the saved one.
 */

export interface OrgWhatsAppTemplate {
  templateId: string;
  language: string;
  variables: string[];
  button?: string;
}

export interface OrgWhatsAppCredentials {
  provider: string;
  keySet: true;
  senderNumber: string;
  templates: Record<string, OrgWhatsAppTemplate>;
  createdAt: string;
  updatedAt: string;
}

export interface OrgWhatsAppSettings {
  enabled: boolean;
  serverAvailable: boolean;
  /** False when the server cannot encrypt a key; missing from an older API means it can. */
  credentialsCanBeSaved?: boolean;
  credentials: OrgWhatsAppCredentials | null;
}

/** The answer to saving the credentials. */
interface SavedCredentialsSettings extends OrgWhatsAppSettings {
  /** Users who had WhatsApp on before the key just saved; 0 when none was sent. */
  consentsBeforeKey?: number;
}

// The alerts an organisation can map, with the values each can use. The API
// validates the mapping (packages/notifications whatsapp-credentials.ts); this
// list only labels the form.
const TICKET_VALUES =
  "ticket.name, ticket.short_id, ticket.severity, ticket.link, sla.status";
const ALERTS: ReadonlyArray<{ key: string; labelKey: string; values: string }> =
  [
    {
      key: "ticket.assigned",
      labelKey: "whatsappSettings.alerts.assigned",
      values: TICKET_VALUES,
    },
    {
      key: "ticket.reopened",
      labelKey: "whatsappSettings.alerts.reopened",
      values: TICKET_VALUES,
    },
    {
      key: "ticket.sla",
      labelKey: "whatsappSettings.alerts.dueDate",
      values: TICKET_VALUES,
    },
    {
      key: "ticket.mentioned",
      labelKey: "whatsappSettings.alerts.mentioned",
      values: TICKET_VALUES,
    },
    {
      key: "ticket.bundle",
      labelKey: "whatsappSettings.alerts.bundle",
      values:
        "bundle.total, bundle.ticket_count, bundle.ticket_ids, bundle.assigned, bundle.reopened, bundle.due, bundle.mentioned",
    },
    {
      key: "ticket.summary",
      labelKey: "whatsappSettings.alerts.summary",
      values:
        "summary.date, summary.open, summary.high, summary.overdue, summary.due_period, summary.due_upcoming, summary.due_count, summary.period, summary.new_assigned, summary.severity_up",
    },
  ];

interface TemplateRow {
  templateId: string;
  language: string;
  variables: string;
  button: string;
}

function toRows(
  templates: Record<string, OrgWhatsAppTemplate> | undefined,
): Record<string, TemplateRow> {
  return Object.fromEntries(
    ALERTS.map(({ key }) => {
      const t = templates?.[key];
      return [
        key,
        {
          templateId: t?.templateId ?? "",
          language: t?.language ?? "",
          variables: t?.variables.join(", ") ?? "",
          button: t?.button ?? "",
        },
      ];
    }),
  );
}

// A row with no template name is left out: that alert is not sent.
function fromRows(
  rows: Record<string, TemplateRow>,
): Record<string, OrgWhatsAppTemplate> {
  const out: Record<string, OrgWhatsAppTemplate> = {};
  for (const { key } of ALERTS) {
    const row = rows[key];
    if (!row || row.templateId.trim() === "") continue;
    out[key] = {
      templateId: row.templateId.trim(),
      language: row.language.trim(),
      variables: row.variables
        .split(",")
        .map((v) => v.trim())
        .filter((v) => v !== ""),
      ...(row.button.trim() !== "" ? { button: row.button.trim() } : {}),
    };
  }
  return out;
}

export function WhatsAppCredentialsForm({
  credentials,
  onSaved,
}: {
  credentials: OrgWhatsAppCredentials | null;
  onSaved: (settings: OrgWhatsAppSettings) => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const [apiKey, setApiKey] = useState("");
  const [senderNumber, setSenderNumber] = useState(
    credentials?.senderNumber ?? "",
  );
  const [rows, setRows] = useState(() => toRows(credentials?.templates));
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Users opted in with an earlier key, to warn about after saving a new one.
  const [earlierConsents, setEarlierConsents] = useState(0);

  function setRow(key: string, field: keyof TemplateRow, value: string): void {
    setRows((prev) => ({
      ...prev,
      [key]: { ...(prev[key] as TemplateRow), [field]: value },
    }));
  }

  async function save(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    setEarlierConsents(0);
    try {
      const res = (await fetchWithAuth(
        `${API_URL}/admin/whatsapp-settings/credentials`,
        {
          method: "PUT",
          body: JSON.stringify({
            ...(apiKey.trim() !== "" ? { apiKey: apiKey.trim() } : {}),
            senderNumber: senderNumber.trim(),
            templates: fromRows(rows),
          }),
        },
      )) as { data?: SavedCredentialsSettings };
      // Never kept in the form after a save.
      setApiKey("");
      if (res.data) onSaved(res.data);
      setNotice(t("whatsappSettings.saved"));
      setEarlierConsents(res.data?.consentsBeforeKey ?? 0);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("whatsappSettings.saveFailed"),
      );
    } finally {
      setBusy(false);
    }
  }

  async function remove(): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    setEarlierConsents(0);
    try {
      const res = (await fetchWithAuth(
        `${API_URL}/admin/whatsapp-settings/credentials`,
        { method: "DELETE" },
      )) as { data?: OrgWhatsAppSettings };
      setApiKey("");
      setSenderNumber("");
      setRows(toRows(undefined));
      setConfirmRemove(false);
      if (res.data) onSaved(res.data);
      setNotice(t("whatsappSettings.removed"));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("whatsappSettings.removeFailed"),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="settings-field"
      aria-label={t("whatsappSettings.providerFormLabel")}
      onSubmit={(e) => void save(e)}
    >
      <div className="settings-field-label">
        <span>{t("whatsappSettings.providerTitle")}</span>
        <span className="settings-field-hint">
          {credentials
            ? t("whatsappSettings.keySavedAt", {
                when: new Date(credentials.updatedAt).toLocaleString(),
              })
            : t("whatsappSettings.noKeySaved")}
        </span>
      </div>

      <label className="settings-field-label" htmlFor="wa-api-key">
        <span>{t("whatsappSettings.apiKey")}</span>
      </label>
      <input
        id="wa-api-key"
        type="password"
        autoComplete="off"
        className="form-input"
        value={apiKey}
        placeholder={
          credentials
            ? t("whatsappSettings.apiKeyKeepPlaceholder")
            : t("whatsappSettings.apiKeyPlaceholder")
        }
        onChange={(e) => setApiKey(e.target.value)}
      />

      <label className="settings-field-label" htmlFor="wa-sender">
        <span>{t("whatsappSettings.senderNumber")}</span>
        <span className="settings-field-hint">
          {t("whatsappSettings.senderNumberHint")}
        </span>
      </label>
      <input
        id="wa-sender"
        type="tel"
        className="form-input"
        value={senderNumber}
        onChange={(e) => setSenderNumber(e.target.value)}
      />

      <fieldset className="settings-field">
        <legend className="settings-field-label">
          <span>{t("whatsappSettings.templates")}</span>
          <span className="settings-field-hint">
            {t("whatsappSettings.templatesHint", {
              first: "{{1}}",
              second: "{{2}}",
            })}
          </span>
        </legend>
        {ALERTS.map(({ key, labelKey, values }) => {
          const alert = t(labelKey);
          const row = rows[key] as TemplateRow;
          return (
            <div key={key} className="settings-field" data-alert={key}>
              <span className="settings-field-label">{alert}</span>
              <input
                className="form-input"
                aria-label={t("whatsappSettings.templateNameLabel", { alert })}
                placeholder={t("whatsappSettings.templateNamePlaceholder")}
                value={row.templateId}
                onChange={(e) => setRow(key, "templateId", e.target.value)}
              />
              <input
                className="form-input"
                aria-label={t("whatsappSettings.templateLanguageLabel", {
                  alert,
                })}
                placeholder={t("whatsappSettings.templateLanguagePlaceholder")}
                value={row.language}
                onChange={(e) => setRow(key, "language", e.target.value)}
              />
              <input
                className="form-input"
                aria-label={t("whatsappSettings.templateValuesLabel", {
                  alert,
                })}
                placeholder={t("whatsappSettings.templateValuesPlaceholder")}
                value={row.variables}
                onChange={(e) => setRow(key, "variables", e.target.value)}
              />
              <input
                className="form-input"
                aria-label={t("whatsappSettings.templateButtonLabel", {
                  alert,
                })}
                placeholder={t("whatsappSettings.templateButtonPlaceholder")}
                value={row.button}
                onChange={(e) => setRow(key, "button", e.target.value)}
              />
              <span className="settings-field-hint">
                {t("whatsappSettings.availableValues", { values })}
              </span>
            </div>
          );
        })}
      </fieldset>

      {error && (
        <p role="alert" className="settings-field-hint">
          {error}
        </p>
      )}
      {notice && <p className="settings-field-hint">{notice}</p>}
      {earlierConsents > 0 && (
        // Numbers are opted in per NMS project, and turning alerts off and on
        // again is what opts a number in with the key saved now. Turning on is refused while
        // the organisation switch is off, as it is after a remove and add, so the text says
        // which comes first (#1407).
        <p role="alert" className="alert alert-warning">
          {t("whatsappSettings.keyChangedWarning", { count: earlierConsents })}
        </p>
      )}

      {credentials && confirmRemove && (
        // Opt-outs need this key (ADR-025 Decision 5): after removing it, a
        // withdrawal or erasure can no longer reach this NMS project.
        <p
          className="settings-field-hint"
          style={{ color: "var(--warning, #f59e0b)" }}
        >
          {t("whatsappSettings.removeWarning")}
        </p>
      )}

      <div>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {credentials
            ? t("whatsappSettings.saveChanges")
            : t("whatsappSettings.save")}
        </button>
        {credentials &&
          (confirmRemove ? (
            <>
              <button
                type="button"
                className="btn btn-danger"
                disabled={busy}
                onClick={() => void remove()}
              >
                {t("whatsappSettings.removeConfirm")}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => setConfirmRemove(false)}
              >
                {t("whatsappSettings.cancel")}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => setConfirmRemove(true)}
            >
              {t("whatsappSettings.remove")}
            </button>
          ))}
      </div>
    </form>
  );
}
