import React, { useState } from "react";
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
  credentials: OrgWhatsAppCredentials | null;
}

// The alerts an organisation can map, with the values each can use. The API
// validates the mapping (packages/notifications whatsapp-credentials.ts); this
// list only labels the form.
const TICKET_VALUES =
  "ticket.name, ticket.short_id, ticket.severity, ticket.link, sla.status";
const ALERTS: ReadonlyArray<{ key: string; label: string; values: string }> = [
  { key: "ticket.assigned", label: "Ticket assigned", values: TICKET_VALUES },
  { key: "ticket.reopened", label: "Ticket reopened", values: TICKET_VALUES },
  { key: "ticket.sla", label: "Due date approaching", values: TICKET_VALUES },
  { key: "ticket.mentioned", label: "Mentioned", values: TICKET_VALUES },
  {
    key: "ticket.bundle",
    label: "Many alerts at once",
    values:
      "bundle.total, bundle.ticket_count, bundle.ticket_ids, bundle.assigned, bundle.reopened, bundle.due, bundle.mentioned",
  },
  {
    key: "ticket.summary",
    label: "Ticket summary",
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
  const [apiKey, setApiKey] = useState("");
  const [senderNumber, setSenderNumber] = useState(
    credentials?.senderNumber ?? "",
  );
  const [rows, setRows] = useState(() => toRows(credentials?.templates));
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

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
      )) as { data?: OrgWhatsAppSettings };
      // Never kept in the form after a save.
      setApiKey("");
      if (res.data) onSaved(res.data);
      setNotice("Saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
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
      setNotice("Removed. WhatsApp is off for the organisation.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="settings-field"
      aria-label="WhatsApp provider settings"
      onSubmit={(e) => void save(e)}
    >
      <div className="settings-field-label">
        <span>WhatsApp provider (NMS)</span>
        <span className="settings-field-hint">
          {credentials
            ? `Key saved. Last changed ${new Date(credentials.updatedAt).toLocaleString()}.`
            : "No key saved — WhatsApp is unavailable until you save your NMS project key, sender number and templates."}
        </span>
      </div>

      <label className="settings-field-label" htmlFor="wa-api-key">
        <span>NMS project key</span>
      </label>
      <input
        id="wa-api-key"
        type="password"
        autoComplete="off"
        className="form-input"
        value={apiKey}
        placeholder={
          credentials ? "Saved — leave blank to keep it" : "Paste the key"
        }
        onChange={(e) => setApiKey(e.target.value)}
      />

      <label className="settings-field-label" htmlFor="wa-sender">
        <span>Sender number</span>
        <span className="settings-field-hint">
          The number you chose at NMS (a common number or your own), e.g. +91…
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
          <span>Templates</span>
          <span className="settings-field-hint">
            The approved template for each alert. Leave the name blank to not
            send that alert. Values fill {"{{1}}"}, {"{{2}}"}… in order.
          </span>
        </legend>
        {ALERTS.map(({ key, label, values }) => {
          const row = rows[key] as TemplateRow;
          return (
            <div key={key} className="settings-field" data-alert={key}>
              <span className="settings-field-label">{label}</span>
              <input
                className="form-input"
                aria-label={`${label}: template name`}
                placeholder="template name"
                value={row.templateId}
                onChange={(e) => setRow(key, "templateId", e.target.value)}
              />
              <input
                className="form-input"
                aria-label={`${label}: language`}
                placeholder="language, e.g. en"
                value={row.language}
                onChange={(e) => setRow(key, "language", e.target.value)}
              />
              <input
                className="form-input"
                aria-label={`${label}: values`}
                placeholder="values, comma-separated"
                value={row.variables}
                onChange={(e) => setRow(key, "variables", e.target.value)}
              />
              <input
                className="form-input"
                aria-label={`${label}: button value`}
                placeholder="button value (optional)"
                value={row.button}
                onChange={(e) => setRow(key, "button", e.target.value)}
              />
              <span className="settings-field-hint">Values: {values}</span>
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

      {credentials && confirmRemove && (
        // Opt-outs need this key (ADR-025 Decision 5): after removing it, a
        // withdrawal or erasure can no longer reach this NMS project.
        <p
          className="settings-field-hint"
          style={{ color: "var(--warning, #f59e0b)" }}
        >
          After you remove the key, OpenWind can no longer opt numbers out at
          NMS. Numbers already opted in stay opted in there until you opt them
          out in the NMS portal.
        </p>
      )}

      <div>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {credentials ? "Save changes" : "Save"}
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
                Remove key and settings
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => setConfirmRemove(false)}
              >
                Cancel
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => setConfirmRemove(true)}
            >
              Remove…
            </button>
          ))}
      </div>
    </form>
  );
}
