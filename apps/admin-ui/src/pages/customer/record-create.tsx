import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { fetchWithAuth, API_URL } from "../../lib/api.js";
import { fetchAllPages } from "../../lib/fetch-all-pages.js";
import { FieldInput } from "../../components/field-input.js";
import { useEntityTypes } from "../../entity-type-context.js";
import { useFileUpload } from "../../hooks/use-file-upload.js";
import { useOutsideClick } from "../../hooks/use-outside-click.js";
import { closeListProps } from "../../lib/close-list-props.js";
import { initials, singularize } from "../../lib/format.js";
import {
  AttachmentUploadZone,
  StagedFileChip,
} from "../../components/file-attachment.js";
import {
  SeverityDropdown,
  DEFAULT_SEVERITY,
  type Severity,
} from "../../components/severity-tag.js";
import { showAlert } from "../../components/global-alert-dialog.js";

type UserOption = {
  userId: string;
  displayName: string;
  loginName: string;
  email?: string;
};

// docs/specs/team-assign-oncall-fallback.md R1/§I.
type TeamOption = {
  id: string;
  name: string;
};

function UnassignedRow({
  onSelect,
}: {
  onSelect: () => void;
}): React.ReactElement {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={onSelect}
      className="user-picker-unassign-btn"
      style={{
        width: "100%",
        display: "flex",
        alignItems: "center",
        gap: "10px",
        padding: "9px 12px",
        cursor: "pointer",
        color: "var(--text-tertiary)",
        fontSize: "13px",
        borderBottom: "1px solid var(--border-primary)",
      }}
    >
      {t("recordCreate.unassigned")}
    </button>
  );
}

