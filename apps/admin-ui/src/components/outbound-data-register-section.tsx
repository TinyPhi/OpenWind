import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { API_URL, fetchRawWithAuth, fetchWithAuth } from "../lib/api.js";

export type LegalBasisCode =
  | "6(1)(a)"
  | "6(1)(b)"
  | "6(1)(c)"
  | "6(1)(d)"
  | "6(1)(e)"
  | "6(1)(f)";

export interface OutboundRegisterEntry {
  id: string;
  flowKind: "event_subscription" | "connector";
  flowId: string;
  recipientName: string;
  recipientHosts: string[];
  categories: string[];
  deprecatedCategories: string[];
  dataSubjects: string[];
  purpose: string;
  receiverKeepsCopy: boolean;
  legalBasis: LegalBasisCode | null;
  legalBasisRecorded: boolean;
  legalBasisNote: string | null;
  transferCountry: string | null;
  transferSafeguard: string | null;
  adminNote: string | null;
  status: "active" | "retired";
  supersedesId: string | null;
  createdBy: string;
  createdByKind: "user" | "service";
  createdByDisplayName: string;
  createdAt: string;
  retiredBy: string | null;
  retiredByKind: "user" | "service" | null;
  retiredAt: string | null;
  retireReason: string | null;
}

export interface OutboundRegisterNotice {
  id: string;
  flowKind: "event_subscription" | "connector";
  flowId: string;
  category: string;
  notifiedAt: string;
}

const LEGAL_BASIS_OPTIONS: readonly LegalBasisCode[] = [
  "6(1)(a)",
  "6(1)(b)",
  "6(1)(c)",
  "6(1)(d)",
  "6(1)(e)",
  "6(1)(f)",
];

type StatusFilter = "active" | "retired" | "all";
type FlowKindFilter = "" | "event_subscription" | "connector";

