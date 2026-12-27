import React, { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { API_URL, fetchRawWithAuth, fetchWithAuth } from "../lib/api.js";

export type RegisterStatusFilter = "active" | "retired" | "all";

export type LegalBasis =
  | "consent"
  | "contract"
  | "legal_obligation"
  | "vital_interests"
  | "public_task"
  | "legitimate_interests";

export interface RegisterEntryView {
  id: string;
  flowKind: "event_subscription" | "connector";
  flowId: string;
  recipientName: string;
  recipientHosts: string[];
  categories: string[];
  dataSubjects: string[];
  purpose: string;
  receiverKeepsCopy: boolean;
  legalBasis: LegalBasis | null;
  legalBasisNote: string | null;
  transferCountry: string | null;
  transferSafeguard: string | null;
  adminNote: string | null;
  status: "active" | "retired";
  supersedesId: string | null;
  createdBy: string;
  createdByKind: "user" | "service";
  createdAt: string;
  retiredBy: string | null;
  retiredAt: string | null;
  retireReason: string | null;
}

export interface RegisterNoticeView {
  id: string;
  flowKind: "event_subscription" | "connector";
  flowId: string;
  category: string;
  notifiedAt: string;
  recipientName: string | null;
}

const LEGAL_BASIS_OPTIONS: readonly LegalBasis[] = [
  "consent",
  "contract",
  "legal_obligation",
  "vital_interests",
  "public_task",
  "legitimate_interests",
];

/**
 * Admin-only Settings section for the per-tenant outbound personal-data register
 * (docs/specs/outbound-personal-data-register.md, integration contract T21, #1599).
 *
 * All values are rendered as plain text (never HTML) per spec R5. No delete or
 * direct-edit controls exist: recording controller details creates a new version.
 */
export function OutboundDataRegisterSection(): React.ReactElement {
  const { t } = useTranslation();
  const [statusFilter, setStatusFilter] =
    useState<RegisterStatusFilter>("active");
  const [entries, setEntries] = useState<RegisterEntryView[]>([]);
  const [notices, setNotices] = useState<RegisterNoticeView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<"csv" | "json" | null>(null);
  const [includingId, setIncludingId] = useState<string | null>(null);

  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [legalBasis, setLegalBasis] = useState<string>("");
  const [legalBasisNote, setLegalBasisNote] = useState("");
  const [transferCountry, setTransferCountry] = useState("");
  const [transferSafeguard, setTransferSafeguard] = useState("");
  const [adminNote, setAdminNote] = useState("");
  const [savingDetails, setSavingDetails] = useState(false);

  const loadData = useCallback(
    async (filter: RegisterStatusFilter): Promise<void> => {
      setLoading(true);
      setError(null);
      try {
        const [entriesRes, noticesRes] = await Promise.all([
          fetchWithAuth(`${API_URL}/outbound-data-register?status=${filter}`),
          fetchWithAuth(`${API_URL}/outbound-data-register/notices`),
        ]);
        const entryList =
          (entriesRes as { data?: RegisterEntryView[] }).data ?? [];
        const noticeList =
          (noticesRes as { data?: RegisterNoticeView[] }).data ?? [];
        setEntries(entryList);
        setNotices(noticeList);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "dataRegister.loadFailed",
        );
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    void loadData(statusFilter);
  }, [loadData, statusFilter]);

  async function handleExport(format: "csv" | "json"): Promise<void> {
    setExporting(format);
    setError(null);
    try {
      const response = await fetchRawWithAuth(
        `${API_URL}/outbound-data-register/export?format=${format}&status=${statusFilter}`,
      );
      if (!response.ok) {
        throw new Error(t("dataRegister.exportFailed"));
      }
      const blob = await response.blob();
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
      await loadData(statusFilter);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("dataRegister.includeFailed"),
      );
    } finally {
      setIncludingId(null);
    }
  }

  function startEditDetails(entry: RegisterEntryView): void {
    setEditingEntryId(entry.id);
    setLegalBasis(entry.legalBasis ?? "");
    setLegalBasisNote(entry.legalBasisNote ?? "");
    setTransferCountry(entry.transferCountry ?? "");
    setTransferSafeguard(entry.transferSafeguard ?? "");
    setAdminNote(entry.adminNote ?? "");
  }

  async function handleSaveDetails(entryId: string): Promise<void> {
    setSavingDetails(true);
    setError(null);
    try {
      await fetchWithAuth(
        `${API_URL}/outbound-data-register/${entryId}/details`,
        {
          method: "POST",
          body: JSON.stringify({
            legalBasis: legalBasis ? (legalBasis as LegalBasis) : null,
            legalBasisNote: legalBasisNote.trim() || null,
            transferCountry: transferCountry.trim() || null,
            transferSafeguard: transferSafeguard.trim() || null,
            adminNote: adminNote.trim() || null,
          }),
        },
      );
      setEditingEntryId(null);
      await loadData(statusFilter);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("dataRegister.saveFailed"),
      );
    } finally {
      setSavingDetails(false);
    }
  }

  return (
    <div className="settings-section-body">
      <div
        className="settings-field"
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
        }}
      >
        <div className="settings-field-label">
          <span>{t("dataRegister.title")}</span>
          <span className="settings-field-hint">
            {t("dataRegister.description")}
          </span>
        </div>
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          <select
            aria-label={t("dataRegister.statusFilterLabel")}
            value={statusFilter}
            onChange={(e) =>
              setStatusFilter(e.target.value as RegisterStatusFilter)
            }
          >
            <option value="active">{t("dataRegister.statusActive")}</option>
            <option value="retired">{t("dataRegister.statusRetired")}</option>
            <option value="all">{t("dataRegister.statusAll")}</option>
          </select>
          <button
            type="button"
            className="btn-secondary"
            disabled={exporting !== null}
            onClick={() => void handleExport("csv")}
          >
            {t("dataRegister.exportCsv")}
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={exporting !== null}
            onClick={() => void handleExport("json")}
          >
            {t("dataRegister.exportJson")}
          </button>
        </div>
      </div>

      {error && (
        <div className="settings-field" role="alert">
          <span className="settings-field-hint">
            {error === "dataRegister.loadFailed" ? t(error) : error}
          </span>
        </div>
      )}

      {notices.length > 0 && (
        <div className="settings-field">
          <div className="settings-field-label">
            <span>{t("dataRegister.noticesTitle")}</span>
            <span className="settings-field-hint">
              {t("dataRegister.noticesHint")}
            </span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            {notices.map((notice) => (
              <div
                key={notice.id}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: "12px",
                  padding: "8px 12px",
                  border: "1px solid var(--border-color, #e2e8f0)",
                  borderRadius: "6px",
                }}
              >
                <span>
                  {t("dataRegister.noticeItem", {
                    recipient: notice.recipientName ?? notice.flowId,
                    category: notice.category,
                  })}
                </span>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={includingId === notice.id}
                  onClick={() => void handleIncludeNotice(notice.id)}
                >
                  {t("dataRegister.includeButton")}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {loading ? (
        <div className="settings-field">
          <span className="settings-field-hint">
            {t("dataRegister.loading")}
          </span>
        </div>
      ) : entries.length === 0 ? (
        <div className="settings-field">
          <span className="settings-field-hint">{t("dataRegister.empty")}</span>
        </div>
      ) : (
        entries.map((entry) => (
          <div
            key={entry.id}
            className="settings-field"
            style={{
              gap: "8px",
              borderTop: "1px solid var(--border-color, #e2e8f0)",
              paddingTop: "12px",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "12px",
                flexWrap: "wrap",
              }}
            >
              <div>
                <strong>{entry.recipientName}</strong>{" "}
                <span className="settings-field-hint">
                  ({entry.flowKind} · {entry.recipientHosts.join(", ")})
                </span>
              </div>
              <div
                style={{ display: "flex", gap: "8px", alignItems: "center" }}
              >
                <span>{entry.status}</span>
                {entry.status === "active" && !entry.legalBasis && (
                  <span role="status">
                    {t("dataRegister.legalBasisMissing")}
                  </span>
                )}
                {entry.status === "active" && editingEntryId !== entry.id && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => startEditDetails(entry)}
                  >
                    {t("dataRegister.recordDetails")}
                  </button>
                )}
              </div>
            </div>

            <div className="settings-field-hint">
              {t("dataRegister.categoriesLabel")}: {entry.categories.join(", ")}{" "}
              · {t("dataRegister.purposeLabel")}: {entry.purpose}
            </div>
            <div className="settings-field-hint">
              {t("dataRegister.dataSubjectsLabel")}:{" "}
              {entry.dataSubjects.join("; ")}
            </div>
            {entry.legalBasis && (
              <div className="settings-field-hint">
                {t("dataRegister.legalBasisLabel")}: {entry.legalBasis}
                {entry.legalBasisNote ? ` (${entry.legalBasisNote})` : ""}
              </div>
            )}
            {(entry.transferCountry ?? entry.transferSafeguard) && (
              <div className="settings-field-hint">
                {t("dataRegister.transferLabel")}:{" "}
                {[entry.transferCountry, entry.transferSafeguard]
                  .filter(Boolean)
                  .join(" — ")}
              </div>
            )}
            {entry.adminNote && (
              <div className="settings-field-hint">
                {t("dataRegister.noteLabel")}: {entry.adminNote}
              </div>
            )}

            {editingEntryId === entry.id && (
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "8px",
                  marginTop: "8px",
                }}
              >
                <select
                  aria-label={t("dataRegister.legalBasisLabel")}
                  value={legalBasis}
                  onChange={(e) => setLegalBasis(e.target.value)}
                >
                  <option value="">{t("dataRegister.legalBasisNone")}</option>
                  {LEGAL_BASIS_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  maxLength={500}
                  placeholder={t("dataRegister.legalBasisNotePlaceholder")}
                  value={legalBasisNote}
                  onChange={(e) => setLegalBasisNote(e.target.value)}
                />
                <input
                  type="text"
                  maxLength={200}
                  placeholder={t("dataRegister.transferCountryPlaceholder")}
                  value={transferCountry}
                  onChange={(e) => setTransferCountry(e.target.value)}
                />
                <input
                  type="text"
                  maxLength={200}
                  placeholder={t("dataRegister.transferSafeguardPlaceholder")}
                  value={transferSafeguard}
                  onChange={(e) => setTransferSafeguard(e.target.value)}
                />
                <textarea
                  maxLength={1000}
                  placeholder={t("dataRegister.notePlaceholder")}
                  value={adminNote}
                  onChange={(e) => setAdminNote(e.target.value)}
                />
                <div style={{ display: "flex", gap: "8px" }}>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={savingDetails}
                    onClick={() => void handleSaveDetails(entry.id)}
                  >
                    {t("dataRegister.saveDetails")}
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={savingDetails}
                    onClick={() => setEditingEntryId(null)}
                  >
                    {t("dataRegister.cancel")}
                  </button>
                </div>
              </div>
            )}
          </div>
        ))
      )}
    </div>
  );
}