function UserOptionRow({
  user,
  isSelected,
  onSelect,
}: {
  user: UserOption;
  isSelected: boolean;
  onSelect: () => void;
}): React.ReactElement {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={`user-picker-option-row${isSelected ? " is-selected" : ""}`}
      style={{
        width: "100%",
        textAlign: "left",
        display: "flex",
        alignItems: "center",
        gap: "10px",
        padding: "9px 12px",
        cursor: "pointer",
      }}
    >
      <span
        style={{
          width: "30px",
          height: "30px",
          borderRadius: "50%",
          background: "var(--accent-primary)",
          color: "var(--on-accent)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: "11px",
          fontWeight: 600,
          flexShrink: 0,
          opacity: isSelected ? 1 : 0.85,
        }}
      >
        {initials(user.displayName)}
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          style={{
            fontWeight: 500,
            fontSize: "13px",
            color: "var(--text-primary)",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {user.displayName}
        </div>
        <div
          style={{
            fontSize: "11px",
            color: "var(--text-tertiary)",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {user.loginName}
        </div>
      </div>
      {isSelected && (
        <svg
          width="14"
          height="14"
          viewBox="0 0 14 14"
          fill="none"
          style={{ flexShrink: 0 }}
        >
          <path
            d="M2 7l3.5 3.5L12 3"
            stroke="var(--accent-primary)"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}
    </button>
  );
}

function UserPicker({
  users,
  value,
  onChange,
}: {
  users: UserOption[];
  value: string;
  onChange: (userId: string) => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const selected = users.find((u) => u.userId === value) ?? null;

  const filtered = query.trim()
    ? users.filter((u) => {
        const q = query.toLowerCase();
        return (
          u.displayName.toLowerCase().includes(q) ||
          u.loginName.toLowerCase().includes(q) ||
          (u.email ?? "").toLowerCase().includes(q)
        );
      })
    : users;

  const close = useCallback(() => {
    setOpen(false);
    setQuery("");
  }, []);
  useOutsideClick(ref, close);

  function handleOpen(): void {
    setOpen(true);
    setTimeout(() => inputRef.current?.focus(), 0);
  }

  function handleSelect(userId: string): void {
    onChange(userId);
    close();
    // The chosen row disappears; without this the keyboard position is lost with it.
    triggerRef.current?.focus();
  }

  return (
    <div
      ref={ref}
      style={{ position: "relative" }}
      {...closeListProps(open, close, triggerRef)}
    >
      <button
        ref={triggerRef}
        type="button"
        onClick={handleOpen}
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          gap: "10px",
          padding: "9px 12px",
          background: "var(--bg-primary)",
          border: "1.5px solid var(--border-primary)",
          borderRadius: "var(--radius-sm)",
          cursor: "pointer",
          textAlign: "left",
          color: selected ? "var(--text-primary)" : "var(--text-tertiary)",
          fontSize: "14px",
          transition: "border-color 0.15s",
        }}
        onFocus={(e) =>
          ((e.currentTarget as HTMLButtonElement).style.borderColor =
            "var(--accent-primary)")
        }
        onBlur={(e) =>
          ((e.currentTarget as HTMLButtonElement).style.borderColor =
            "var(--border-primary)")
        }
      >
        {selected ? (
          <>
            <span
              style={{
                width: "28px",
                height: "28px",
                borderRadius: "50%",
                background: "var(--accent-primary)",
                color: "var(--on-accent)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: "11px",
                fontWeight: 600,
                flexShrink: 0,
              }}
            >
              {initials(selected.displayName)}
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div
                style={{
                  fontWeight: 500,
                  fontSize: "14px",
                  color: "var(--text-primary)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {selected.displayName}
              </div>
              <div
                style={{
                  fontSize: "12px",
                  color: "var(--text-tertiary)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {selected.loginName}
              </div>
            </div>
            <span
              onClick={(e) => {
                e.stopPropagation();
                onChange("");
              }}
              style={{
                marginLeft: "auto",
                color: "var(--text-tertiary)",
                fontSize: "16px",
                lineHeight: 1,
                cursor: "pointer",
                padding: "2px 4px",
                borderRadius: "3px",
              }}
              title={t("recordCreate.clear")}
            >
              ×
            </span>
          </>
        ) : (
          <span style={{ color: "var(--text-tertiary)" }}>
            {t("recordCreate.unassigned")}
          </span>
        )}
      </button>

      {open && (
        <div
          style={{
            position: "absolute",
            top: "calc(100% + 4px)",
            left: 0,
            right: 0,
            background: "var(--bg-primary)",
            border: "1.5px solid var(--border-primary)",
            borderRadius: "var(--radius-sm)",
            boxShadow: "0 8px 24px rgba(0,0,0,0.12)",
            zIndex: 50,
            overflow: "hidden",
          }}
        >
          <div
            style={{
              padding: "8px",
              borderBottom: "1px solid var(--border-primary)",
            }}
          >
            <input
              ref={inputRef}
              type="text"
              placeholder={t("recordCreate.searchUsersPlaceholder")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              style={{
                width: "100%",
                padding: "7px 10px",
                border: "1.5px solid var(--border-primary)",
                borderRadius: "var(--radius-sm)",
                fontSize: "13px",
                background: "var(--bg-secondary)",
                color: "var(--text-primary)",
                outline: "none",
                boxSizing: "border-box",
              }}
            />
          </div>
          <div style={{ maxHeight: "220px", overflowY: "auto" }}>
            <UnassignedRow onSelect={() => handleSelect("")} />
            {filtered.length === 0 ? (
              <div
                style={{
                  padding: "12px",
                  textAlign: "center",
                  color: "var(--text-tertiary)",
                  fontSize: "13px",
                }}
              >
                {t("recordCreate.noUsersFound")}
              </div>
            ) : (
              filtered.map((u) => (
                <UserOptionRow
                  key={u.userId}
                  user={u}
                  isSelected={u.userId === value}
                  onSelect={() => handleSelect(u.userId)}
                />
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// docs/specs/team-assign-oncall-fallback.md R1 — simple non-searchable
// dropdown (unlike UserPicker): teams are a short, admin-curated list, not
// a large searchable org roster.
function TeamPicker({
  teams,
  value,
  onChange,
}: {
  teams: TeamOption[];
  value: string;
  onChange: (teamId: string) => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const selected = teams.find((team) => team.id === value) ?? null;

  const close = useCallback(() => setOpen(false), []);
  useOutsideClick(ref, close);

  return (
    <div
      ref={ref}
      style={{ position: "relative" }}
      {...closeListProps(open, close, triggerRef)}
    >
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          padding: "9px 12px",
          background: "var(--bg-primary)",
          border: "1.5px solid var(--border-primary)",
          borderRadius: "var(--radius-sm)",
          cursor: "pointer",
          textAlign: "left",
          color: selected ? "var(--text-primary)" : "var(--text-tertiary)",
          fontSize: "14px",
        }}
      >
        {selected ? selected.name : t("recordCreate.selectTeam")}
      </button>

      {open && (
        <div
          style={{
            position: "absolute",
            top: "calc(100% + 4px)",
            left: 0,
            right: 0,
            background: "var(--bg-primary)",
            border: "1.5px solid var(--border-primary)",
            borderRadius: "var(--radius-sm)",
            boxShadow: "0 8px 24px rgba(0,0,0,0.12)",
            zIndex: 50,
            overflow: "hidden",
            maxHeight: "220px",
            overflowY: "auto",
          }}
        >
          {teams.length === 0 ? (
            <div
              style={{
                padding: "12px",
                textAlign: "center",
                color: "var(--text-tertiary)",
                fontSize: "13px",
              }}
            >
              {t("recordCreate.noTeams")}
            </div>
          ) : (
            teams.map((team) => (
              <button
                key={team.id}
                type="button"
                onClick={() => {
                  onChange(team.id);
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
                style={{
                  display: "block",
                  width: "100%",
                  textAlign: "left",
                  padding: "9px 12px",
                  cursor: "pointer",
                  fontSize: "13px",
                  color: "var(--text-primary)",
                }}
              >
                {team.name}
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

type EntityField = {
  id: string;
  name: string;
  label: string;
  fieldType: string;
  isRequired: boolean;
  isSystem: boolean;
  config: {
    options?: Array<string | { label: string; value: string; color?: string }>;
    allowedCurrencies?: string[];
    /** Engine-written (e.g. tender submitted_at): never a create-form input. */
    readOnly?: boolean;
    virtual?: boolean;
  };
};
type WorkflowDef = {
  id: string;
  name: string;
  initialState: string;
  states?: Array<{ id: string; name: string; label: string }>;
};

export interface RecordCreateFormData {
  fieldValues: Record<string, unknown>;
  workflowId: string;
  currentState: string;
  assignMode: "user" | "team";
  assignedTo: string;
  teamId: string;
  severity: Severity;
  dueDate: string;
  remark: string;
}

const INITIAL_FORM_DATA: RecordCreateFormData = {
  fieldValues: {},
  workflowId: "",
  currentState: "",
  // At most one of user/team: teamId is only ever sent when mode is "team" (and vice
  // versa), so the payload never carries both whichever mode the creator last touched.
  // Both empty (the default) creates the ticket unassigned.
  assignMode: "user",
  assignedTo: "",
  teamId: "",
  // docs/specs/ticket-severity-and-tags.md R1 — pre-filled Medium, always
  // required at submit; the create form never lets this go null.
  severity: DEFAULT_SEVERITY,
  dueDate: "",
  remark: "",
};

export function CustomerRecordCreate(): React.ReactElement {
  const { t } = useTranslation();
  const { typeSlug } = useParams<{ typeSlug: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const routeState = (location.state ?? {}) as {
    workflowId?: string;
    entityTypeId?: string;
    returnTo?: string;
    // Hosted ticket-create handoff (docs/specs/hosted-ticket-create-handoff.md,
    // T4) -- set by callback.tsx when arriving via a 3rd-party handoff link.
    // Keyed by field `name`, same union already used for workflowId preselect.
    prefillFields?: Record<string, string>;
    // docs/specs/third-party-api-origin-tagging.md R2 -- present only when
    // this page was reached via the handoff flow (callback.tsx). Sent as-is
    // to POST /entities, which validates it server-side before allowing
    // creation (never trusted client-side).
    appClientId?: string;
  };
  const { getTypeBySlug, getTypeById } = useEntityTypes();
  // Prefer the explicit entityTypeId from router state (set by WorkflowRecords) —
  // it is authoritative and avoids slug ambiguity when multiple entity types share
  // the same slug. Fall back to slug matching for direct URL access.
  const entityType =
    (routeState.entityTypeId
      ? getTypeById(routeState.entityTypeId)
      : undefined) ?? (typeSlug ? getTypeBySlug(typeSlug) : undefined);
  const entityTypeId = entityType?.id ?? routeState.entityTypeId;

  const [fields, setFields] = useState<EntityField[]>([]);
  const [workflows, setWorkflows] = useState<WorkflowDef[]>([]);
  const [users, setUsers] = useState<UserOption[]>([]);
  const [teams, setTeams] = useState<TeamOption[]>([]);
  const [formData, setFormData] =
    useState<RecordCreateFormData>(INITIAL_FORM_DATA);

  function updateFormField<K extends keyof RecordCreateFormData>(
    key: K,
    val:
      | RecordCreateFormData[K]
      | ((prev: RecordCreateFormData[K]) => RecordCreateFormData[K]),
  ): void {
    setFormData((prev) => {
      const nextVal =
        typeof val === "function"
          ? (
              val as (
                prevVal: RecordCreateFormData[K],
              ) => RecordCreateFormData[K]
            )(prev[key])
          : val;
      if (prev[key] === nextVal) return prev;
      return { ...prev, [key]: nextVal };
    });
  }

  const {
    fieldValues,
    workflowId,
    currentState,
    assignedTo,
    assignMode,
    teamId,
    severity,
    dueDate,
    remark,
  } = formData;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // Mandate = the generic system fields (assigned to, due date, remark,
  // severity) plus whichever custom fields this workflow marks required
  // (conventionally just "title") -- Other = everything else, optional,
  // quick-reference only. Mirrors the tracking-only pivot's field model.
  const [activeTab, setActiveTab] = useState<"mandate" | "other">("mandate");
  const { stagedFiles, addFiles, removeFile, pendingCount, cleanFileIds } =
    useFileUpload({ moduleSlug: typeSlug ?? "unknown" });
  const mandateFields = fields.filter((f) => f.isRequired);
  // Virtual fields (team_id, set through the User/Team toggle below) never reach `fields`.
  const otherFields = fields.filter((f) => !f.isRequired);

  const currentWorkflowName = workflows.find((w) => w.id === workflowId)?.name;

  useEffect(() => {
    if (workflowId) {
      const wf = workflows.find((w) => w.id === workflowId);
      if (wf) {
        updateFormField("currentState", (prev) => {
          const isValid = wf.states?.some((s) => s.name === prev);
          if (isValid) return prev;
          // Only use initialState if it still exists; otherwise pick first state
          const fallback =
            wf.states?.find((s) => s.name === wf.initialState)?.name ??
            wf.states?.[0]?.name ??
            "";
          return fallback;
        });
      }
    } else {
      updateFormField("currentState", "");
    }
  }, [workflowId, workflows]);

  useEffect(() => {
    if (!entityTypeId) return;
    // cancelled prevents a stale response (from React Strict Mode's double-invoke
    // or a rapid entityTypeId change) from overwriting state set by the current fetch.
    let cancelled = false;
    Promise.all([
      fetchWithAuth(`${API_URL}/entity-types/${entityTypeId}/fields`),
      fetchWithAuth(
        `${API_URL}/workflows?${new URLSearchParams({ entityTypeId }).toString()}`,
      ),
      fetchWithAuth(`${API_URL}/users`),
      fetchAllPages<TeamOption>("/admin/teams"),
    ])
      .then(([fieldsRes, wfRes, usersRes, allTeams]) => {
        if (cancelled) return;
        // Engine-written fields are never filled in by hand, and virtual fields (helpdesk's
        // severity) have their own built-in control.
        const fs = (fieldsRes as { data: EntityField[] }).data.filter(
          (f) => !f.config.readOnly && !f.config.virtual,
        );
        setFields(fs);
        if (routeState.prefillFields) {
          const prefill = routeState.prefillFields;
          const matched: Record<string, unknown> = {};
          for (const field of fs) {
            if (prefill[field.name] !== undefined) {
              matched[field.name] = prefill[field.name];
            }
          }
          if (Object.keys(matched).length > 0) {
            updateFormField("fieldValues", (prev) => ({ ...prev, ...matched }));
          }
        }
        const wfs = (wfRes as { data?: WorkflowDef[] }).data ?? [];
        setWorkflows(wfs);
        const preselect = routeState.workflowId;
        if (preselect && wfs.some((w) => w.id === preselect)) {
          updateFormField("workflowId", preselect);
        } else if (wfs.length === 1 && wfs[0]) {
          updateFormField("workflowId", wfs[0].id);
        }
        const usrs = (usersRes as { data?: UserOption[] }).data ?? [];
        setUsers(usrs);
        setTeams(allTeams);
      })
      .catch((err: unknown) => {
        if (!cancelled)
          setError(
            err instanceof Error ? err.message : t("recordCreate.failedToLoad"),
          );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [entityTypeId]);

  async function handleSubmit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!entityTypeId || !typeSlug) return;
    // Mandatory platform-wide invariant, mirrored client-side as defense in
    // depth -- POST /entities rejects a request missing either field
    // regardless, but blocking here avoids a round-trip. Deliberately not a
    // native `required` attribute on the Due Date input: native constraint
    // validation blocks form submission before this handler ever runs, which
    // would skip this consistent error message.
    // The assignee is optional: an unassigned ticket stays on the records list under the
    // "Unassigned" filter (docs/specs/mandatory-ticket-fields.md, 2026-10-19).
    if (!dueDate || !remark.trim()) {
      setError(t("recordCreate.dueDateRemarkRequired"));
      setActiveTab("mandate");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const payload: Record<string, unknown> = {
        entityTypeId,
        fields: fieldValues,
        severity,
        dueDate: new Date(dueDate).toISOString(),
        remark: remark.trim(),
      };
      // At most one of assignedTo/teamId, driven by assignMode; neither leaves it unassigned.
      if (assignMode === "user") {
        if (assignedTo) payload["assignedTo"] = assignedTo;
      } else if (teamId) {
        payload["teamId"] = teamId;
      }
      if (workflowId) payload["workflowId"] = workflowId;
      if (currentState) payload["currentState"] = currentState;
      if (routeState.appClientId)
        payload["appClientId"] = routeState.appClientId;
      const res = (await fetchWithAuth(`${API_URL}/entities`, {
        method: "POST",
        body: JSON.stringify(payload),
      })) as { data: { id: string }; warnings?: unknown };
      const created = res.data;
      for (const fileId of cleanFileIds) {
        try {
          await fetchWithAuth(`${API_URL}/entities/${created.id}/attachments`, {
            method: "POST",
            body: JSON.stringify({ fileId }),
          });
        } catch {
          // Record was created; a single attachment failing to bind
          // shouldn't block navigation — it can be re-attached from the
          // detail page.
        }
      }
      const warnings = res.warnings;
      const notice =
        Array.isArray(warnings) && warnings.includes("remark_comment_failed")
          ? t("recordCreate.remarkCommentFailed")
          : undefined;

      // returnTo must be an in-app path: "//host" and "/\host" are read by browsers as another
      // site (GHSA-wrjc-x8rr-h8h6), so anything else falls back to the new record's page.
      if (routeState.returnTo && /^\/(?![/\\])/.test(routeState.returnTo)) {
        // Only the record page renders a navigation notice, and returnTo can be any page, so
        // the warning goes through the global alert there instead of being lost.
        if (notice) showAlert(notice);
        void navigate(routeState.returnTo);
      } else {
        void navigate(
          `/records/${typeSlug}/${created.id}`,
          notice ? { state: { notice } } : undefined,
        );
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("recordCreate.failedToCreate"),
      );
      setSaving(false);
    }
  }

  if (loading)
    return (
      <div className="portal-loading">
        <div className="spinner" />
      </div>
    );

  return (
    <div className="portal-page">
      <button
        type="button"
        className="portal-back-link"
        onClick={() => void navigate(-1)}
      >
        ← {entityType?.plural ?? t("recordCreate.records")}
      </button>
      <h1 className="portal-page-title">
        {currentWorkflowName
          ? t("recordCreate.titleInWorkflow", { workflow: currentWorkflowName })
          : t("recordCreate.titleNew", {
              name: entityType?.plural
                ? singularize(entityType.plural)
                : (entityType?.name ?? t("recordCreate.ticket")),
            })}
      </h1>
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="portal-form"
        style={{ marginTop: "24px" }}
      >
        {error && <div className="portal-alert-error">{error}</div>}
        {workflows.length > 0 && (
          <div className="portal-field-group">
            <label className="portal-field-label" htmlFor="ticket-workflow">
              {t("recordCreate.workflow")}
            </label>
            <select
              id="ticket-workflow"
              className="portal-input"
              value={workflowId}
              onChange={(e) => updateFormField("workflowId", e.target.value)}
            >
              <option value="">{t("recordCreate.noWorkflow")}</option>
              {workflows.map((wf) => (
                <option key={wf.id} value={wf.id}>
                  {wf.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <div
          style={{
            display: "flex",
            gap: "4px",
            borderBottom: "1px solid var(--border-color)",
            marginBottom: "16px",
          }}
        >
          <button
            type="button"
            onClick={() => setActiveTab("mandate")}
            style={{
              padding: "8px 14px",
              border: "none",
              background: "none",
              cursor: "pointer",
              fontWeight: 600,
              fontSize: "13px",
              borderBottom:
                activeTab === "mandate"
                  ? "2px solid var(--accent-primary)"
                  : "2px solid transparent",
              color:
                activeTab === "mandate"
                  ? "var(--text-primary)"
                  : "var(--text-muted)",
            }}
          >
            {t("recordCreate.tabMandate")}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("other")}
            style={{
              padding: "8px 14px",
              border: "none",
              background: "none",
              cursor: "pointer",
              fontWeight: 600,
              fontSize: "13px",
              borderBottom:
                activeTab === "other"
                  ? "2px solid var(--accent-primary)"
                  : "2px solid transparent",
              color:
                activeTab === "other"
                  ? "var(--text-primary)"
                  : "var(--text-muted)",
            }}
          >
            {t("recordCreate.tabOther")}
          </button>
        </div>
        {activeTab === "mandate" && (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
              gap: "16px 20px",
              alignItems: "start",
            }}
          >
            {mandateFields.map((field) => (
              <div
                key={field.id}
                className="portal-field-group"
                style={{ margin: 0 }}
              >
                <label className="portal-field-label">
                  {field.label}
                  <span className="portal-required">*</span>
                </label>
                <FieldInput
                  field={field}
                  value={fieldValues[field.name]}
                  classPrefix="portal"
                  required
                  moduleSlug={typeSlug ?? "unknown"}
                  entityId={undefined}
                  onChange={(v) =>
                    updateFormField("fieldValues", (p) => ({
                      ...p,
                      [field.name]: v,
                    }))
                  }
                />
              </div>
            ))}
            <div
              className="portal-field-group"
              style={{ margin: 0, gridColumn: "1 / -1" }}
            >
              <label className="portal-field-label">
                {t("recordCreate.assignTo")}
              </label>
              <div
                style={{
                  display: "flex",
                  gap: "6px",
                  marginBottom: "8px",
                }}
              >
                <button
                  type="button"
                  onClick={() => updateFormField("assignMode", "user")}
                  style={{
                    padding: "5px 12px",
                    fontSize: "12.5px",
                    fontWeight: 600,
                    borderRadius: "var(--radius-sm)",
                    border: "1.5px solid var(--border-primary)",
                    cursor: "pointer",
                    background:
                      assignMode === "user"
                        ? "var(--accent-primary)"
                        : "var(--bg-primary)",
                    color:
                      assignMode === "user"
                        ? "var(--on-accent)"
                        : "var(--text-primary)",
                  }}
                >
                  {t("recordCreate.assignUser")}
                </button>
                <button
                  type="button"
                  onClick={() => updateFormField("assignMode", "team")}
                  style={{
                    padding: "5px 12px",
                    fontSize: "12.5px",
                    fontWeight: 600,
                    borderRadius: "var(--radius-sm)",
                    border: "1.5px solid var(--border-primary)",
                    cursor: "pointer",
                    background:
                      assignMode === "team"
                        ? "var(--accent-primary)"
                        : "var(--bg-primary)",
                    color:
                      assignMode === "team"
                        ? "var(--on-accent)"
                        : "var(--text-primary)",
                  }}
                >
                  {t("recordCreate.assignTeam")}
                </button>
              </div>
              {assignMode === "user" ? (
                <UserPicker
                  users={users}
                  value={assignedTo}
                  onChange={(val) => updateFormField("assignedTo", val)}
                />
              ) : (
                <TeamPicker
                  teams={teams}
                  value={teamId}
                  onChange={(val) => updateFormField("teamId", val)}
                />
              )}
            </div>
            <div className="portal-field-group" style={{ margin: 0 }}>
              <label className="portal-field-label" htmlFor="ticket-due-date">
                {t("recordCreate.dueDate")}
                <span className="portal-required">*</span>
              </label>
              <input
                id="ticket-due-date"
                type="datetime-local"
                className="portal-input"
                value={dueDate}
                onChange={(e) => updateFormField("dueDate", e.target.value)}
              />
            </div>
            <div className="portal-field-group" style={{ margin: 0 }}>
              <label className="portal-field-label">
                {t("recordCreate.severity")}
                <span className="portal-required">*</span>
              </label>
              <SeverityDropdown
                value={severity}
                onChange={(val) => updateFormField("severity", val)}
              />
            </div>
            <div
              className="portal-field-group"
              style={{ margin: 0, gridColumn: "1 / -1" }}
            >
              <label className="portal-field-label" htmlFor="ticket-remark">
                {t("recordCreate.remark")}
                <span className="portal-required">*</span>
              </label>
              <textarea
                id="ticket-remark"
                className="portal-input"
                rows={3}
                maxLength={4000}
                value={remark}
                onChange={(e) => updateFormField("remark", e.target.value)}
              />
            </div>
          </div>
        )}
        {activeTab === "other" &&
          otherFields.map((field) => (
            <div key={field.id} className="portal-field-group">
              <label className="portal-field-label">{field.label}</label>
              <FieldInput
                field={field}
                value={fieldValues[field.name]}
                classPrefix="portal"
                required={false}
                moduleSlug={typeSlug ?? "unknown"}
                entityId={undefined}
                onChange={(v) =>
                  updateFormField("fieldValues", (p) => ({
                    ...p,
                    [field.name]: v,
                  }))
                }
              />
            </div>
          ))}
        {activeTab === "other" && otherFields.length === 0 && (
          <p className="portal-text-muted">{t("recordCreate.noOtherFields")}</p>
        )}
        <div className="portal-field-group">
          <label className="portal-field-label">
            {t("recordCreate.attachments")}
          </label>
          {stagedFiles.length > 0 && (
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: "6px",
                marginBottom: "8px",
              }}
            >
              {stagedFiles.map((f) => (
                <StagedFileChip key={f.fileId} file={f} onRemove={removeFile} />
              ))}
            </div>
          )}
          <AttachmentUploadZone onFiles={(files) => addFiles(files)} />
        </div>
        <div className="portal-form-actions">
          <button
            type="button"
            className="portal-btn-secondary"
            onClick={() => void navigate(-1)}
          >
            {t("recordCreate.cancel")}
          </button>
          <button
            type="submit"
            className="portal-btn-primary"
            disabled={saving || pendingCount > 0}
            title={
              pendingCount > 0 ? t("recordCreate.waitingForScan") : undefined
            }
          >
            {saving
              ? t("recordCreate.creating")
              : t("recordCreate.createTicket")}
          </button>
        </div>
      </form>
    </div>
  );
}
