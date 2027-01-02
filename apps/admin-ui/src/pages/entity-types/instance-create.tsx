import type React from "react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams, Link, useNavigate } from "react-router-dom";
import { fetchWithAuth, API_URL } from "../../lib/api.js";
import { fetchAllPages } from "../../lib/fetch-all-pages.js";
import { useEntityTypes, toTypeSlug } from "../../entity-type-context.js";
import { FieldInput } from "../../components/field-input.js";
import { UserPicker } from "../../components/user-picker.js";
import {
  SeverityDropdown,
  DEFAULT_SEVERITY,
  type Severity,
} from "../../components/severity-tag.js";
import { Button } from "@platform/ui";
import { singularize } from "../../lib/format.js";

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

type EntityTypeMeta = {
  id: string;
  name: string;
  plural: string;
};

// docs/specs/team-assign-oncall-fallback.md R1/§I.
type TeamOption = {
  id: string;
  name: string;
};

export interface InstanceCreateFormData {
  fieldValues: Record<string, unknown>;
  workflowId: string;
  currentState: string;
  assignedTo: string | null;
  assignMode: "user" | "team";
  teamId: string;
  dueDate: string;
  remark: string;
  severity: Severity;
}

const INITIAL_FORM_DATA: InstanceCreateFormData = {
  fieldValues: {},
  workflowId: "",
  currentState: "",
  assignedTo: null,
  assignMode: "user",
  teamId: "",
  dueDate: "",
  remark: "",
  severity: DEFAULT_SEVERITY,
};

