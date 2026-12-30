import type React from "react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOne } from "@refinedev/core";
import { useParams, Link } from "react-router-dom";
import {
  Dialog,
  DialogContent,
  DialogClose,
  DialogTitle,
  Button,
  DIALOG_CONTENT_RESET,
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from "@platform/ui";
import { fetchWithAuth, API_URL } from "../../lib/api.js";
import { isRenderableIcon } from "../../lib/icon.js";
import {
  EnumOptionsList,
  enumOptions,
  labelToValue,
  type EnumRow,
} from "../../components/enum-options-list.js";
import { useLineItemsCapability } from "../../lib/use-line-items-capability.js";
import {
  emptyLineItemsForm,
  lineItemsFormFromField,
  lineItemsRequest,
  withServerRefusal,
  type LineItemsForm,
} from "../../lib/line-items-field-form.js";
import { LineItemsFieldSection } from "../../components/line-items-field-section.js";
import {
  showAlert,
  showConfirm,
} from "../../components/global-alert-dialog.js";

type EntityType = {
  id: string;
  name: string;
  plural: string;
  icon: string | null;
  moduleId: string | null;
  allowCustomFields: boolean;
  createdAt: string;
};

type EnumOption = string | { label: string; value: string; color?: string };

type FieldConfig = {
  options?: EnumOption[];
  entityTypeId?: string;
  [key: string]: unknown;
};

type EntityField = {
  id: string;
  name: string;
  label: string;
  fieldType: string;
  config: FieldConfig;
  /** The field's own level; for a line-items field, the table's. */
  sensitivity?: string | undefined;
  isRequired: boolean;
  isIndexed: boolean;
  isSystem: boolean;
  sortOrder: number;
  createdAt: string;
};

// `formula` is not offered: the evaluator never runs, so a new formula field would stay blank
// (ADR-003 Amendment 1, #1246). Existing formula fields still render.
const FIELD_TYPES = [
  "text",
  "longtext",
  "number",
  "currency",
  "date",
  "datetime",
  "boolean",
  "enum",
  "multi_enum",
  "user_ref",
  "entity_ref",
  "file",
  "files",
  "lookup",
] as const;

type FieldTypeVal = (typeof FIELD_TYPES)[number] | "line_items";

type AddFieldForm = {
  name: string;
  label: string;
  fieldType: FieldTypeVal;
  isRequired: boolean;
  isIndexed: boolean;
  sortOrder: number;
  enumRows: EnumRow[];
};

const EMPTY_FIELD: AddFieldForm = {
  name: "",
  label: "",
  fieldType: "text",
  isRequired: false,
  isIndexed: false,
  sortOrder: 0,
  enumRows: [{ label: "" }],
};

const FIELD_TYPE_STYLE: Record<string, { bg: string; color: string }> = {
  text: { bg: "hsla(210, 80%, 55%, 0.12)", color: "hsl(210, 80%, 72%)" },
  longtext: { bg: "hsla(230, 80%, 55%, 0.12)", color: "hsl(230, 80%, 72%)" },
  textarea: { bg: "hsla(250, 80%, 55%, 0.12)", color: "hsl(250, 80%, 72%)" },
  select: { bg: "hsla(280, 80%, 55%, 0.12)", color: "hsl(280, 80%, 72%)" },
  enum: { bg: "hsla(280, 80%, 55%, 0.12)", color: "hsl(280, 80%, 72%)" },
  multi_enum: { bg: "hsla(300, 80%, 55%, 0.12)", color: "hsl(300, 80%, 72%)" },
  entity_ref: { bg: "hsla(30, 80%, 55%, 0.12)", color: "hsl(30, 80%, 72%)" },
  user_ref: { bg: "hsla(170, 70%, 45%, 0.12)", color: "hsl(170, 70%, 62%)" },
  number: { bg: "hsla(150, 70%, 45%, 0.12)", color: "hsl(150, 70%, 62%)" },
  currency: { bg: "hsla(140, 70%, 45%, 0.12)", color: "hsl(140, 70%, 62%)" },
  boolean: { bg: "hsla(45, 90%, 55%, 0.12)", color: "hsl(45, 90%, 67%)" },
  date: { bg: "hsla(0, 70%, 55%, 0.12)", color: "hsl(0, 70%, 72%)" },
  datetime: { bg: "hsla(10, 70%, 55%, 0.12)", color: "hsl(10, 70%, 72%)" },
};

const FALLBACK_STYLE = {
  bg: "hsla(225, 20%, 40%, 0.12)",
  color: "var(--text-muted)",
};

export function EntityTypeDetail(): React.ReactElement {
  // The line-items type is offered only for a tenant platform staff have switched it on for.
  const lineItemsEnabled = useLineItemsCapability();
  const offeredFieldTypes: readonly FieldTypeVal[] = lineItemsEnabled
    ? [...FIELD_TYPES, "line_items"]
    : FIELD_TYPES;
  const { t } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const {
    result: entityType,
    query: { isLoading },
  } = useOne<EntityType>({
    resource: "entity-types",
    id: id ?? "missing",
  });

  const [fields, setFields] = useState<EntityField[]>([]);
  const [fieldsLoading, setFieldsLoading] = useState(true);
  const [fieldsError, setFieldsError] = useState<string | null>(null);
  const [showAddField, setShowAddField] = useState(false);
  const [fieldForm, setFieldForm] = useState<AddFieldForm>(EMPTY_FIELD);
  const [addLineItems, setAddLineItems] =
    useState<LineItemsForm>(emptyLineItemsForm);
  const [savingField, setSavingField] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [deletingFieldId, setDeletingFieldId] = useState<string | null>(null);

  // Edit field state
  const [editingField, setEditingField] = useState<EntityField | null>(null);
  const [editForm, setEditForm] = useState({
    label: "",
    isRequired: false,
    sortOrder: 0,
    enumRows: [{ label: "" }] as EnumRow[],
  });
  const [editLineItems, setEditLineItems] =
    useState<LineItemsForm>(emptyLineItemsForm);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  function loadFields(): void {
    if (!id) return;
    setFieldsLoading(true);
    setFieldsError(null);
    fetchWithAuth(`${API_URL}/entity-types/${id}/fields`)
      .then((res) => {
        const result = res as { data: EntityField[] };
        setFields(result.data);
      })
      .catch((err: unknown) => {
        setFieldsError(
          err instanceof Error
            ? err.message
            : t("entityTypes.failedToLoadFields"),
        );
        setFields([]);
      })
      .finally(() => setFieldsLoading(false));
  }

  useEffect(() => {
    loadFields();
  }, [id]);

  async function handleAddField(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!id) return;
    const isLineItems = fieldForm.fieldType === "line_items";
    // The definition is checked with the same validator the server runs, so a refusal names its column
    // without a round trip. Nothing is sent while there is an error.
    const lineItems = isLineItems ? lineItemsRequest(addLineItems) : null;
    if (lineItems && !lineItems.ok) {
      setAddLineItems(lineItems.form);
      return;
    }
    setSavingField(true);
    setFieldError(null);
    try {
      const config: Record<string, unknown> = {};
      if (
        fieldForm.fieldType === "enum" ||
        fieldForm.fieldType === "multi_enum"
      ) {
        config["options"] = enumOptions(fieldForm.enumRows);
      }
      if (lineItems?.ok) Object.assign(config, lineItems.config);
      await fetchWithAuth(`${API_URL}/entity-types/${id}/fields`, {
        method: "POST",
        body: JSON.stringify({
          name: fieldForm.name.trim(),
          label: fieldForm.label.trim(),
          fieldType: fieldForm.fieldType,
          isRequired: fieldForm.isRequired,
          isIndexed: fieldForm.isIndexed,
          sortOrder: fieldForm.sortOrder,
          config,
          ...(lineItems?.ok ? { sensitivity: lineItems.sensitivity } : {}),
        }),
      });
      setShowAddField(false);
      setFieldForm(EMPTY_FIELD);
      setAddLineItems(emptyLineItemsForm());
      loadFields();
    } catch (err) {
      if (isLineItems) setAddLineItems(withServerRefusal(addLineItems, err));
      setFieldError(
        err instanceof Error ? err.message : t("entityTypes.failedToAddField"),
      );
    } finally {
      setSavingField(false);
    }
  }

  async function handleDeleteField(fieldId: string): Promise<void> {
    if (!id) return;
    setDeletingFieldId(fieldId);
    try {
      await fetchWithAuth(`${API_URL}/entity-types/${id}/fields/${fieldId}`, {
        method: "DELETE",
      });
      loadFields();
    } catch (err) {
      showAlert(
        err instanceof Error
          ? err.message
          : t("entityTypes.failedToDeleteField"),
      );
    } finally {
      setDeletingFieldId(null);
    }
  }

  function openEditField(field: EntityField): void {
    const opts = field.config.options ?? [];
    const enumRows: EnumRow[] =
      opts.length > 0
        ? opts.map((o) => ({ label: typeof o === "string" ? o : o.label }))
        : [{ label: "" }];
    setEditForm({
      label: field.label,
      isRequired: field.isRequired,
      sortOrder: field.sortOrder,
      enumRows,
    });
    if (field.fieldType === "line_items") {
      setEditLineItems(lineItemsFormFromField(field));
    }
    setEditingField(field);
    setEditError(null);
  }

  async function handleSaveField(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!id || !editingField) return;
    // The capability gates creating a field, not editing one that exists: it can read as off while loading,
    // after a failed read, or after platform staff switch it off, and the table must still be editable.
    const isLineItems = editingField.fieldType === "line_items";
    const lineItems = isLineItems ? lineItemsRequest(editLineItems) : null;
    if (lineItems && !lineItems.ok) {
      setEditLineItems(lineItems.form);
      return;
    }
    setSavingEdit(true);
    setEditError(null);
    try {
      const body: Record<string, unknown> = {
        label: editForm.label,
        isRequired: editForm.isRequired,
        sortOrder: editForm.sortOrder,
      };
      if (
        editingField.fieldType === "enum" ||
        editingField.fieldType === "multi_enum"
      ) {
        const options = editForm.enumRows
          .filter((r) => r.label.trim())
          .map((r) => ({
            label: r.label.trim(),
            value: labelToValue(r.label),
          }));
        body["config"] = { ...editingField.config, options };
      }
      if (lineItems?.ok) {
        // The whole definition: the server checks each change against the rules for a field that has rows.
        body["config"] = lineItems.config;
        body["sensitivity"] = lineItems.sensitivity;
      }
      await fetchWithAuth(
        `${API_URL}/entity-types/${id}/fields/${editingField.id}`,
        {
          method: "PATCH",
          body: JSON.stringify(body),
        },
      );
      setEditingField(null);
      loadFields();
    } catch (err) {
      if (isLineItems) setEditLineItems(withServerRefusal(editLineItems, err));
      setEditError(
        err instanceof Error ? err.message : t("entityTypes.saveFailed"),
      );
    } finally {
      setSavingEdit(false);
    }
  }

  const sortedFields = [...fields].sort((a, b) => a.sortOrder - b.sortOrder);
  const selectFields = sortedFields.filter(
    (f) =>
      f.fieldType === "enum" ||
      f.fieldType === "multi_enum" ||
      f.fieldType === "select",
  );

  if (isLoading) {
    return (
      <div className="loading-center">
        <div className="spinner" />
        <span className="loader-text">{t("entityTypes.loading")}</span>
      </div>
    );
  }

  if (!entityType) {
    return (
      <div className="empty-state">
        <h4>{t("entityTypes.notFound")}</h4>
        <Link
          to="/entity-types"
          className="back-link"
          style={{ marginTop: "12px", display: "inline-block" }}
        >
          ← {t("entityTypes.backToEntityTypes")}
        </Link>
      </div>
    );
  }

  return (
    <div>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: "4px",
        }}
      >
        <Link to="/entity-types" className="back-link">
          ← {t("entityTypes.title")}
        </Link>
        <Button
          asChild
          variant="secondary"
          style={{
            fontSize: "13px",
            padding: "6px 14px",
            textDecoration: "none",
          }}
        >
          <Link to={`/entity-types/${id ?? ""}/records`}>
            {t("entityTypes.viewRecords")} →
          </Link>
        </Button>
      </div>

      <div className="detail-header">
        {isRenderableIcon(entityType.icon) ? (
          <span className="detail-icon">{entityType.icon}</span>
        ) : (
          <div className="detail-icon-placeholder">
            {entityType.name.slice(0, 1).toUpperCase()}
          </div>
        )}
        <div>
          <h2 className="page-title" style={{ marginBottom: "6px" }}>
            {entityType.name}
          </h2>
          <div
            style={{
              display: "flex",
              gap: "8px",
              alignItems: "center",
              flexWrap: "wrap",
            }}
          >
            <span style={{ color: "var(--text-muted)", fontSize: "13px" }}>
              {t("entityTypes.pluralLabel")}{" "}
              <span style={{ color: "var(--text-secondary)" }}>
                {entityType.plural}
              </span>
            </span>
            {entityType.moduleId && (
              <span className="badge badge-primary">{entityType.moduleId}</span>
            )}
            {entityType.allowCustomFields && (
              <span className="badge badge-success">
                {t("entityTypes.customFieldsAllowed")}
              </span>
            )}
            <span style={{ color: "var(--text-muted)", fontSize: "12px" }}>
              {t("entityTypes.createdDate", {
                date: new Date(entityType.createdAt).toLocaleDateString(),
                defaultValue: `Created ${new Date(entityType.createdAt).toLocaleDateString()}`,
              })}
            </span>
          </div>
        </div>
      </div>

      <div className="data-panel">
        <div className="panel-header">
          <h3 className="panel-title">{t("entityTypes.fieldsTitle")}</h3>
          <div style={{ display: "flex", gap: "10px", alignItems: "center" }}>
            <span className="badge badge-muted">
              {t("entityTypes.fieldsCount", { count: fields.length })}
            </span>
            {entityType.allowCustomFields && (
              <Button
                variant="primary"
                size="sm"
                onClick={() => setShowAddField(true)}
              >
                + {t("entityTypes.addField")}
              </Button>
            )}
          </div>
        </div>

        {fieldsLoading ? (
          <div style={{ padding: "32px", textAlign: "center" }}>
            <div className="spinner" style={{ margin: "0 auto" }} />
          </div>
        ) : fieldsError ? (
          <div className="alert alert-error">{fieldsError}</div>
        ) : sortedFields.length === 0 ? (
          <div className="empty-state-inline">
            {t("entityTypes.noFieldsDefined")}
          </div>
        ) : (
          <Table scroll={false}>
            <TableHeader>
              <TableRow>
                <TableHead style={{ width: "40px" }}>#</TableHead>
                <TableHead>{t("entityTypes.labelHeader")}</TableHead>
                <TableHead>{t("entityTypes.fieldNameHeader")}</TableHead>
                <TableHead>{t("entityTypes.typeHeader")}</TableHead>
                <TableHead>{t("entityTypes.requiredHeader")}</TableHead>
                <TableHead>{t("entityTypes.indexedHeader")}</TableHead>
                <TableHead>{t("entityTypes.systemHeader")}</TableHead>
                <TableHead style={{ width: "48px" }}></TableHead>
                <TableHead style={{ width: "48px" }}></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sortedFields.map((field) => {
                const style =
                  FIELD_TYPE_STYLE[field.fieldType] ?? FALLBACK_STYLE;
                return (
                  <TableRow key={field.id}>
                    <TableCell
                      style={{ color: "var(--text-muted)", fontSize: "12px" }}
                    >
                      {field.sortOrder}
                    </TableCell>
                    <TableCell style={{ fontWeight: 500 }}>
                      {field.label}
                    </TableCell>
                    <TableCell>
                      <code className="code-inline">{field.name}</code>
                    </TableCell>
                    <TableCell>
                      <span
                        className="badge"
                        style={{
                          backgroundColor: style.bg,
                          color: style.color,
                          border: `1px solid ${style.color}30`,
                        }}
                      >
                        {field.fieldType}
                      </span>
                    </TableCell>
                    <TableCell>
                      {field.isRequired ? (
                        <span className="badge badge-warning">
                          {t("entityTypes.required")}
                        </span>
                      ) : (
                        <span className="text-muted-sm">—</span>
                      )}
                    </TableCell>
                    <TableCell>
                      {field.isIndexed ? (
                        <span className="badge badge-success">
                          {t("entityTypes.yes")}
                        </span>
                      ) : (
                        <span className="text-muted-sm">—</span>
                      )}
                    </TableCell>
                    <TableCell>
                      {field.isSystem ? (
                        <span className="badge badge-muted">
                          {t("entityTypes.systemBadge")}
                        </span>
                      ) : (
                        <span className="text-muted-sm">—</span>
                      )}
                    </TableCell>
                    <TableCell>
                      {/* A system field is protected: the API refuses any change to it. */}
                      {!field.isSystem && (
                        <button
                          className="btn-edit-sm"
                          onClick={() => openEditField(field)}
                          title={t("entityTypes.editField")}
                        >
                          ✎
                        </button>
                      )}
                    </TableCell>
                    <TableCell>
                      {!field.isSystem && (
                        <Button
                          variant="danger"
                          size="sm"
                          disabled={deletingFieldId === field.id}
                          onClick={() => {
                            void showConfirm(
                              t("entityTypes.confirmDeleteNamedField", {
                                label: field.label,
                                defaultValue: `Delete field "${field.label}"?`,
                              }),
                            ).then((confirmed) => {
                              if (confirmed) void handleDeleteField(field.id);
                            });
                          }}
                          title={t("entityTypes.deleteFieldTooltip")}
                        >
                          {deletingFieldId === field.id ? "…" : "✕"}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </div>

      {selectFields.length > 0 && (
        <div className="data-panel">
          <div className="panel-header">
            <h3 className="panel-title">
              {t("entityTypes.enumSelectOptions")}
            </h3>
          </div>
          <div
            style={{ display: "flex", flexDirection: "column", gap: "16px" }}
          >
            {selectFields.map((f) => {
              const opts = f.config.options ?? [];
              return (
                <div key={f.id}>
                  <div
                    style={{
                      fontSize: "13px",
                      color: "var(--text-secondary)",
                      fontWeight: 500,
                      marginBottom: "8px",
                    }}
                  >
                    {f.label}{" "}
                    <code className="code-inline" style={{ marginLeft: "6px" }}>
                      {f.name}
                    </code>
                  </div>
                  <div
                    style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}
                  >
                    {opts.map((opt) => {
                      const label = typeof opt === "string" ? opt : opt.label;
                      const value = typeof opt === "string" ? opt : opt.value;
                      const color =
                        typeof opt === "string" ? undefined : opt.color;
                      return (
                        <span
                          key={value}
                          className="badge badge-muted"
                          style={
                            color
                              ? {
                                  borderLeft: `3px solid ${color}`,
                                  paddingLeft: "6px",
                                }
                              : undefined
                          }
                        >
                          {label}
                        </span>
                      );
                    })}
                    {opts.length === 0 && (
                      <span className="text-muted-sm">
                        {t("entityTypes.noOptionsConfigured")}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <Dialog
        open={showAddField}
        onOpenChange={(next) => {
          if (!next) setShowAddField(false);
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="modal"
          style={DIALOG_CONTENT_RESET}
        >
          <div className="modal-header">
            <DialogTitle asChild>
              <h3 className="modal-title">{t("entityTypes.addField")}</h3>
            </DialogTitle>
            <DialogClose asChild>
              <button
                type="button"
                className="modal-close"
                aria-label={t("entityTypes.close")}
              >
                ×
              </button>
            </DialogClose>
          </div>
          <form onSubmit={(e) => void handleAddField(e)}>
            <div className="modal-body">
              {fieldError && (
                <div
                  className="alert alert-error"
                  style={{ marginBottom: "16px" }}
                >
                  {fieldError}
                </div>
              )}
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label">
                    {t("entityTypes.labelField")} *
                  </label>
                  <input
                    className="form-input"
                    placeholder={t("entityTypes.labelPlaceholder")}
                    value={fieldForm.label}
                    onChange={(e) => {
                      const label = e.target.value;
                      const name = label
                        .toLowerCase()
                        .replace(/\s+/g, "_")
                        .replace(/[^a-z0-9_]/g, "");
                      setFieldForm((f) => ({ ...f, label, name }));
                    }}
                    required
                    autoFocus
                  />
                </div>
                <div className="form-group">
                  <label className="form-label">
                    {t("entityTypes.fieldName")} *
                  </label>
                  <input
                    className="form-input"
                    placeholder={t("entityTypes.fieldNameInputPlaceholder")}
                    value={fieldForm.name}
                    onChange={(e) =>
                      setFieldForm((f) => ({ ...f, name: e.target.value }))
                    }
                    pattern="^[a-z_][a-z0-9_]*$"
                    title={t("entityTypes.snakeCaseOnly")}
                    required
                  />
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label">
                    {t("entityTypes.fieldType")} *
                  </label>
                  <select
                    className="form-input"
                    value={fieldForm.fieldType}
                    onChange={(e) =>
                      setFieldForm((f) => ({
                        ...f,
                        fieldType: e.target.value as FieldTypeVal,
                      }))
                    }
                  >
                    {offeredFieldTypes.map((ft) => (
                      <option key={ft} value={ft}>
                        {ft}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="form-group">
                  <label className="form-label">
                    {t("entityTypes.sortOrder")}
                  </label>
                  <input
                    className="form-input"
                    type="number"
                    min={0}
                    value={fieldForm.sortOrder}
                    onChange={(e) =>
                      setFieldForm((f) => ({
                        ...f,
                        sortOrder: parseInt(e.target.value) || 0,
                      }))
                    }
                  />
                </div>
              </div>
              {(fieldForm.fieldType === "enum" ||
                fieldForm.fieldType === "multi_enum") && (
                <div className="form-group">
                  <label className="form-label">
                    {t("entityTypes.options")}
                  </label>
                  <EnumOptionsList
                    rows={fieldForm.enumRows}
                    onChange={(rows) =>
                      setFieldForm((f) => ({ ...f, enumRows: rows }))
                    }
                  />
                </div>
              )}
              {lineItemsEnabled && fieldForm.fieldType === "line_items" && (
                <div className="form-group">
                  <LineItemsFieldSection
                    form={addLineItems}
                    onChange={setAddLineItems}
                    disabled={savingField}
                    idPrefix="add-line-items"
                  />
                </div>
              )}
              <div style={{ display: "flex", gap: "24px" }}>
                <label className="form-checkbox">
                  <input
                    type="checkbox"
                    checked={fieldForm.isRequired}
                    onChange={(e) =>
                      setFieldForm((f) => ({
                        ...f,
                        isRequired: e.target.checked,
                      }))
                    }
                  />
                  <span>{t("entityTypes.required")}</span>
                </label>
                <label className="form-checkbox">
                  <input
                    type="checkbox"
                    checked={fieldForm.isIndexed}
                    onChange={(e) =>
                      setFieldForm((f) => ({
                        ...f,
                        isIndexed: e.target.checked,
                      }))
                    }
                  />
                  <span>{t("entityTypes.indexed")}</span>
                </label>
              </div>
            </div>
            <div className="modal-footer">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setShowAddField(false)}
              >
                {t("entityTypes.cancel")}
              </Button>
              <Button type="submit" variant="primary" disabled={savingField}>
                {savingField
                  ? t("entityTypes.adding")
                  : t("entityTypes.addField")}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
      {/* ── Edit Field Modal ──────────────────────────────────────────── */}
      <Dialog
        open={editingField !== null}
        onOpenChange={(next) => {
          if (!next) setEditingField(null);
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="modal"
          style={DIALOG_CONTENT_RESET}
        >
          <div className="modal-header">
            <DialogTitle asChild>
              <h3 className="modal-title">
                {t("entityTypes.editFieldTitle", {
                  label: editingField?.label,
                  defaultValue: `Edit Field — ${editingField?.label ?? ""}`,
                })}
              </h3>
            </DialogTitle>
            <DialogClose asChild>
              <button
                type="button"
                className="modal-close"
                aria-label={t("entityTypes.close")}
              >
                ×
              </button>
            </DialogClose>
          </div>
          <form onSubmit={(e) => void handleSaveField(e)}>
            <div className="modal-body">
              {editError && (
                <div
                  className="alert alert-error"
                  style={{ marginBottom: "16px" }}
                >
                  {editError}
                </div>
              )}
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label">
                    {t("entityTypes.labelField")} *
                  </label>
                  <input
                    className="form-input"
                    value={editForm.label}
                    onChange={(e) =>
                      setEditForm((f) => ({ ...f, label: e.target.value }))
                    }
                    required
                    autoFocus
                  />
                </div>
                <div className="form-group">
                  <label className="form-label">
                    {t("entityTypes.sortOrder")}
                  </label>
                  <input
                    className="form-input"
                    type="number"
                    min={0}
                    value={editForm.sortOrder}
                    onChange={(e) =>
                      setEditForm((f) => ({
                        ...f,
                        sortOrder: parseInt(e.target.value) || 0,
                      }))
                    }
                  />
                </div>
              </div>

              {(editingField?.fieldType === "enum" ||
                editingField?.fieldType === "multi_enum") && (
                <div className="form-group">
                  <label className="form-label">
                    {t("entityTypes.options")}
                  </label>
                  <EnumOptionsList
                    rows={editForm.enumRows}
                    onChange={(rows) =>
                      setEditForm((f) => ({ ...f, enumRows: rows }))
                    }
                  />
                </div>
              )}

              {editingField?.fieldType === "line_items" && (
                <div className="form-group">
                  <LineItemsFieldSection
                    form={editLineItems}
                    onChange={setEditLineItems}
                    disabled={savingEdit}
                    idPrefix="edit-line-items"
                  />
                </div>
              )}

              <label className="form-checkbox">
                <input
                  type="checkbox"
                  checked={editForm.isRequired}
                  onChange={(e) =>
                    setEditForm((f) => ({
                      ...f,
                      isRequired: e.target.checked,
                    }))
                  }
                />
                <span>{t("entityTypes.required")}</span>
              </label>
            </div>
            <div className="modal-footer">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setEditingField(null)}
              >
                {t("entityTypes.cancel")}
              </Button>
              <Button type="submit" variant="primary" disabled={savingEdit}>
                {savingEdit
                  ? t("entityTypes.saving")
                  : t("entityTypes.saveChanges")}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