export function OutboundDataRegisterSection(): React.ReactElement {
  const { t } = useTranslation();
  const tRef = useRef(t);
  tRef.current = t;
  const [entries, setEntries] = useState<OutboundRegisterEntry[]>([]);
  const [notices, setNotices] = useState<OutboundRegisterNotice[]>([]);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("active");
  const [flowKindFilter, setFlowKindFilter] = useState<FlowKindFilter>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<"csv" | "json" | null>(null);
  const [includingId, setIncludingId] = useState<string | null>(null);

  const [editing, setEditing] = useState<OutboundRegisterEntry | null>(null);
  const [legalBasis, setLegalBasis] = useState<string>("");
  const [legalBasisNote, setLegalBasisNote] = useState<string>("");
  const [transferCountry, setTransferCountry] = useState<string>("");
  const [transferSafeguard, setTransferSafeguard] = useState<string>("");
  const [adminNote, setAdminNote] = useState<string>("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ status: statusFilter });
      if (flowKindFilter) params.set("flowKind", flowKindFilter);
      const [entriesRes, noticesRes] = await Promise.all([
        fetchWithAuth(`${API_URL}/outbound-data-register?${params.toString()}`),
        fetchWithAuth(`${API_URL}/outbound-data-register/notices`),
      ]);
      setEntries((entriesRes as { data?: OutboundRegisterEntry[] }).data ?? []);
      setNotices(
        (noticesRes as { data?: OutboundRegisterNotice[] }).data ?? [],
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : tRef.current("dataRegister.loadFailed"),
      );
    } finally {
      setLoading(false);
    }
  }, [statusFilter, flowKindFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  function openEdit(entry: OutboundRegisterEntry): void {
    setEditing(entry);
    setLegalBasis(entry.legalBasis ?? "");
    setLegalBasisNote(entry.legalBasisNote ?? "");
    setTransferCountry(entry.transferCountry ?? "");
    setTransferSafeguard(entry.transferSafeguard ?? "");
    setAdminNote(entry.adminNote ?? "");
  }

  async function saveDetails(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!editing) return;
    setSaving(true);
    setError(null);
    try {
      await fetchWithAuth(
        `${API_URL}/outbound-data-register/${editing.id}/details`,
        {
          method: "POST",
          body: JSON.stringify({
            legalBasis: legalBasis || null,
            legalBasisNote: legalBasisNote.trim() || null,
            transferCountry: transferCountry.trim() || null,
            transferSafeguard: transferSafeguard.trim() || null,
            adminNote: adminNote.trim() || null,
          }),
        },
      );
      setEditing(null);
      await load();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("dataRegister.saveFailed"),
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleExport(format: "csv" | "json"): Promise<void> {
    setExporting(format);
    setError(null);
    try {
      const params = new URLSearchParams({ format, status: statusFilter });
      if (flowKindFilter) params.set("flowKind", flowKindFilter);
      const res = await fetchRawWithAuth(
        `${API_URL}/outbound-data-register/export?${params.toString()}`,
      );
      if (!res.ok) {
        throw new Error(t("dataRegister.exportFailed"));
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `outbound-data-register.${format}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("dataRegister.exportFailed"),
      );
    } finally {
      setExporting(null);
    }
  }

  async function handleIncludeNotice(noticeId: string): Promise<void> {
    setIncludingId(noticeId);
    setError(null);
    try {
      await fetchWithAuth(
        `${API_URL}/outbound-data-register/notices/${noticeId}/include`,
        { method: "POST" },
      );
      await load();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("dataRegister.includeFailed"),
      );
    } finally {
      setIncludingId(null);
    }
  }

  return (
    <div className="settings-section-body">
      <div
        className="settings-field"
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "12px",
        }}
      >
        <div className="settings-field-label">
          <span>{t("dataRegister.title")}</span>
          <span className="settings-field-hint">
            {t("dataRegister.subtitle")}
          </span>
        </div>
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          <select
            aria-label={t("dataRegister.statusFilter")}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
          >
            <option value="active">{t("dataRegister.statusActive")}</option>
            <option value="retired">{t("dataRegister.statusRetired")}</option>
            <option value="all">{t("dataRegister.statusAll")}</option>
          </select>
          <select
            aria-label={t("dataRegister.flowKindFilter")}
            value={flowKindFilter}
            onChange={(e) =>
              setFlowKindFilter(e.target.value as FlowKindFilter)
            }
          >
            <option value="">{t("dataRegister.allFlows")}</option>
            <option value="event_subscription">
              {t("dataRegister.flowEventSubscription")}
            </option>
            <option value="connector">{t("dataRegister.flowConnector")}</option>
          </select>
          <button
            type="button"
            disabled={exporting !== null}
            onClick={() => void handleExport("csv")}
          >
            {exporting === "csv"
              ? t("dataRegister.exporting")
              : t("dataRegister.exportCsv")}
          </button>
          <button
            type="button"
            disabled={exporting !== null}
            onClick={() => void handleExport("json")}
          >
            {exporting === "json"
              ? t("dataRegister.exporting")
              : t("dataRegister.exportJson")}
          </button>
        </div>
      </div>

      {error && (
        <p
          role="alert"
          style={{ color: "var(--error-color, #e53935)", fontSize: 13 }}
        >
          {error}
        </p>
      )}

      {notices.length > 0 && (
        <div className="settings-field">
          <div className="settings-field-label">
            <span>{t("dataRegister.noticesTitle")}</span>
            <span className="settings-field-hint">
              {t("dataRegister.noticesHint")}
            </span>
          </div>
          <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
            {notices.map((n) => (
              <li
                key={n.id}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: "12px",
                  padding: "8px 0",
                }}
              >
                <span>
                  {t("dataRegister.noticeLine", {
                    category: n.category,
                    flowKind: n.flowKind,
                  })}{" "}
                  <code style={{ fontSize: 12 }}>{n.flowId}</code>
                </span>
                <button
                  type="button"
                  disabled={includingId === n.id}
                  onClick={() => void handleIncludeNotice(n.id)}
                >
                  {includingId === n.id
                    ? t("dataRegister.including")
                    : t("dataRegister.include")}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {loading ? (
        <p className="settings-field-hint">{t("dataRegister.loading")}</p>
      ) : entries.length === 0 ? (
        <p className="settings-field-hint">{t("dataRegister.empty")}</p>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table className="data-table" style={{ width: "100%" }}>
            <thead>
              <tr>
                <th>{t("dataRegister.colRecipient")}</th>
                <th>{t("dataRegister.colHosts")}</th>
                <th>{t("dataRegister.colCategories")}</th>
                <th>{t("dataRegister.colPurpose")}</th>
                <th>{t("dataRegister.colLegalBasis")}</th>
                <th>{t("dataRegister.colStatus")}</th>
                <th>{t("dataRegister.colActions")}</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.id}>
                  <td>{entry.recipientName}</td>
                  <td>{entry.recipientHosts.join(", ")}</td>
                  <td>
                    {entry.categories.map((cat) => (
                      <span
                        key={cat}
                        style={{ display: "inline-block", marginRight: 6 }}
                      >
                        {cat}
                        {entry.deprecatedCategories.includes(cat) && (
                          <span style={{ fontSize: 11, marginLeft: 4 }}>
                            ({t("dataRegister.noLongerSent")})
                          </span>
                        )}
                      </span>
                    ))}
                  </td>
                  <td>{entry.purpose}</td>
                  <td>
                    {entry.legalBasisRecorded && entry.legalBasis ? (
                      <span>{entry.legalBasis}</span>
                    ) : (
                      <span>{t("dataRegister.legalBasisNotRecorded")}</span>
                    )}
                  </td>
                  <td>{entry.status}</td>
                  <td>
                    {entry.status === "active" && (
                      <button type="button" onClick={() => openEdit(entry)}>
                        {t("dataRegister.editDetails")}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {editing && (
        <form
          onSubmit={(e) => void saveDetails(e)}
          className="settings-field"
          style={{ gap: "10px", marginTop: "16px" }}
        >
          <strong>
            {t("dataRegister.editDetailsFor", { name: editing.recipientName })}
          </strong>
          <label>
            {t("dataRegister.fieldLegalBasis")}
            <select
              value={legalBasis}
              onChange={(e) => setLegalBasis(e.target.value)}
            >
              <option value="">
                {t("dataRegister.legalBasisNotRecorded")}
              </option>
              {LEGAL_BASIS_OPTIONS.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("dataRegister.fieldLegalBasisNote")}
            <input
              type="text"
              maxLength={500}
              value={legalBasisNote}
              onChange={(e) => setLegalBasisNote(e.target.value)}
            />
          </label>
          <label>
            {t("dataRegister.fieldTransferCountry")}
            <input
              type="text"
              maxLength={200}
              value={transferCountry}
              onChange={(e) => setTransferCountry(e.target.value)}
            />
          </label>
          <label>
            {t("dataRegister.fieldTransferSafeguard")}
            <input
              type="text"
              maxLength={200}
              value={transferSafeguard}
              onChange={(e) => setTransferSafeguard(e.target.value)}
            />
          </label>
          <label>
            {t("dataRegister.fieldAdminNote")}
            <textarea
              maxLength={1000}
              value={adminNote}
              onChange={(e) => setAdminNote(e.target.value)}
            />
          </label>
          <div style={{ display: "flex", gap: "8px" }}>
            <button type="submit" disabled={saving}>
              {saving ? t("dataRegister.saving") : t("dataRegister.save")}
            </button>
            <button type="button" onClick={() => setEditing(null)}>
              {t("dataRegister.cancel")}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