export function EntityInstanceCreate(): React.ReactElement {
  const { t } = useTranslation();
  const { id: entityTypeId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { getTypeById, modules } = useEntityTypes();
  const moduleSlug =
    modules.find((m) => m.id === getTypeById(entityTypeId ?? "")?.moduleId)
      ?.slug ?? "platform";

  const [entityType, setEntityType] = useState<EntityTypeMeta | null>(null);
  const [fields, setFields] = useState<EntityField[]>([]);
  const [workflows, setWorkflows] = useState<WorkflowDef[]>([]);
  const [users, setUsers] = useState<
    Array<{
      userId: string;
      displayName: string;
      loginName: string;
      email: string;
    }>
  >([]);
  const [teams, setTeams] = useState<TeamOption[]>([]);
  const [formData, setFormData] =
    useState<InstanceCreateFormData>(INITIAL_FORM_DATA);

  function updateFormField<K extends keyof InstanceCreateFormData>(
    key: K,
    val:
      | InstanceCreateFormData[K]
      | ((prev: InstanceCreateFormData[K]) => InstanceCreateFormData[K]),
  ): void {
    setFormData((prev) => {
      const nextVal =
        typeof val === "function"
          ? (
              val as (
                prevVal: InstanceCreateFormData[K],
              ) => InstanceCreateFormData[K]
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
    dueDate,
    remark,
    severity,
  } = formData;

  // Mandate = the generic system fields (assigned to, due date, remark,
  // severity) plus whichever custom fields this workflow marks required
  // (conventionally just "title") -- Other = everything else, optional,
  // quick-reference only. Mirrors the tracking-only pivot's field model.
  const [activeTab, setActiveTab] = useState<"mandate" | "other">("mandate");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedWorkflow = workflows.find((w) => w.id === workflowId);
  const availableStates = selectedWorkflow?.states ?? [];
  const mandateFields = fields.filter((f) => f.isRequired);
  // Virtual fields (team_id, set through the User/Team toggle below) never reach `fields`.
  const otherFields = fields.filter((f) => !f.isRequired);

  // Sync currentState when workflow selection changes
  useEffect(() => {
    if (!formData.workflowId) {
      updateFormField("currentState", "");
      return;
    }
    const wf = workflows.find((w) => w.id === formData.workflowId);
    if (!wf) return;
    const isValid = wf.states?.some((s) => s.name === formData.currentState);
    if (!isValid) {
      updateFormField(
        "currentState",
        wf.states?.find((s) => s.name === wf.initialState)?.name ??
          wf.states?.[0]?.name ??
          "",
      );
    }
  }, [formData.workflowId, formData.currentState, workflows]);

  useEffect(() => {
    if (!entityTypeId) return;
    Promise.all([
      fetchWithAuth(`${API_URL}/entity-types/${entityTypeId}`),
      fetchWithAuth(`${API_URL}/entity-types/${entityTypeId}/fields`),
      fetchWithAuth(
        `${API_URL}/workflows?${new URLSearchParams({ entityTypeId }).toString()}`,
      ),
      fetchWithAuth(`${API_URL}/users`),
      fetchAllPages<TeamOption>("/admin/teams"),
    ])
      .then(([etRes, fieldsRes, wfRes, usersRes, allTeams]) => {
        setEntityType((etRes as { data: EntityTypeMeta }).data);
        // isSystem means protected, not hidden (docs/specs/mandatory-ticket-fields.md R2);
        // engine-written fields are never filled in by hand, and virtual fields (helpdesk's
        // severity) have their own built-in control.
        setFields(
          (fieldsRes as { data: EntityField[] }).data.filter(
            (f) => !f.config.readOnly && !f.config.virtual,
          ),
        );
        const wfs = (wfRes as { data?: WorkflowDef[] }).data ?? [];
        setWorkflows(wfs);
        if (wfs.length === 1 && wfs[0])
          updateFormField("workflowId", wfs[0].id);

        const usrs =
          (
            usersRes as {
              data?: Array<{
                userId: string;
                displayName: string;
                loginName: string;
                email: string;
              }>;
            }
          ).data ?? [];
        setUsers(usrs);
        setTeams(allTeams);
      })
      .catch((err: unknown) =>
        setError(
          err instanceof Error
            ? err.message
            : t("entityTypes.failedToLoad", { defaultValue: "Failed to load" }),
        ),
      )
      .finally(() => setLoading(false));
  }, [entityTypeId]);

  async function handleSubmit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!entityTypeId) return;
    // Mandatory platform-wide invariant, mirrored client-side as defense in
    // depth -- POST /entities rejects a request missing any of these
    // regardless, but blocking here avoids a round-trip and points the
    // agent at the Mandate tab instead of a raw server error.
    // The assignee is optional: an unassigned ticket stays on the records list under the
    // "Unassigned" filter (docs/specs/mandatory-ticket-fields.md, 2026-10-19).
    if (!dueDate || !remark.trim()) {
      setError(
        t("entityTypes.dueAndRemarkRequired", {
          defaultValue: "Due Date and Remark are required.",
        }),
      );
      setActiveTab("mandate");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const payload: Record<string, unknown> = {
        entityTypeId,
        fields: fieldValues,
        dueDate: new Date(dueDate).toISOString(),
        remark: remark.trim(),
        severity,
      };
      // At most one of assignedTo/teamId, driven by assignMode; neither leaves it unassigned.
      if (assignMode === "user") {
        if (assignedTo) payload["assignedTo"] = assignedTo;
      } else if (teamId) {
        payload["teamId"] = teamId;
      }
      if (workflowId) payload["workflowId"] = workflowId;
      if (currentState) payload["currentState"] = currentState;
      const res = await fetchWithAuth(`${API_URL}/entities`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      const created = (res as { data: { id: string } }).data;
      const et = getTypeById(entityTypeId);
      const slug = et ? toTypeSlug(et.name) : entityTypeId;
      void navigate(`/records/${slug}/${created.id}`);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t("entityTypes.failedToCreate", {
              defaultValue: "Failed to create",
            }),
      );
      setSaving(false);
    }
  }

  if (loading)
    return (
      <div className="loading-center">
        <div className="spinner" />
        <span className="loader-text">{t("entityTypes.loading")}</span>
      </div>
    );

  const typeName = entityType?.plural
    ? singularize(entityType.plural)
    : (entityType?.name ??
      t("entityTypes.recordFallback", { defaultValue: "Record" }));

  return (
    <div style={{ maxWidth: "720px" }}>
      <div style={{ marginBottom: "8px" }}>
        <Link
          to={`/entity-types/${entityTypeId ?? ""}`}
          className="breadcrumb-link"
        >
          ←{" "}
          {entityType?.plural ??
            t("entityTypes.recordsFallback", { defaultValue: "Records" })}
        </Link>
      </div>

      <h2 className="page-title" style={{ marginBottom: "24px" }}>
        {t("entityTypes.newRecord", {
          type: typeName,
          defaultValue: `New ${typeName}`,
        })}
      </h2>

      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="data-panel"
        style={{ padding: "24px" }}
      >
        {error && (
          <div className="alert alert-error" style={{ marginBottom: "16px" }}>
            {error}
          </div>
        )}

        {workflows.length > 0 && (
          <div className="form-group">
            <label className="form-label">
              {t("entityTypes.workflow", { defaultValue: "Workflow" })}
            </label>
            <select
              className="form-input"
              value={workflowId}
              onChange={(e) => updateFormField("workflowId", e.target.value)}
            >
              <option value="">
                {t("entityTypes.noWorkflow", { defaultValue: "No workflow" })}
              </option>
              {workflows.map((wf) => (
                <option key={wf.id} value={wf.id}>
                  {wf.name}
                </option>
              ))}
            </select>
          </div>
        )}

        {workflowId && availableStates.length > 0 && (
          <div className="form-group">
            <label className="form-label">
              {t("entityTypes.initialState", { defaultValue: "Initial State" })}
            </label>
            <select
              className="form-input"
              value={currentState}
              onChange={(e) => updateFormField("currentState", e.target.value)}
            >
              {availableStates.map((st) => (
                <option key={st.id} value={st.name}>
                  {st.label || st.name}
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
            marginTop: workflows.length > 0 ? "8px" : "0",
            marginBottom: "16px",
          }}
        >
          <button
            type="button"
            onClick={() => setActiveTab("mandate")}
            className={
              activeTab === "mandate" ? "tab-button active" : "tab-button"
            }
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
            {t("entityTypes.mandateTab", { defaultValue: "Required" })}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("other")}
            className={
              activeTab === "other" ? "tab-button active" : "tab-button"
            }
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
            {t("entityTypes.otherTab", { defaultValue: "Other" })}
          </button>
        </div>

        {activeTab === "mandate" && (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: "16px",
            }}
          >
            <div className="form-group" style={{ gridColumn: "1 / -1" }}>
              <label className="form-label">
                {t("entityTypes.assignTo", { defaultValue: "Assign To" })}
              </label>
              <div style={{ display: "flex", gap: "6px", marginBottom: "8px" }}>
                <button
                  type="button"
                  onClick={() => updateFormField("assignMode", "user")}
                  style={{
                    padding: "5px 12px",
                    fontSize: "12.5px",
                    fontWeight: 600,
                    borderRadius: "var(--radius-sm)",
                    border: "1.5px solid var(--border-color)",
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
                  {t("entityTypes.assignModeUser", { defaultValue: "User" })}
                </button>
                <button
                  type="button"
                  onClick={() => updateFormField("assignMode", "team")}
                  style={{
                    padding: "5px 12px",
                    fontSize: "12.5px",
                    fontWeight: 600,
                    borderRadius: "var(--radius-sm)",
                    border: "1.5px solid var(--border-color)",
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
                  {t("entityTypes.assignModeTeam", { defaultValue: "Team" })}
                </button>
              </div>
              {assignMode === "user" ? (
                <UserPicker
                  users={users}
                  value={assignedTo}
                  onChange={(val) => updateFormField("assignedTo", val)}
                  placeholder={t("entityTypes.unassigned", {
                    defaultValue: "Unassigned",
                  })}
                />
              ) : (
                <select
                  className="form-input"
                  value={teamId}
                  onChange={(e) => updateFormField("teamId", e.target.value)}
                >
                  <option value="">
                    {t("entityTypes.unassigned", {
                      defaultValue: "Unassigned",
                    })}
                  </option>
                  {teams.map((tItem) => (
                    <option key={tItem.id} value={tItem.id}>
                      {tItem.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <div className="form-group">
              <label className="form-label">
                {t("entityTypes.dueDate", { defaultValue: "Due Date" })}
                <span style={{ color: "var(--danger)" }}> *</span>
              </label>
              <input
                type="datetime-local"
                className="form-input"
                value={dueDate}
                onChange={(e) => updateFormField("dueDate", e.target.value)}
              />
            </div>
            <div className="form-group">
              <label className="form-label">
                {t("entityTypes.severity", { defaultValue: "Severity" })}
                <span style={{ color: "var(--danger)" }}> *</span>
              </label>
              <SeverityDropdown
                value={severity}
                onChange={(val) => updateFormField("severity", val)}
              />
            </div>
            <div className="form-group" style={{ gridColumn: "1 / -1" }}>
              <label className="form-label">
                {t("entityTypes.remark", { defaultValue: "Remark" })}
                <span style={{ color: "var(--danger)" }}> *</span>
              </label>
              <textarea
                className="form-input"
                rows={3}
                maxLength={4000}
                value={remark}
                onChange={(e) => updateFormField("remark", e.target.value)}
              />
            </div>
            {mandateFields.map((f) => (
              <div
                key={f.id}
                style={
                  f.fieldType === "longtext" ? { gridColumn: "1 / -1" } : {}
                }
                className="form-group"
              >
                <label className="form-label">
                  {f.label}
                  <span style={{ color: "var(--danger)" }}> *</span>
                </label>
                <FieldInput
                  field={f}
                  value={fieldValues[f.name]}
                  required
                  moduleSlug={moduleSlug}
                  entityId={undefined}
                  onChange={(v) =>
                    updateFormField("fieldValues", (p) => ({
                      ...p,
                      [f.name]: v,
                    }))
                  }
                />
              </div>
            ))}
          </div>
        )}

        {activeTab === "other" && (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: "16px",
            }}
          >
            {otherFields.map((f) => (
              <div
                key={f.id}
                style={
                  f.fieldType === "longtext" ? { gridColumn: "1 / -1" } : {}
                }
                className="form-group"
              >
                <label className="form-label">{f.label}</label>
                <FieldInput
                  field={f}
                  value={fieldValues[f.name]}
                  required={false}
                  moduleSlug={moduleSlug}
                  entityId={undefined}
                  onChange={(v) =>
                    updateFormField("fieldValues", (p) => ({
                      ...p,
                      [f.name]: v,
                    }))
                  }
                />
              </div>
            ))}
            {otherFields.length === 0 && (
              <p style={{ color: "var(--text-muted)", margin: "8px 0" }}>
                {t("entityTypes.noOtherFields", {
                  defaultValue: "No other fields defined for this entity type.",
                })}
              </p>
            )}
          </div>
        )}

        <div
          style={{
            display: "flex",
            justifyContent: "flex-end",
            gap: "10px",
            marginTop: "24px",
          }}
        >
          <Button asChild variant="secondary">
            <Link to={`/entity-types/${entityTypeId ?? ""}`}>
              {t("entityTypes.cancel", { defaultValue: "Cancel" })}
            </Link>
          </Button>
          <Button type="submit" variant="primary" disabled={saving}>
            {saving
              ? t("entityTypes.creating", { defaultValue: "Creating…" })
              : t("entityTypes.createTicket", {
                  defaultValue: "Create Ticket",
                })}
          </Button>
        </div>
      </form>
    </div>
  );
}
