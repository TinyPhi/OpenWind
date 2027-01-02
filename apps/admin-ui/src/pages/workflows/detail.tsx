import { useTranslation } from "react-i18next";
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  TRANSITION_OUTCOMES,
  WorkflowCanvas,
  type CanvasDraft,
  type TransitionOutcome,
} from "../../components/workflow-canvas.js";
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  useSortable,
  horizontalListSortingStrategy,
  verticalListSortingStrategy,
  arrayMove,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useParams, Link, useNavigate } from "react-router-dom";
import { ConfirmDeleteDialog } from "../../components/confirm-delete-dialog.js";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogClose,
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel,
  Button,
  IconButton,
  DIALOG_CONTENT_RESET,
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from "@platform/ui";
import { initials } from "../../lib/format.js";

// useBlocker requires a data router (createBrowserRouter), but this app uses
// BrowserRouter. This shim intercepts history.pushState/replaceState to provide
// the same { state, proceed, reset } API without data-router internals.
function useHistoryBlocker(when: boolean): {
  state: "unblocked" | "blocked";
  proceed: () => void;
  reset: () => void;
} {
  const [blockedUrl, setBlockedUrl] = useState<string | null>(null);
  const whenRef = useRef(when);
  useEffect(() => {
    whenRef.current = when;
  }, [when]);

  useEffect(() => {
    const orig = window.history.pushState.bind(window.history);
    const origReplace = window.history.replaceState.bind(window.history);

    function intercept(
      fn: typeof orig,
      data: unknown,
      unused: string,
      url?: string | URL | null,
    ): void {
      if (whenRef.current && url !== null && url !== undefined) {
        setBlockedUrl(typeof url === "string" ? url : url.toString());
        return;
      }
      fn(data, unused, url as string);
    }

    window.history.pushState = (d, u, url) => intercept(orig, d, u, url);
    window.history.replaceState = (d, u, url) =>
      intercept(origReplace, d, u, url);

    return () => {
      window.history.pushState = orig;
      window.history.replaceState = origReplace;
    };
  }, []);

  const proceed = useCallback(() => {
    const url = blockedUrl;
    setBlockedUrl(null);
    if (url) window.history.pushState(null, "", url);
  }, [blockedUrl]);

  const reset = useCallback(() => setBlockedUrl(null), []);

  return {
    state: blockedUrl !== null ? "blocked" : "unblocked",
    proceed,
    reset,
  };
}
import { fetchWithAuth, API_URL } from "../../lib/api.js";
import { fetchUsersShared, toUserOption } from "../../lib/use-users.js";
import {
  roleNoticeFromSave,
  type RoleNotice,
} from "../../lib/workflow-roles-client.js";
import { reorderFields } from "../../lib/field-order.js";
import {
  EnumOptionsList,
  enumOptions,
  type EnumRow,
} from "../../components/enum-options-list.js";
import { useEntityTypes } from "../../entity-type-context.js";
import { userManager } from "../../authProvider.js";
import { MultiUserPicker } from "../../components/user-picker.js";
import type { UserOption } from "../../components/user-picker.js";
import { toWorkflowSlug } from "../../lib/format.js";
import { rolesFromProfile } from "../../lib/identity-claims.js";

type WorkflowState = {
  id: string;
  name: string;
  label: string;
  color: string | null;
  isTerminal: boolean;
  slaHours: number | null;
  sortOrder: number;
};

type WorkflowTransition = {
  id: string;
  fromState: string;
  toState: string;
  label: string;
  allowedRoles: string[];
  requiresComment: boolean;
  requiresFields: string[];
  servicePermitted?: boolean;
  outcome?: TransitionOutcome | null;
  deciding?: boolean;
  sortOrder: number;
};

type WorkflowFull = {
  id: string;
  name: string;
  entityTypeId: string;
  initialState: string;
  isActive: boolean;
  createdBy: string | null;
  assignedTo: string[] | null;
  createdAt: string;
  states: WorkflowState[];
  transitions: WorkflowTransition[];
  maxChildDepth: number | null;
  maxChildrenPerParent: number | null;
  allowAutoGrantOnMention: boolean;
  allowStateOverride: boolean;
};

type EntityField = {
  id: string;
  name: string;
  label: string;
  fieldType: string;
  isRequired: boolean;
  isIndexed: boolean;
  /** Protected: can't be edited, deleted or moved (the API refuses). */
  isSystem: boolean;
  sortOrder: number;
};

type AddFieldForm = {
  name: string;
  label: string;
  fieldType: string;
  isRequired: boolean;
  enumRows: EnumRow[];
};

const EMPTY_FIELD: AddFieldForm = {
  name: "",
  label: "",
  fieldType: "text",
  isRequired: false,
  enumRows: [{ label: "" }],
};

const FIELD_TYPES = [
  { value: "text", label: "Text", labelKey: "entityTypes.fieldTypeText" },
  {
    value: "longtext",
    label: "Long Text",
    labelKey: "entityTypes.fieldTypeLongText",
  },
  { value: "number", label: "Number", labelKey: "entityTypes.fieldTypeNumber" },
  {
    value: "currency",
    label: "Currency",
    labelKey: "entityTypes.fieldTypeCurrency",
  },
  { value: "date", label: "Date", labelKey: "entityTypes.fieldTypeDate" },
  {
    value: "boolean",
    label: "Boolean",
    labelKey: "entityTypes.fieldTypeBoolean",
  },
  {
    value: "enum",
    label: "Enum (select)",
    labelKey: "entityTypes.fieldTypeEnum",
  },
];

type AddStateForm = {
  name: string;
  label: string;
  color: string;
  isTerminal: boolean;
  slaHours: string;
  sortOrder: string;
};

type AddTransitionForm = {
  fromState: string;
  toState: string;
  label: string;
  allowedRoles: string[];
  requiresComment: boolean;
  servicePermitted: boolean;
  outcome: TransitionOutcome | "";
};

interface FieldModalState {
  showAdd: boolean;
  editing: EntityField | null;
  form: AddFieldForm;
  saving: boolean;
  error: string | null;
  deletingId: string | null;
}

interface StateModalState {
  showAdd: boolean;
  editing: WorkflowState | null;
  form: AddStateForm;
  saving: boolean;
  error: string | null;
  deletingId: string | null;
}

interface TransitionModalState {
  showAdd: boolean;
  editing: WorkflowTransition | null;
  form: AddTransitionForm;
  saving: boolean;
  error: string | null;
  deletingId: string | null;
}

interface DeleteWorkflowModalState {
  show: boolean;
  deleting: boolean;
  error: string | null;
}

const EMPTY_STATE: AddStateForm = {
  name: "",
  label: "",
  color: "#6366f1",
  isTerminal: false,
  slaHours: "",
  sortOrder: "0",
};

const EMPTY_TRANSITION: AddTransitionForm = {
  fromState: "",
  toState: "",
  label: "",
  allowedRoles: [],
  requiresComment: false,
  servicePermitted: false,
  outcome: "",
};

/**
 * Integration contract T20 (D9): whether a registered service may make this transition. Off by
 * default, and never on a transition into a final step; the API refuses that with a 422 too.
 */
export function ServicePermittedCheckbox({
  checked,
  targetIsTerminal,
  outcomeDeciding = false,
  onChange,
}: {
  checked: boolean;
  targetIsTerminal: boolean;
  outcomeDeciding?: boolean;
  onChange: (checked: boolean) => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const disabled = targetIsTerminal || outcomeDeciding;
  return (
    <label className="form-checkbox">
      <input
        type="checkbox"
        checked={checked && !disabled}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>
        {t("workflows.servicePermitted")}
        <span className="form-hint">
          {targetIsTerminal
            ? t("workflows.servicePermittedFinalStep")
            : outcomeDeciding
              ? t("workflows.servicePermittedDeciding")
              : t("workflows.servicePermittedHint")}
        </span>
      </span>
    </label>
  );
}

function StateDot({ color }: { color: string | null }): React.ReactElement {
  return (
    <span
      className="state-dot"
      style={{ backgroundColor: color ?? "var(--accent-primary)" }}
    />
  );
}

/* ── Sortable field row (drag-and-drop reorder on Fields tab) ── */
function SortableFieldRow({
  field,
  children,
  dragDisabled,
}: {
  field: EntityField;
  children: React.ReactNode;
  dragDisabled: boolean;
}): React.ReactElement {
  const { t } = useTranslation();
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: field.id, disabled: dragDisabled });

  return (
    <TableRow
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition: transition ?? undefined,
        opacity: isDragging ? 0.5 : 1,
        background: isDragging ? "var(--bg-secondary)" : undefined,
      }}
    >
      <TableCell style={{ width: "28px", padding: "0 0 0 8px" }}>
        {!dragDisabled && (
          <span
            {...attributes}
            {...listeners}
            style={{
              cursor: "grab",
              display: "inline-flex",
              color: "var(--text-tertiary)",
              touchAction: "none",
            }}
            title={t("workflows.dragToReorder")}
          >
            <svg width="10" height="14" viewBox="0 0 10 14" fill="none">
              <circle cx="3" cy="2.5" r="1.2" fill="currentColor" />
              <circle cx="7" cy="2.5" r="1.2" fill="currentColor" />
              <circle cx="3" cy="7" r="1.2" fill="currentColor" />
              <circle cx="7" cy="7" r="1.2" fill="currentColor" />
              <circle cx="3" cy="11.5" r="1.2" fill="currentColor" />
              <circle cx="7" cy="11.5" r="1.2" fill="currentColor" />
            </svg>
          </span>
        )}
      </TableCell>
      {children}
    </TableRow>
  );
}

/* ── State Edit Popover (T16) ───────────────────────────────── */
function StateEditPopover({
  state,
  workflowId,
  anchorLeft,
  onSave,
  onClose,
}: {
  state: WorkflowState;
  workflowId: string | null;
  anchorLeft: number;
  onSave: () => void;
  onClose: () => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const [form, setForm] = useState({
    label: state.label,
    color: state.color ?? "#6366f1",
    slaHours: state.slaHours !== null ? String(state.slaHours) : "",
    isTerminal: state.isTerminal,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClick(e: MouseEvent): void {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node))
        onClose();
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [onClose]);

  async function handleSave(): Promise<void> {
    if (!workflowId) return;
    setSaving(true);
    setError(null);
    try {
      await fetchWithAuth(
        `${API_URL}/workflows/${workflowId}/states/${state.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            label: form.label.trim(),
            color: form.color || undefined,
            slaHours: form.slaHours ? parseInt(form.slaHours, 10) : null,
            isTerminal: form.isTerminal,
          }),
        },
      );
      onSave();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("workflows.failedToSave"),
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      ref={popoverRef}
      style={{
        position: "absolute",
        top: "calc(100% + 8px)",
        left: Math.max(0, anchorLeft),
        width: "240px",
        background: "var(--bg-primary)",
        border: "1px solid var(--border-color)",
        borderRadius: "12px",
        boxShadow: "var(--shadow-lg)",
        padding: "16px",
        zIndex: 200,
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: "12px",
        }}
      >
        <span style={{ fontWeight: 600, fontSize: "13px" }}>
          {t("workflows.edit")}:{" "}
          <code style={{ fontSize: "11px" }}>{state.name}</code>
        </span>
        <button
          onClick={onClose}
          aria-label={t("workflows.close")}
          style={{
            background: "none",
            border: "none",
            cursor: "pointer",
            fontSize: "16px",
            color: "var(--text-muted)",
            lineHeight: 1,
            padding: "0 2px",
          }}
        >
          ×
        </button>
      </div>

      <div className="form-group" style={{ marginBottom: "10px" }}>
        <label className="form-label">{t("workflows.label")}</label>
        <input
          className="form-input"
          value={form.label}
          onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))}
          autoFocus
        />
      </div>

      <div className="form-group" style={{ marginBottom: "10px" }}>
        <label className="form-label">{t("workflows.color")}</label>
        <div style={{ display: "flex", gap: "8px" }}>
          <input
            type="color"
            value={form.color}
            onChange={(e) => setForm((f) => ({ ...f, color: e.target.value }))}
            style={{
              width: "36px",
              height: "32px",
              border: "none",
              borderRadius: "4px",
              cursor: "pointer",
            }}
          />
          <input
            className="form-input"
            value={form.color}
            onChange={(e) => setForm((f) => ({ ...f, color: e.target.value }))}
            style={{ flex: 1, fontSize: "12px" }}
          />
        </div>
      </div>

      <div className="form-group" style={{ marginBottom: "10px" }}>
        <label className="form-label">
          {t("workflows.deadlineReminderHours")}
        </label>
        <input
          type="number"
          className="form-input"
          min={1}
          placeholder={t("workflows.slaHoursPlaceholder")}
          value={form.slaHours}
          onChange={(e) => setForm((f) => ({ ...f, slaHours: e.target.value }))}
        />
      </div>

      <label
        style={{
          display: "flex",
          alignItems: "center",
          gap: "8px",
          fontSize: "13px",
          marginBottom: "14px",
          cursor: "pointer",
        }}
      >
        <input
          type="checkbox"
          checked={form.isTerminal}
          onChange={(e) =>
            setForm((f) => ({ ...f, isTerminal: e.target.checked }))
          }
        />
        <span>
          {t("workflows.isFinalStep")}
          <br />
          <span style={{ fontWeight: 400, color: "var(--text-muted)" }}>
            {t("workflows.isFinalStepHelp")}
          </span>
        </span>
      </label>

      {error && (
        <div
          className="alert alert-error"
          style={{ marginBottom: "10px", fontSize: "12px" }}
        >
          {error}
        </div>
      )}

      <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
        <Button
          variant="secondary"
          onClick={onClose}
          disabled={saving}
          style={{ fontSize: "12px" }}
        >
          {t("workflows.cancel")}
        </Button>
        <Button
          variant="primary"
          onClick={() => void handleSave()}
          disabled={saving || !form.label.trim()}
          style={{ fontSize: "12px" }}
        >
          {saving ? t("workflows.saving") : t("workflows.save")}
        </Button>
      </div>
    </div>
  );
}

/* ── Sortable state node (T17) ──────────────────────────────── */
function SortableStateNode({
  state,
  isInitial,
  isLast,
  onEdit,
  setRef,
}: {
  state: WorkflowState;
  isInitial: boolean;
  isLast: boolean;
  onEdit: () => void;
  setRef: (el: HTMLDivElement | null) => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: state.id });
  const accent = state.color ?? "var(--accent-primary)";

  function handleRef(el: HTMLDivElement | null): void {
    // useSortable.setNodeRef expects Element | null; our custom map stores HTMLDivElement.
    // The double cast bridges the type gap — the runtime value is the same HTMLDivElement.
    setNodeRef(el as unknown as HTMLElement);
    setRef(el);
  }

  return (
    <React.Fragment>
      <div
        ref={handleRef}
        style={{
          transform: CSS.Transform.toString(transform),
          transition: transition ?? undefined,
          opacity: isDragging ? 0.45 : 1,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: "6px",
          minWidth: "90px",
          cursor: "grab",
        }}
        {...attributes}
        {...listeners}
      >
        <div
          className="workflow-drag-handle"
          style={{
            width: "36px",
            height: "36px",
            borderRadius: "50%",
            background: `${accent}22`,
            border: `2px solid ${accent}`,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            position: "relative",
            cursor: "pointer",
            ["--drag-glow" as string]: `${accent}44`,
          }}
          onClick={(e) => {
            e.stopPropagation();
            onEdit();
          }}
          title={t("workflows.clickToEditStep")}
        >
          <span
            style={{
              width: "10px",
              height: "10px",
              borderRadius: "50%",
              background: accent,
              display: "block",
            }}
          />
          {isInitial && (
            <span
              style={{
                position: "absolute",
                top: "-8px",
                left: "50%",
                transform: "translateX(-50%)",
                fontSize: "9px",
                fontWeight: 700,
                color: "var(--accent-primary)",
                letterSpacing: "0.3px",
                whiteSpace: "nowrap",
              }}
            >
              {t("workflows.startUpper")}
            </span>
          )}
          {state.isTerminal && (
            <span
              style={{
                position: "absolute",
                bottom: "-8px",
                left: "50%",
                transform: "translateX(-50%)",
                fontSize: "9px",
                fontWeight: 700,
                color: "var(--text-muted)",
                letterSpacing: "0.3px",
                whiteSpace: "nowrap",
              }}
            >
              {t("workflows.endUpper")}
            </span>
          )}
        </div>
        <div style={{ textAlign: "center" }}>
          <div
            style={{
              fontSize: "12px",
              fontWeight: 600,
              color: "var(--text-primary)",
              lineHeight: 1.2,
            }}
          >
            {state.label}
          </div>
          {state.slaHours !== null && (
            <div
              style={{
                fontSize: "10px",
                color: "var(--warning)",
                fontWeight: 600,
                marginTop: "2px",
              }}
            >
              {t("workflows.deadline")}: {state.slaHours}h
            </div>
          )}
        </div>
      </div>
      {!isLast && (
        <div
          style={{
            flex: 1,
            minWidth: "24px",
            height: "2px",
            background: "var(--border-color)",
            position: "relative",
            top: "-12px",
            margin: "0 4px",
          }}
        >
          <span
            style={{
              position: "absolute",
              right: "-4px",
              top: "50%",
              transform: "translateY(-50%)",
              color: "var(--text-muted)",
              fontSize: "14px",
              lineHeight: 1,
            }}
          >
            ›
          </span>
        </div>
      )}
    </React.Fragment>
  );
}

/* ── UX4G Pipeline Flow (T16 + T17 + T18) ──────────────────── */
function StateFlowDiagram({
  states,
  transitions,
  initialState,
  workflowId,
  onStateUpdated,
}: {
  states: WorkflowState[];
  transitions: WorkflowTransition[];
  initialState: string;
  workflowId: string | null;
  onStateUpdated: () => void;
}): React.ReactElement {
  const [localStates, setLocalStates] = useState(() =>
    [...states].sort((a, b) => a.sortOrder - b.sortOrder),
  );
  const [popoverState, setPopoverState] = useState<WorkflowState | null>(null);
  const [popoverLeft, setPopoverLeft] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const nodeRefs = useRef(new Map<string, HTMLDivElement>());
  const [nodeCenters, setNodeCenters] = useState<Record<string, number>>({});
  const [containerWidth, setContainerWidth] = useState(0);

  // Sync when parent refetches
  useEffect(() => {
    setLocalStates([...states].sort((a, b) => a.sortOrder - b.sortOrder));
  }, [states]);

  const measureNodes = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    const containerRect = container.getBoundingClientRect();
    const centers: Record<string, number> = {};
    for (const [sid, el] of nodeRefs.current) {
      const rect = el.getBoundingClientRect();
      centers[sid] = rect.left + rect.width / 2 - containerRect.left;
    }
    setNodeCenters(centers);
    setContainerWidth(containerRect.width);
  }, []);

  // Re-measure when state list changes (nodes added/removed/reordered).
  useLayoutEffect(() => {
    measureNodes();
  }, [localStates, measureNodes]);

  // Re-measure on container resize so SVG arcs stay accurate after window resize.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const ro = new ResizeObserver(measureNodes);
    ro.observe(container);
    return () => ro.disconnect();
  }, [measureNodes]);

  const sensors = useSensors(useSensor(PointerSensor));

  async function handleDragEnd(event: DragEndEvent): Promise<void> {
    const { active, over } = event;
    if (!over || active.id === over.id || !workflowId) return;

    const oldIndex = localStates.findIndex((s) => s.id === active.id);
    const newIndex = localStates.findIndex((s) => s.id === over.id);
    const reordered = arrayMove(localStates, oldIndex, newIndex).map(
      (s, i) => ({
        ...s,
        sortOrder: i * 10,
      }),
    );

    // Optimistic
    setLocalStates(reordered);

    const snapshot = localStates;
    // Build id→sortOrder map from snapshot so we compare by identity, not position.
    // Comparing reordered[i] against snapshot[i] is wrong: after a drag they are different states.
    const oldOrderMap = new Map(snapshot.map((s) => [s.id, s.sortOrder]));
    try {
      await Promise.all(
        reordered
          .filter((s) => s.sortOrder !== (oldOrderMap.get(s.id) ?? -1))
          .map((s) =>
            fetchWithAuth(`${API_URL}/workflows/${workflowId}/states/${s.id}`, {
              method: "PATCH",
              body: JSON.stringify({ sortOrder: s.sortOrder }),
            }),
          ),
      );
      onStateUpdated();
    } catch {
      setLocalStates(snapshot);
    }
  }

  function openPopover(state: WorkflowState): void {
    setPopoverState(state);
    const el = nodeRefs.current.get(state.id);
    const container = containerRef.current;
    if (el && container) {
      const elRect = el.getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();
      setPopoverLeft(elRect.left - containerRect.left + elRect.width / 2 - 120);
    }
  }

  // T18: SVG arcs for non-adjacent transitions
  const stateIndexMap = new Map(localStates.map((s, i) => [s.name, i]));
  const nonAdjacentTransitions = transitions.filter((t) => {
    const fromIdx = stateIndexMap.get(t.fromState) ?? -1;
    const toIdx = stateIndexMap.get(t.toState) ?? -1;
    return fromIdx >= 0 && toIdx >= 0 && Math.abs(fromIdx - toIdx) > 1;
  });
  const maxArcHeight =
    nonAdjacentTransitions.length > 0
      ? Math.max(
          ...nonAdjacentTransitions.map((t) => {
            const gap =
              Math.abs(
                (stateIndexMap.get(t.fromState) ?? 0) -
                  (stateIndexMap.get(t.toState) ?? 0),
              ) - 1;
            return gap * 18 + 20;
          }),
        )
      : 0;

  return (
    <div ref={containerRef} style={{ position: "relative" }}>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={(e) => void handleDragEnd(e)}
      >
        <SortableContext
          items={localStates.map((s) => s.id)}
          strategy={horizontalListSortingStrategy}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "0",
              flexWrap: "wrap",
              padding: "8px 0 4px",
            }}
          >
            {localStates.map((state, i) => (
              <SortableStateNode
                key={state.id}
                state={state}
                isInitial={state.name === initialState}
                isLast={i === localStates.length - 1}
                onEdit={() => openPopover(state)}
                setRef={(el) => {
                  if (el) nodeRefs.current.set(state.id, el);
                  else nodeRefs.current.delete(state.id);
                }}
              />
            ))}
          </div>
        </SortableContext>
      </DndContext>

      {/* SVG arcs for non-adjacent transitions (T18) */}
      {nonAdjacentTransitions.length > 0 && containerWidth > 0 && (
        <svg
          width={containerWidth}
          height={maxArcHeight}
          style={{
            display: "block",
            overflow: "visible",
            pointerEvents: "none",
          }}
        >
          <defs>
            <marker
              id="arc-arrow"
              markerWidth="6"
              markerHeight="6"
              refX="5"
              refY="3"
              orient="auto"
            >
              <path
                d="M 0 0 L 6 3 L 0 6 Z"
                fill="var(--accent-primary)"
                opacity="0.55"
              />
            </marker>
          </defs>
          {nonAdjacentTransitions.map((t) => {
            const fromState = localStates.find((s) => s.name === t.fromState);
            const toState = localStates.find((s) => s.name === t.toState);
            if (!fromState || !toState) return null;
            const x1 = nodeCenters[fromState.id] ?? 0;
            const x2 = nodeCenters[toState.id] ?? 0;
            const gap =
              Math.abs(
                (stateIndexMap.get(t.fromState) ?? 0) -
                  (stateIndexMap.get(t.toState) ?? 0),
              ) - 1;
            const arcH = gap * 18 + 20;
            const cx = (x1 + x2) / 2;
            return (
              <path
                key={t.id}
                d={`M ${x1} 4 Q ${cx} ${arcH} ${x2} 4`}
                fill="none"
                stroke="var(--accent-primary)"
                strokeWidth="1.5"
                strokeDasharray="5 3"
                opacity="0.55"
                markerEnd="url(#arc-arrow)"
              />
            );
          })}
        </svg>
      )}

      {/* State inline edit popover (T16) */}
      {popoverState && (
        <StateEditPopover
          state={popoverState}
          workflowId={workflowId}
          anchorLeft={popoverLeft}
          onSave={() => {
            setPopoverState(null);
            onStateUpdated();
          }}
          onClose={() => setPopoverState(null)}
        />
      )}
    </div>
  );
}

/* ── KPI Chip ───────────────────────────────────────────────── */
function KpiChip({
  label,
  value,
  accent,
}: {
  label: string;
  value: string | number;
  accent: string;
}): React.ReactElement {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: "2px",
        padding: "10px 20px",
        background: "var(--bg-card)",
        border: "1px solid var(--border-color)",
        borderTop: `3px solid ${accent}`,
        borderRadius: "8px",
        minWidth: "90px",
      }}
    >
      <span
        style={{
          fontSize: "20px",
          fontWeight: 700,
          color: accent,
          lineHeight: 1,
          fontFamily: "var(--font-heading)",
        }}
      >
        {value}
      </span>
      <span
        style={{
          fontSize: "10px",
          fontWeight: 600,
          color: "var(--text-muted)",
          textTransform: "uppercase",
          letterSpacing: "0.5px",
        }}
      >
        {label}
      </span>
    </div>
  );
}

/* ── Section Header ─────────────────────────────────────────── */
function SectionHeader({
  label,
  count,
  action,
}: {
  label: string;
  count?: number;
  action?: React.ReactNode;
}): React.ReactElement {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        marginBottom: "16px",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
        <span
          style={{
            fontSize: "11px",
            fontWeight: 700,
            color: "var(--text-muted)",
            textTransform: "uppercase",
            letterSpacing: "0.8px",
          }}
        >
          {label}
        </span>
        {count !== undefined && (
          <span
            style={{
              fontSize: "11px",
              fontWeight: 700,
              color: "var(--accent-primary)",
              background: "hsla(250,84%,60%,.1)",
              border: "1px solid hsla(250,84%,60%,.2)",
              borderRadius: "20px",
              padding: "1px 8px",
            }}
          >
            {count}
          </span>
        )}
      </div>
      {action}
    </div>
  );
}

function AssignedUserChip({
  userId,
  user,
  isCreator,
  canRemove,
  savingAssign,
  onRemove,
}: {
  userId: string;
  user: UserOption | undefined;
  isCreator: boolean;
  canRemove: boolean;
  savingAssign: boolean;
  onRemove: () => void;
}): React.ReactElement {
  const { t } = useTranslation();
  // `displayName`/`userId` are expected to be strings, but user data can be
  // malformed upstream (missing profile fields) — coerce so a bad row can't
  // blank the whole page.
  const displayName = String(user?.displayName ?? userId);
  const userInitials = initials(displayName);
  return (
    <div
      title={user?.email ?? user?.loginName ?? userId}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "8px",
        padding: "6px 8px 6px 6px",
        background: "var(--bg-tertiary)",
        border: "1px solid var(--border-color)",
        borderRadius: "999px",
        maxWidth: "100%",
      }}
    >
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          width: "24px",
          height: "24px",
          borderRadius: "50%",
          background: "var(--accent-primary)",
          color: "var(--on-accent)",
          fontSize: "10px",
          fontWeight: 700,
          flexShrink: 0,
        }}
      >
        {userInitials}
      </span>
      <span
        style={{
          fontSize: "13px",
          fontWeight: 600,
          color: "var(--text-primary)",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          maxWidth: "160px",
        }}
      >
        {displayName}
      </span>
      <span
        style={{
          fontSize: "10px",
          fontWeight: 700,
          color: isCreator ? "var(--text-secondary)" : "var(--accent-primary)",
          background: isCreator
            ? "var(--bg-secondary)"
            : "hsla(250,84%,60%,.1)",
          border: isCreator
            ? "1px solid var(--border-color)"
            : "1px solid hsla(250,84%,60%,.2)",
          borderRadius: "999px",
          padding: "2px 8px",
          whiteSpace: "nowrap",
          flexShrink: 0,
        }}
      >
        {isCreator ? t("workflows.roleCreator") : t("workflows.roleAdmin")}
      </span>
      {canRemove && (
        <button
          type="button"
          disabled={savingAssign}
          onClick={onRemove}
          title={
            isCreator
              ? t("workflows.removeCreatorGlobalAdminOnly")
              : t("workflows.removeAdmin")
          }
          className="workflow-pill-remove-btn"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            width: "20px",
            height: "20px",
            borderRadius: "50%",
            border: "none",
            cursor: savingAssign ? "not-allowed" : "pointer",
            flexShrink: 0,
            opacity: savingAssign ? 0.5 : 1,
          }}
        >
          <svg
            width="11"
            height="11"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
          >
            <path d="M18 6L6 18M6 6l12 12" />
          </svg>
        </button>
      )}
    </div>
  );
}

export function WorkflowDetail(): React.ReactElement {
  const { t } = useTranslation();
  const { workflowSlug } = useParams<{ workflowSlug: string }>();
  const navigate = useNavigate();
  useEntityTypes();

  // Resolve slug → UUID once on mount. Uses the dedicated, ownership-unfiltered
  // /workflows/slugs endpoint — the main list is filtered to workflows the
  // caller admins, which would strand a since-removed admin on an infinite
  // spinner (id never resolves, so the detail fetch never runs).
  const [id, setId] = useState<string | null>(null);
  const [slugNotFound, setSlugNotFound] = useState(false);
  useEffect(() => {
    if (!workflowSlug) return;
    fetchWithAuth(`${API_URL}/workflows/slugs`)
      .then((res) => {
        const all =
          (res as { data?: Array<{ id: string; name: string }> }).data ?? [];
        const match = all.find((w) => toWorkflowSlug(w.name) === workflowSlug);
        if (match) setId(match.id);
        else setSlugNotFound(true);
      })
      .catch(() => setSlugNotFound(true));
  }, [workflowSlug]);

  const [data, setData] = useState<{ data: WorkflowFull } | undefined>(
    undefined,
  );
  const [isLoading, setIsLoading] = useState(true);

  // GET /workflows/:id is open to any tenant member (states/transitions
  // aren't sensitive, and ticket assignees need them to work with their
  // records) — this settings page enforces the real "workflow admin only"
  // gate itself, client-side, further down using workflow.createdBy/assignedTo.
  const refetch = useCallback(async (): Promise<void> => {
    if (!id) return;
    setIsLoading(true);
    try {
      const res = await fetchWithAuth(`${API_URL}/workflows/${id}`);
      setData(res as { data: WorkflowFull });
    } catch {
      setData(undefined);
    } finally {
      setIsLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void refetch();
  }, [refetch]);

  const [fields, setFields] = useState<EntityField[]>([]);
  const [fieldsLoading, setFieldsLoading] = useState(false);
  const [fieldModal, setFieldModal] = useState<FieldModalState>({
    showAdd: false,
    editing: null,
    form: EMPTY_FIELD,
    saving: false,
    error: null,
    deletingId: null,
  });
  const {
    showAdd: showAddField,
    editing: editingField,
    form: fieldForm,
    saving: savingField,
    error: fieldError,
    deletingId: deletingFieldId,
  } = fieldModal;

  function setShowAddField(showAdd: boolean): void {
    setFieldModal((prev) => ({
      ...prev,
      showAdd,
      error: showAdd ? null : prev.error,
      form: showAdd ? prev.form : EMPTY_FIELD,
    }));
  }
  function setEditingField(editing: EntityField | null): void {
    setFieldModal((prev) => ({
      ...prev,
      editing,
      error: null,
      form: editing
        ? {
            name: editing.name,
            label: editing.label,
            fieldType: editing.fieldType,
            isRequired: editing.isRequired,
            // The edit form leaves the options as they are.
            enumRows: [],
          }
        : EMPTY_FIELD,
    }));
  }
  function setFieldForm(
    update: AddFieldForm | ((prev: AddFieldForm) => AddFieldForm),
  ): void {
    setFieldModal((prev) => ({
      ...prev,
      form: typeof update === "function" ? update(prev.form) : update,
    }));
  }
  function setSavingField(saving: boolean): void {
    setFieldModal((prev) => ({ ...prev, saving }));
  }
  function setFieldError(error: string | null): void {
    setFieldModal((prev) => ({ ...prev, error }));
  }
  function setDeletingFieldId(deletingId: string | null): void {
    setFieldModal((prev) => ({ ...prev, deletingId }));
  }

  const [stateModal, setStateModal] = useState<StateModalState>({
    showAdd: false,
    editing: null,
    form: EMPTY_STATE,
    saving: false,
    error: null,
    deletingId: null,
  });
  const {
    showAdd: showAddState,
    editing: editingState,
    form: stateForm,
    saving: savingState,
    error: stateError,
    deletingId: deletingStateId,
  } = stateModal;

  function setShowAddState(showAdd: boolean): void {
    setStateModal((prev) => ({
      ...prev,
      showAdd,
      error: showAdd ? null : prev.error,
      form: showAdd ? prev.form : EMPTY_STATE,
    }));
  }
  function setEditingState(editing: WorkflowState | null): void {
    setStateModal((prev) => ({
      ...prev,
      editing,
      error: null,
      form: editing
        ? {
            name: editing.name,
            label: editing.label,
            color: editing.color ?? "",
            isTerminal: editing.isTerminal,
            slaHours: editing.slaHours ? String(editing.slaHours) : "",
            sortOrder: String(editing.sortOrder),
          }
        : EMPTY_STATE,
    }));
  }
  function setStateForm(
    update: AddStateForm | ((prev: AddStateForm) => AddStateForm),
  ): void {
    setStateModal((prev) => ({
      ...prev,
      form: typeof update === "function" ? update(prev.form) : update,
    }));
  }
  function setSavingState(saving: boolean): void {
    setStateModal((prev) => ({ ...prev, saving }));
  }
  function setStateError(error: string | null): void {
    setStateModal((prev) => ({ ...prev, error }));
  }
  function setDeletingStateId(deletingId: string | null): void {
    setStateModal((prev) => ({ ...prev, deletingId }));
  }

  const [transModal, setTransModal] = useState<TransitionModalState>({
    showAdd: false,
    editing: null,
    form: EMPTY_TRANSITION,
    saving: false,
    error: null,
    deletingId: null,
  });
  const {
    showAdd: showAddTransition,
    editing: editingTransition,
    form: transForm,
    saving: savingTrans,
    error: transError,
    deletingId: deletingTransId,
  } = transModal;

  function setShowAddTransition(showAdd: boolean): void {
    setTransModal((prev) => ({
      ...prev,
      showAdd,
      error: showAdd ? null : prev.error,
      form: showAdd ? prev.form : EMPTY_TRANSITION,
    }));
  }
  function setEditingTransition(editing: WorkflowTransition | null): void {
    setTransModal((prev) => ({
      ...prev,
      editing,
      error: null,
      form: editing
        ? {
            fromState: editing.fromState,
            toState: editing.toState,
            label: editing.label,
            allowedRoles: editing.allowedRoles,
            requiresComment: editing.requiresComment,
            servicePermitted: editing.servicePermitted ?? false,
            outcome: editing.outcome ?? "",
          }
        : EMPTY_TRANSITION,
    }));
  }
  function setTransForm(
    update:
      | AddTransitionForm
      | ((prev: AddTransitionForm) => AddTransitionForm),
  ): void {
    setTransModal((prev) => ({
      ...prev,
      form: typeof update === "function" ? update(prev.form) : update,
    }));
  }
  function setSavingTrans(saving: boolean): void {
    setTransModal((prev) => ({ ...prev, saving }));
  }
  function setTransError(error: string | null): void {
    setTransModal((prev) => ({ ...prev, error }));
  }
  function setDeletingTransId(deletingId: string | null): void {
    setTransModal((prev) => ({ ...prev, deletingId }));
  }

  const [deleteWorkflowModal, setDeleteWorkflowModal] =
    useState<DeleteWorkflowModalState>({
      show: false,
      deleting: false,
      error: null,
    });
  const {
    show: showDeleteWorkflow,
    deleting: deletingWorkflow,
    error: deleteWorkflowError,
  } = deleteWorkflowModal;

  function setShowDeleteWorkflow(show: boolean): void {
    setDeleteWorkflowModal((prev) => ({
      ...prev,
      show,
      error: show ? null : prev.error,
    }));
  }
  function setDeletingWorkflow(deleting: boolean): void {
    setDeleteWorkflowModal((prev) => ({ ...prev, deleting }));
  }
  function setDeleteWorkflowError(error: string | null): void {
    setDeleteWorkflowModal((prev) => ({ ...prev, error }));
  }

  const [activeTab, setActiveTab] = useState<
    "canvas" | "states" | "transitions" | "fields" | "settings"
  >("settings");
  const [togglingActive, setTogglingActive] = useState(false);
  const [canvasView, setCanvasView] = useState<"canvas" | "pipeline">("canvas");
  const [canvasDirty, setCanvasDirty] = useState(false);

  const blocker = useHistoryBlocker(canvasDirty);

  // Warn on browser refresh/tab-close when canvas has unsaved changes
  useEffect(() => {
    if (!canvasDirty) return;
    const handler = (e: BeforeUnloadEvent): void => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [canvasDirty]);

  const workflowName = (data?.data as { name?: string } | undefined)?.name;
  useEffect(() => {
    if (!workflowName) return;
    document.title = canvasDirty
      ? `● ${workflowName} — ${t("workflows.title")}`
      : `${workflowName} — ${t("workflows.title")}`;
    return () => {
      document.title = "OpenWind";
    };
  }, [canvasDirty, workflowName]);

  const [roleNotice, setRoleNotice] = useState<RoleNotice | null>(null);

  async function handleCanvasSave(draft: CanvasDraft): Promise<void> {
    if (!id) throw new Error(t("workflowDetail.workflowIdMissing"));
    const saved = await fetchWithAuth(`${API_URL}/workflows/${id}/canvas`, {
      method: "PUT",
      body: JSON.stringify(draft),
    });
    setRoleNotice(roleNoticeFromSave(saved));
    void refetch();
  }

  // Current user identity for access control
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [currentUserRoles, setCurrentUserRoles] = useState<string[]>([]);
  useEffect(() => {
    userManager
      .getUser()
      .then((u) => {
        if (!u) return;
        setCurrentUserId(u.profile.sub);
        setCurrentUserRoles(rolesFromProfile(u.profile));
      })
      .catch(() => {
        /* leave defaults */
      });
  }, []);

  // Child ticket settings
  const [maxChildDepth, setMaxChildDepth] = useState<string>("1");
  const [maxChildrenPerParent, setMaxChildrenPerParent] =
    useState<string>("10");
  const [savingChildSettings, setSavingChildSettings] = useState(false);

  useEffect(() => {
    if (data?.data) {
      const wf = data.data as WorkflowFull;
      setMaxChildDepth(String(wf.maxChildDepth ?? 1));
      setMaxChildrenPerParent(String(wf.maxChildrenPerParent ?? 10));
    }
  }, [data?.data]);

  async function handleSaveChildSettings(): Promise<void> {
    if (!id) return;
    setSavingChildSettings(true);
    setInlineError(null);
    try {
      await fetchWithAuth(`${API_URL}/workflows/${id}`, {
        method: "PATCH",
        body: JSON.stringify({
          maxChildDepth: maxChildDepth === "" ? null : Number(maxChildDepth),
          maxChildrenPerParent:
            maxChildrenPerParent === "" ? null : Number(maxChildrenPerParent),
        }),
      });
      void refetch();
    } catch (err) {
      // A number out of range is a validation failure: its message is generic, the reason is per field.
      const reasons = (
        (err as { fields?: { message: string }[] }).fields ?? []
      ).map((f) => f.message);
      setInlineError(
        reasons.join("; ") ||
          (err instanceof Error
            ? err.message
            : t("workflows.failedToSaveSetting")),
      );
    } finally {
      setSavingChildSettings(false);
    }
  }

  // ADR-012 Phase C, spec R5 — per-workflow toggle for whether an
  // API-submitted @mention of someone with workflow-but-not-ticket access
  // auto-grants read-only access (ON) or creates an access-request instead
  // (OFF, default). Saved independently of the sub-task settings above —
  // it's an access-control decision, not a nesting-limit one.
  const [allowAutoGrantOnMention, setAllowAutoGrantOnMention] = useState(false);
  const [savingMentionToggle, setSavingMentionToggle] = useState(false);

  useEffect(() => {
    if (data?.data) {
      const wf = data.data as WorkflowFull;
      setAllowAutoGrantOnMention(wf.allowAutoGrantOnMention);
    }
  }, [data?.data]);

  async function handleToggleAutoGrantOnMention(
    checked: boolean,
  ): Promise<void> {
    if (!id) return;
    setAllowAutoGrantOnMention(checked);
    setSavingMentionToggle(true);
    setInlineError(null);
    try {
      await fetchWithAuth(`${API_URL}/workflows/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ allowAutoGrantOnMention: checked }),
      });
      void refetch();
    } catch (err) {
      setAllowAutoGrantOnMention(!checked);
      setInlineError(
        err instanceof Error ? err.message : t("workflows.failedToSaveSetting"),
      );
    } finally {
      setSavingMentionToggle(false);
    }
  }

  // docs/specs/state-override.md D1 — per-workflow switch for the admin state override. Only a
  // tenant admin (a person, not a key) may change it; the API refuses anyone else.
  const [allowStateOverride, setAllowStateOverride] = useState(false);
  const [savingOverrideToggle, setSavingOverrideToggle] = useState(false);
  const [overrideToggleError, setOverrideToggleError] = useState<string | null>(
    null,
  );

  useEffect(() => {
    if (data?.data) {
      setAllowStateOverride(
        (data.data as WorkflowFull).allowStateOverride === true,
      );
    }
  }, [data?.data]);

  async function handleToggleStateOverride(checked: boolean): Promise<void> {
    if (!id) return;
    setAllowStateOverride(checked);
    setSavingOverrideToggle(true);
    setOverrideToggleError(null);
    try {
      await fetchWithAuth(`${API_URL}/workflows/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ allowStateOverride: checked }),
      });
      void refetch();
    } catch (err) {
      setAllowStateOverride(!checked);
      setOverrideToggleError(
        err instanceof Error ? err.message : t("workflows.failedToSaveSetting"),
      );
    } finally {
      setSavingOverrideToggle(false);
    }
  }

  // User assignment
  const [orgUsers, setOrgUsers] = useState<UserOption[]>([]);
  const [assignedTo, setAssignedTo] = useState<string[]>([]);
  const [savingAssign, setSavingAssign] = useState(false);

  // Available roles from Zitadel (for transition role picker)
  const [availableRoles, setAvailableRoles] = useState<string[]>([]);

  useEffect(() => {
    fetchWithAuth(`${API_URL}/roles`)
      .then((res) => {
        setAvailableRoles((res as { data?: string[] }).data ?? []);
      })
      .catch(() => {
        setAvailableRoles(["admin", "agent", "user"]);
      });
  }, []);

  useEffect(() => {
    fetchUsersShared()
      .then((usersList) => {
        setOrgUsers(usersList.map(toUserOption));
      })
      .catch(() => {
        /* users list unavailable — picker stays empty */
      });
  }, []);

  useEffect(() => {
    if (data?.data) {
      setAssignedTo((data.data as WorkflowFull).assignedTo ?? []);
    }
  }, [data?.data]);

  async function handleAssign(userIds: string[]): Promise<void> {
    if (!id) return;
    // The creator can never be removed from the list except by a global
    // admin — the MultiUserPicker lets any current chip be unchecked, so
    // re-insert the creator here rather than let a doomed 422 round-trip.
    const creatorId = workflow?.createdBy;
    const nextIds =
      !isAdmin && creatorId && !userIds.includes(creatorId)
        ? [...userIds, creatorId]
        : userIds;

    setSavingAssign(true);
    setInlineError(null);
    try {
      await fetchWithAuth(`${API_URL}/workflows/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ assignedTo: nextIds }),
      });
      setAssignedTo(nextIds);
      void refetch();
    } catch (err) {
      setInlineError(
        err instanceof Error ? err.message : t("workflows.failedToSaveSetting"),
      );
    } finally {
      setSavingAssign(false);
    }
  }

  async function handleToggleActive(): Promise<void> {
    if (!id || !workflow) return;
    setTogglingActive(true);
    setInlineError(null);
    try {
      await fetchWithAuth(`${API_URL}/workflows/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ isActive: !workflow.isActive }),
      });
      void refetch();
    } catch (err) {
      setInlineError(
        err instanceof Error ? err.message : t("workflows.failedToSaveSetting"),
      );
    } finally {
      setTogglingActive(false);
    }
  }

  const [confirmDelete, setConfirmDelete] = useState<{
    message: string;
    onConfirm: () => void;
  } | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const fieldSensors = useSensors(useSensor(PointerSensor));

  const [settingInitialStateId, setSettingInitialStateId] = useState<
    string | null
  >(null);

  async function handleSetInitialState(state: WorkflowState): Promise<void> {
    if (!id) return;
    setSettingInitialStateId(state.id);
    try {
      await fetchWithAuth(`${API_URL}/workflows/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ initialState: state.name }),
      });
      void refetch();
    } catch (err) {
      setInlineError(
        err instanceof Error
          ? err.message
          : t("workflows.failedToSetStartingStep"),
      );
    } finally {
      setSettingInitialStateId(null);
    }
  }

  const fetchFields = useCallback((entityTypeId: string): void => {
    setFieldsLoading(true);
    fetchWithAuth(`${API_URL}/entity-types/${entityTypeId}/fields`)
      .then((res) => {
        setFields((res as { data?: EntityField[] }).data ?? []);
      })
      .catch(() => setFields([]))
      .finally(() => setFieldsLoading(false));
  }, []);

  const entityTypeId = data?.data.entityTypeId;
  useEffect(() => {
    if (entityTypeId) fetchFields(entityTypeId);
  }, [entityTypeId, fetchFields]);

  async function handleAddField(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!workflow?.entityTypeId) return;
    setSavingField(true);
    setFieldError(null);
    try {
      await fetchWithAuth(
        `${API_URL}/entity-types/${workflow.entityTypeId}/fields`,
        {
          method: "POST",
          body: JSON.stringify({
            name: fieldForm.name.trim(),
            label: fieldForm.label.trim(),
            fieldType: fieldForm.fieldType,
            isRequired: fieldForm.isRequired,
            ...(fieldForm.fieldType === "enum" && {
              config: { options: enumOptions(fieldForm.enumRows) },
            }),
          }),
        },
      );
      setShowAddField(false);
      setFieldForm(EMPTY_FIELD);
      fetchFields(workflow.entityTypeId);
    } catch (err) {
      setFieldError(
        err instanceof Error ? err.message : t("workflows.failedToAddDetail"),
      );
    } finally {
      setSavingField(false);
    }
  }

  async function handleFieldDragEnd(event: DragEndEvent): Promise<void> {
    const { active, over } = event;
    if (!over || active.id === over.id || !workflow?.entityTypeId) return;

    // System fields stay pinned and are never sent (see reorderFields).
    const reordered = reorderFields(fields, String(active.id), String(over.id));
    if (!reordered) return;

    const snapshot = fields;
    const oldOrderMap = new Map(fields.map((f) => [f.id, f.sortOrder]));
    setFields(reordered);
    try {
      await Promise.all(
        reordered
          .filter((f) => f.sortOrder !== (oldOrderMap.get(f.id) ?? -1))
          .map((f) =>
            fetchWithAuth(
              `${API_URL}/entity-types/${workflow.entityTypeId}/fields/${f.id}`,
              {
                method: "PATCH",
                body: JSON.stringify({ sortOrder: f.sortOrder }),
              },
            ),
          ),
      );
    } catch (err) {
      setFields(snapshot);
      setInlineError(
        err instanceof Error
          ? err.message
          : t("workflows.failedToReorderDetail"),
      );
    }
  }

  async function handleDeleteField(fieldId: string): Promise<void> {
    if (!workflow?.entityTypeId) return;
    setDeletingFieldId(fieldId);
    try {
      await fetchWithAuth(
        `${API_URL}/entity-types/${workflow.entityTypeId}/fields/${fieldId}`,
        { method: "DELETE" },
      );
      fetchFields(workflow.entityTypeId);
    } catch (err) {
      setInlineError(
        err instanceof Error
          ? err.message
          : t("workflows.failedToDeleteDetail"),
      );
    } finally {
      setDeletingFieldId(null);
    }
  }

  async function handleEditField(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!workflow?.entityTypeId || !editingField) return;
    setSavingField(true);
    setFieldError(null);
    try {
      await fetchWithAuth(
        `${API_URL}/entity-types/${workflow.entityTypeId}/fields/${editingField.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            label: fieldForm.label.trim(),
            isRequired: fieldForm.isRequired,
          }),
        },
      );
      setEditingField(null);
      setFieldForm(EMPTY_FIELD);
      fetchFields(workflow.entityTypeId);
    } catch (err) {
      setFieldError(
        err instanceof Error ? err.message : t("workflows.failedToEditDetail"),
      );
    } finally {
      setSavingField(false);
    }
  }

  async function handleAddState(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!id) return;
    setSavingState(true);
    setStateError(null);
    try {
      await fetchWithAuth(`${API_URL}/workflows/${id}/states`, {
        method: "POST",
        body: JSON.stringify({
          name: stateForm.name.trim(),
          label: stateForm.label.trim(),
          color: stateForm.color || undefined,
          isTerminal: stateForm.isTerminal,
          slaHours: stateForm.slaHours ? parseInt(stateForm.slaHours) : null,
          sortOrder: parseInt(stateForm.sortOrder) || 0,
        }),
      });
      setShowAddState(false);
      setStateForm(EMPTY_STATE);
      void refetch();
    } catch (err) {
      setStateError(
        err instanceof Error ? err.message : t("workflows.failedToAddStep"),
      );
    } finally {
      setSavingState(false);
    }
  }

  async function handleDeleteState(stateId: string): Promise<void> {
    if (!id) return;
    setDeletingStateId(stateId);
    try {
      await fetchWithAuth(`${API_URL}/workflows/${id}/states/${stateId}`, {
        method: "DELETE",
      });
      void refetch();
    } catch (err) {
      setInlineError(
        err instanceof Error ? err.message : t("workflows.failedToDeleteStep"),
      );
    } finally {
      setDeletingStateId(null);
    }
  }

  async function handleEditState(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!id || !editingState) return;
    setSavingState(true);
    setStateError(null);
    try {
      await fetchWithAuth(
        `${API_URL}/workflows/${id}/states/${editingState.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            name: stateForm.name.trim(),
            label: stateForm.label.trim(),
            color: stateForm.color || undefined,
            isTerminal: stateForm.isTerminal,
            slaHours: stateForm.slaHours ? parseInt(stateForm.slaHours) : null,
            sortOrder: parseInt(stateForm.sortOrder) || 0,
          }),
        },
      );
      setEditingState(null);
      setStateForm(EMPTY_STATE);
      void refetch();
    } catch (err) {
      setStateError(
        err instanceof Error ? err.message : t("workflows.failedToEditStep"),
      );
    } finally {
      setSavingState(false);
    }
  }

  async function handleAddTransition(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!id) return;
    setSavingTrans(true);
    setTransError(null);
    try {
      await fetchWithAuth(`${API_URL}/workflows/${id}/transitions`, {
        method: "POST",
        body: JSON.stringify({
          fromState: transForm.fromState.trim(),
          toState: transForm.toState.trim(),
          label: transForm.label.trim() || undefined,
          allowedRoles:
            transForm.allowedRoles.length > 0
              ? transForm.allowedRoles
              : undefined,
          requiresComment: transForm.requiresComment,
          outcome: transForm.outcome || null,
          // A switch disabled for a final step or deciding outcome shows off; send what it shows.
          servicePermitted:
            transForm.servicePermitted &&
            transForm.outcome !== "approved" &&
            transForm.outcome !== "rejected" &&
            workflow?.states.find((st) => st.name === transForm.toState)
              ?.isTerminal !== true,
        }),
      });
      setShowAddTransition(false);
      setTransForm(EMPTY_TRANSITION);
      void refetch();
    } catch (err) {
      setTransError(
        err instanceof Error ? err.message : t("workflows.failedToAddAction"),
      );
    } finally {
      setSavingTrans(false);
    }
  }

  async function handleDeleteTransition(transId: string): Promise<void> {
    if (!id) return;
    setDeletingTransId(transId);
    try {
      await fetchWithAuth(`${API_URL}/workflows/${id}/transitions/${transId}`, {
        method: "DELETE",
      });
      void refetch();
    } catch (err) {
      setInlineError(
        err instanceof Error
          ? err.message
          : t("workflows.failedToDeleteAction"),
      );
    } finally {
      setDeletingTransId(null);
    }
  }

  async function handleEditTransition(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!id || !editingTransition) return;
    setSavingTrans(true);
    setTransError(null);
    try {
      const priorServicePermitted = editingTransition.servicePermitted ?? false;
      const effectiveServicePermitted =
        transForm.servicePermitted &&
        transForm.outcome !== "approved" &&
        transForm.outcome !== "rejected" &&
        workflow?.states.find((st) => st.name === transForm.toState)
          ?.isTerminal !== true;
      const servicePermittedChanged =
        transForm.servicePermitted !== priorServicePermitted;
      await fetchWithAuth(
        `${API_URL}/workflows/${id}/transitions/${editingTransition.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            label: transForm.label.trim() || null,
            allowedRoles: transForm.allowedRoles,
            requiresComment: transForm.requiresComment,
            outcome: transForm.outcome || null,
            // Omit servicePermitted unless the admin changed the checkbox, so setting a deciding
            // outcome on an already-flagged transition triggers R6 auto-clear and notice.
            ...(servicePermittedChanged
              ? { servicePermitted: effectiveServicePermitted }
              : {}),
          }),
        },
      );
      setEditingTransition(null);
      setTransForm(EMPTY_TRANSITION);
      void refetch();
    } catch (err) {
      setTransError(
        err instanceof Error ? err.message : t("workflows.failedToEditAction"),
      );
    } finally {
      setSavingTrans(false);
    }
  }

  async function handleDeleteWorkflow(): Promise<void> {
    if (!id) return;
    setDeletingWorkflow(true);
    setDeleteWorkflowError(null);
    try {
      await fetchWithAuth(`${API_URL}/workflows/${id}`, { method: "DELETE" });
      void navigate("/workflows");
    } catch (err) {
      setDeleteWorkflowError(
        err instanceof Error
          ? err.message
          : t("workflows.failedToDeleteWorkflow"),
      );
      setDeletingWorkflow(false);
    }
  }

  const workflow = data?.data;

  if (slugNotFound || (!isLoading && !workflow)) {
    return (
      <div className="empty-state">
        <h4>{t("workflows.notFound")}</h4>
        <Link
          to="/workflows"
          className="back-link"
          style={{ marginTop: "12px", display: "inline-block" }}
        >
          {t("workflows.backToWorkflows")}
        </Link>
      </div>
    );
  }

  if (isLoading || !workflow) {
    return (
      <div className="loading-center">
        <div className="spinner" />
        <span className="loader-text">{t("workflows.loadingWorkflow")}</span>
      </div>
    );
  }

  const isAdmin = currentUserRoles.includes("admin");

  // GET /workflows/:id is open to any tenant member (ticket assignees need
  // states/transitions to work with their records), so this admin-only
  // settings page enforces its own gate here, client-side, using the
  // createdBy/assignedTo the fetch already returned.
  const canManageWorkflow =
    isAdmin ||
    (currentUserId !== null &&
      (currentUserId === workflow.createdBy ||
        (workflow.assignedTo?.includes(currentUserId) ?? false)));

  if (!canManageWorkflow) {
    const creator = workflow.createdBy
      ? orgUsers.find((u) => u.userId === workflow.createdBy)
      : undefined;
    const creatorName = creator?.displayName ?? workflow.createdBy;

    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          minHeight: "60vh",
        }}
      >
        <div
          className="data-panel"
          style={{
            maxWidth: "440px",
            width: "100%",
            padding: "32px",
            textAlign: "center",
          }}
        >
          <div
            style={{
              width: "48px",
              height: "48px",
              borderRadius: "50%",
              background: "hsla(0,84%,60%,.1)",
              color: "var(--danger)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              margin: "0 auto 16px",
            }}
          >
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"
              />
            </svg>
          </div>
          <h3 style={{ marginBottom: "8px" }}>{t("workflows.noAccess")}</h3>
          <p
            style={{
              fontSize: "13px",
              color: "var(--text-secondary)",
              lineHeight: 1.6,
              marginBottom: "20px",
            }}
          >
            {creatorName
              ? t("workflows.noAccessContactCreator", { name: creatorName })
              : t("workflows.noAccessContactAdmin")}
          </p>
          <Button asChild variant="secondary">
            <Link to="/workflows">{t("workflows.backToWorkflows")}</Link>
          </Button>
        </div>
      </div>
    );
  }

  // Only the creator or a global admin can edit the admin list itself
  // (add/remove entries); other admins can manage the workflow but not this
  // list. The creator can never remove themselves — only a global admin can.
  const isAdminListEditor =
    isAdmin || (currentUserId !== null && currentUserId === workflow.createdBy);

  const sortedStates = [...workflow.states].sort(
    (a, b) => a.sortOrder - b.sortOrder,
  );
  const stateNames = sortedStates.map((s) => s.name);
  const slaStates = workflow.states.filter((s) => s.slaHours !== null).length;

  const TABS = [
    { id: "settings" as const, label: t("workflows.settings") },
    { id: "canvas" as const, label: t("workflows.canvas") },
    {
      id: "states" as const,
      label: t("workflows.steps"),
      count: workflow.states.length,
    },
    {
      id: "transitions" as const,
      label: t("workflows.actions"),
      count: workflow.transitions.length,
    },
    {
      id: "fields" as const,
      label: t("workflows.detailsToCollect"),
      count: fieldsLoading ? undefined : fields.length,
    },
  ] as const;

  return (
    <div>
      {/* ── Breadcrumb ─────────────────────────────────────── */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "6px",
          marginBottom: "20px",
          fontSize: "12px",
          color: "var(--text-muted)",
        }}
      >
        <Link
          to="/workflows"
          style={{
            color: "var(--accent-primary)",
            textDecoration: "none",
            fontWeight: 600,
          }}
        >
          {t("workflows.title")}
        </Link>
        <span>/</span>
        <span style={{ color: "var(--text-secondary)", fontWeight: 500 }}>
          {workflow.name}
        </span>
      </div>

      {/* ── Top info card ──────────────────────────────────── */}
      <div
        style={{
          background: "var(--bg-secondary)",
          border: "1px solid var(--border-color)",
          borderRadius: "8px",
          padding: "24px 28px",
          marginBottom: "20px",
          borderLeft: "4px solid var(--accent-primary)",
        }}
      >
        <div
          className="wfd-page-inner"
          style={{
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: "20px",
            flexWrap: "wrap",
          }}
        >
          {/* Left: title block */}
          <div
            style={{ display: "flex", alignItems: "flex-start", gap: "16px" }}
          >
            <div
              style={{
                width: "48px",
                height: "48px",
                borderRadius: "12px",
                background: "hsla(250,84%,60%,.12)",
                border: "1px solid hsla(250,84%,60%,.25)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                fill="none"
                viewBox="0 0 24 24"
                strokeWidth="2"
                stroke="var(--accent-primary)"
                style={{ width: "22px", height: "22px" }}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M3 8.689c0-.864.933-1.406 1.683-.977l7.108 4.061a1.125 1.125 0 010 1.954l-7.108 4.061A1.125 1.125 0 013 16.811V8.69zM12.75 8.689c0-.864.933-1.406 1.683-.977l7.108 4.061a1.125 1.125 0 010 1.954l-7.108 4.061a1.125 1.125 0 01-1.683-.977V8.69z"
                />
              </svg>
            </div>
            <div>
              <h2
                className="wfd-page-title"
                style={{
                  margin: "0 0 8px",
                  fontSize: "22px",
                  fontWeight: 700,
                  color: "var(--text-primary)",
                  fontFamily: "var(--font-heading)",
                }}
              >
                {workflow.name}
              </h2>
              <div
                style={{
                  display: "flex",
                  gap: "8px",
                  alignItems: "center",
                  flexWrap: "wrap",
                }}
              >
                <span
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "5px",
                    fontSize: "12px",
                    fontWeight: 600,
                  }}
                >
                  <span
                    style={{
                      width: "7px",
                      height: "7px",
                      borderRadius: "50%",
                      background: workflow.isActive
                        ? "var(--success)"
                        : "var(--text-muted)",
                      display: "inline-block",
                    }}
                  />
                  <span
                    style={{
                      color: workflow.isActive
                        ? "var(--success)"
                        : "var(--text-muted)",
                    }}
                  >
                    {workflow.isActive
                      ? t("workflows.active")
                      : t("workflows.inactive")}
                  </span>
                </span>
                <span
                  style={{
                    width: "1px",
                    height: "12px",
                    background: "var(--border-color)",
                    display: "inline-block",
                  }}
                />
                <span
                  style={{ fontSize: "12px", color: "var(--text-secondary)" }}
                >
                  {t("workflows.created")}{" "}
                  {new Date(workflow.createdAt).toLocaleDateString()}
                </span>
                <span
                  style={{
                    width: "1px",
                    height: "12px",
                    background: "var(--border-color)",
                    display: "inline-block",
                  }}
                />
                <span
                  style={{ fontSize: "12px", color: "var(--text-secondary)" }}
                >
                  {t("workflows.startingStepLabel")}:{" "}
                  <strong style={{ color: "var(--text-primary)" }}>
                    {workflow.initialState}
                  </strong>
                </span>
              </div>
            </div>
          </div>

          {/* Right: action buttons */}
          <div
            className="wfd-header-actions"
            style={{
              display: "flex",
              gap: "10px",
              alignItems: "center",
              flexShrink: 0,
              flexWrap: "wrap",
            }}
          >
            <Button
              variant="primary"
              onClick={() =>
                void navigate(
                  `/workflows/${toWorkflowSlug(workflow.name)}/records`,
                )
              }
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6" />
                <polyline points="15 3 21 3 21 9" />
                <line x1="10" y1="14" x2="21" y2="3" />
              </svg>
              {t("workflows.viewRecords")}
            </Button>
          </div>
        </div>

        {/* KPI strip */}
        <div
          className="wfd-kpi-strip"
          style={{
            display: "flex",
            gap: "12px",
            marginTop: "20px",
            flexWrap: "wrap",
          }}
        >
          <KpiChip
            label={t("workflows.steps")}
            value={workflow.states.length}
            accent="var(--accent-primary)"
          />
          <KpiChip
            label={t("workflows.actions")}
            value={workflow.transitions.length}
            accent="hsl(185,80%,40%)"
          />
          <KpiChip
            label={t("workflows.detailsToCollect")}
            value={fieldsLoading ? "…" : fields.length}
            accent="hsl(265,84%,60%)"
          />
          <KpiChip
            label={t("workflows.stepsWithDeadlines")}
            value={slaStates}
            accent="hsl(35,90%,50%)"
          />
        </div>
      </div>

      {/* ── Horizontal Tab Bar ─────────────────────────────── */}
      <div
        style={{
          background: "var(--bg-secondary)",
          border: "1px solid var(--border-color)",
          borderBottom: "none",
          borderTopLeftRadius: "8px",
          borderTopRightRadius: "8px",
          borderBottomLeftRadius: 0,
          borderBottomRightRadius: 0,
          display: "flex",
          gap: "0",
          marginBottom: "0",
          overflowX: "auto",
        }}
      >
        {TABS.map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            style={{
              appearance: "none",
              WebkitAppearance: "none",
              padding: "12px 20px",
              fontSize: "13px",
              fontWeight: activeTab === tab.id ? 700 : 500,
              color:
                activeTab === tab.id
                  ? "var(--accent-primary)"
                  : "var(--text-secondary)",
              background: "none",
              border: "none",
              borderBottom:
                activeTab === tab.id
                  ? "2px solid var(--accent-primary)"
                  : "2px solid transparent",
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              gap: "6px",
              whiteSpace: "nowrap",
              transition: "color 0.15s, border-color 0.15s",
            }}
          >
            {tab.label}
            {"count" in tab && tab.count !== undefined && (
              <span
                style={{
                  fontSize: "11px",
                  fontWeight: 700,
                  background:
                    activeTab === tab.id
                      ? "hsla(250,84%,60%,.15)"
                      : "var(--bg-tertiary)",
                  color:
                    activeTab === tab.id
                      ? "var(--accent-primary)"
                      : "var(--text-muted)",
                  borderRadius: "20px",
                  padding: "1px 7px",
                  minWidth: "20px",
                  textAlign: "center",
                }}
              >
                {tab.count}
              </span>
            )}
          </button>
        ))}
      </div>

      {inlineError && (
        <div
          className="alert alert-error"
          style={{
            marginBottom: "20px",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <span>⚠ {inlineError}</span>
          <button
            onClick={() => setInlineError(null)}
            aria-label={t("workflows.close")}
            style={{
              background: "none",
              border: "none",
              cursor: "pointer",
              fontSize: "16px",
              color: "inherit",
              padding: "0 4px",
            }}
          >
            ×
          </button>
        </div>
      )}

      {/* ── Canvas Tab ─────────────────────────────────────── */}
      {activeTab === "canvas" && (
        <div
          className="data-panel"
          style={{
            borderTop: "none",
            borderTopLeftRadius: 0,
            borderTopRightRadius: 0,
            marginBottom: "20px",
          }}
        >
          {workflow.states.length > 20 || workflow.transitions.length > 40 ? (
            <>
              <div
                className="alert"
                style={{
                  marginBottom: "14px",
                  fontSize: "12px",
                  background: "hsla(38,92%,50%,.08)",
                  border: "1px solid hsla(38,92%,50%,.25)",
                  borderRadius: "8px",
                  padding: "10px 14px",
                  color: "var(--warning)",
                  fontWeight: 500,
                }}
              >
                {t("workflows.canvasDisabledWarning")}
              </div>
              <SectionHeader label={t("workflows.stepPipeline")} />
              <StateFlowDiagram
                states={workflow.states}
                transitions={workflow.transitions}
                initialState={workflow.initialState}
                workflowId={id}
                onStateUpdated={() => void refetch()}
              />
            </>
          ) : (
            <>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  marginBottom: "14px",
                }}
              >
                <span
                  style={{
                    fontSize: "11px",
                    fontWeight: 700,
                    color: "var(--text-muted)",
                    textTransform: "uppercase",
                    letterSpacing: "0.8px",
                  }}
                >
                  {canvasView === "canvas"
                    ? t("workflows.workflowCanvas")
                    : t("workflows.stepPipeline")}
                </span>
                <div
                  style={{
                    display: "flex",
                    gap: "2px",
                    background: "var(--bg-tertiary)",
                    borderRadius: "8px",
                    padding: "3px",
                    border: "1px solid var(--border-color)",
                  }}
                >
                  {(["canvas", "pipeline"] as const).map((v) => (
                    <button
                      key={v}
                      onClick={() => setCanvasView(v)}
                      style={{
                        padding: "3px 12px",
                        fontSize: "11px",
                        fontWeight: 600,
                        borderRadius: "6px",
                        border: "none",
                        cursor: "pointer",
                        background:
                          canvasView === v
                            ? "var(--accent-primary)"
                            : "transparent",
                        color:
                          canvasView === v
                            ? "var(--on-accent)"
                            : "var(--text-secondary)",
                        transition: "background 0.15s",
                      }}
                    >
                      {v === "canvas"
                        ? t("workflows.canvas")
                        : t("workflows.pipeline")}
                    </button>
                  ))}
                </div>
              </div>
              {roleNotice && (
                <div
                  className="alert alert-warning"
                  role="status"
                  style={{ marginBottom: "12px" }}
                >
                  {roleNotice.verified
                    ? t("workflowRoles.saveHeldByNobody", {
                        roles: roleNotice.heldByNobody.join(", "),
                      })
                    : t("workflowRoles.saveUnverified")}
                </div>
              )}
              {canvasView === "canvas" ? (
                <WorkflowCanvas
                  states={workflow.states}
                  transitions={workflow.transitions}
                  initialState={workflow.initialState}
                  workflowId={id ?? ""}
                  isAdmin={canManageWorkflow}
                  onSave={handleCanvasSave}
                  onDirtyChange={setCanvasDirty}
                />
              ) : (
                <StateFlowDiagram
                  states={workflow.states}
                  transitions={workflow.transitions}
                  initialState={workflow.initialState}
                  workflowId={id}
                  onStateUpdated={() => void refetch()}
                />
              )}
            </>
          )}
        </div>
      )}

      {/* ── States Tab ─────────────────────────────────────── */}
      {activeTab === "states" && (
        <div
          className="data-panel"
          style={{
            borderTop: "none",
            borderTopLeftRadius: 0,
            borderTopRightRadius: 0,
            marginBottom: "20px",
          }}
        >
          <SectionHeader
            label={t("workflows.steps")}
            count={workflow.states.length}
            action={
              <Button
                variant="primary"
                size="sm"
                onClick={() => setShowAddState(true)}
              >
                + {t("workflows.addStep")}
              </Button>
            }
          />
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("workflows.step")}</TableHead>
                <TableHead>{t("workflows.type")}</TableHead>
                <TableHead className="wfd-table-hide-xs">
                  {t("workflows.deadline")}
                </TableHead>
                <TableHead className="wfd-table-hide-xs">
                  {t("workflows.order")}
                </TableHead>
                <TableHead style={{ width: "80px" }}></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sortedStates.map((state) => (
                <TableRow key={state.id}>
                  <TableCell>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "8px",
                      }}
                    >
                      <StateDot color={state.color} />
                      <div>
                        <div style={{ fontWeight: 600, fontSize: "13px" }}>
                          {state.label}
                        </div>
                        <code
                          className="code-inline"
                          style={{ fontSize: "11px" }}
                        >
                          {state.name}
                        </code>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    {state.isTerminal ? (
                      <span className="badge badge-muted">
                        {t("workflows.final")}
                      </span>
                    ) : state.name === workflow.initialState ? (
                      <span className="badge badge-primary">
                        {t("workflows.startingStep")}
                      </span>
                    ) : (
                      <span className="badge badge-success">
                        {t("workflows.active")}
                      </span>
                    )}
                  </TableCell>
                  <TableCell
                    className="wfd-table-hide-xs"
                    style={{ fontSize: "13px" }}
                  >
                    {state.slaHours !== null ? (
                      <span
                        style={{ color: "var(--warning)", fontWeight: 600 }}
                      >
                        {state.slaHours}h
                      </span>
                    ) : (
                      <span className="text-muted-sm">—</span>
                    )}
                  </TableCell>
                  <TableCell
                    className="wfd-table-hide-xs"
                    style={{ fontSize: "13px", color: "var(--text-muted)" }}
                  >
                    {state.sortOrder}
                  </TableCell>
                  <TableCell
                    style={{ textAlign: "right", whiteSpace: "nowrap" }}
                  >
                    <div
                      style={{
                        display: "flex",
                        gap: "6px",
                        justifyContent: "flex-end",
                      }}
                    >
                      <IconButton
                        variant="edit"
                        onClick={() => {
                          setEditingState(state);
                          setStateForm({
                            name: state.name,
                            label: state.label,
                            color: state.color ?? "#6366f1",
                            isTerminal: state.isTerminal,
                            slaHours:
                              state.slaHours !== null
                                ? String(state.slaHours)
                                : "",
                            sortOrder: String(state.sortOrder),
                          });
                          setStateError(null);
                        }}
                        title={t("workflows.editStep")}
                      >
                        <svg
                          width="13"
                          height="13"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7" />
                          <path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z" />
                        </svg>
                      </IconButton>
                      {state.name !== workflow.initialState &&
                        !state.isTerminal && (
                          <IconButton
                            disabled={settingInitialStateId === state.id}
                            onClick={() => void handleSetInitialState(state)}
                            title={t("workflows.setAsStartingStep")}
                          >
                            {settingInitialStateId === state.id ? (
                              <span style={{ fontSize: "11px" }}>…</span>
                            ) : (
                              <svg
                                width="13"
                                height="13"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              >
                                <polygon points="5 3 19 12 5 21 5 3" />
                              </svg>
                            )}
                          </IconButton>
                        )}
                      {state.name !== workflow.initialState ? (
                        <IconButton
                          variant="delete"
                          disabled={deletingStateId === state.id}
                          onClick={() =>
                            setConfirmDelete({
                              message: t("workflows.confirmDeleteStep", {
                                name: state.label,
                              }),
                              onConfirm: () => {
                                setConfirmDelete(null);
                                void handleDeleteState(state.id);
                              },
                            })
                          }
                          title={t("workflows.deleteStep")}
                        >
                          {deletingStateId === state.id ? (
                            <span style={{ fontSize: "11px" }}>…</span>
                          ) : (
                            <svg
                              width="13"
                              height="13"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            >
                              <polyline points="3 6 5 6 21 6" />
                              <path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6" />
                              <path d="M10 11v6M14 11v6" />
                            </svg>
                          )}
                        </IconButton>
                      ) : (
                        <span
                          style={{ display: "inline-block", width: "30px" }}
                        />
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {/* ── Transitions Tab ────────────────────────────────── */}
      {activeTab === "transitions" && (
        <div
          className="data-panel"
          style={{
            borderTop: "none",
            borderTopLeftRadius: 0,
            borderTopRightRadius: 0,
            marginBottom: "20px",
          }}
        >
          <SectionHeader
            label={t("workflows.actions")}
            count={workflow.transitions.length}
            action={
              <Button
                variant="primary"
                size="sm"
                onClick={() => setShowAddTransition(true)}
              >
                + {t("workflows.addAction")}
              </Button>
            }
          />
          {workflow.transitions.length === 0 ? (
            <div
              className="empty-state-inline"
              style={{ padding: "28px", fontSize: "13px" }}
            >
              {t("workflows.noActionsDesc")}
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead style={{ width: "40px" }}>#</TableHead>
                  <TableHead>{t("workflows.route")}</TableHead>
                  <TableHead className="wfd-table-hide-xs">
                    {t("workflows.label")}
                  </TableHead>
                  <TableHead className="wfd-table-hide-xs">
                    {t("workflows.whoCanDoThis")}
                  </TableHead>
                  <TableHead className="wfd-table-hide-xs">
                    {t("workflows.requirements")}
                  </TableHead>
                  <TableHead style={{ width: "80px" }}></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {/* Already ORDER BY sort_order server-side (workflow-crud.ts) — no
                    need to re-sort on every render. */}
                {workflow.transitions.map((trans, i) => (
                  <TableRow key={trans.id}>
                    <TableCell
                      className="text-muted-sm"
                      style={{ fontWeight: 600 }}
                    >
                      {i + 1}
                    </TableCell>
                    <TableCell>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "6px",
                          flexWrap: "wrap",
                        }}
                      >
                        <code
                          className="code-inline"
                          style={{ fontSize: "11px" }}
                        >
                          {trans.fromState}
                        </code>
                        <span
                          style={{
                            color: "var(--accent-primary)",
                            fontWeight: 700,
                            fontSize: "14px",
                          }}
                        >
                          →
                        </span>
                        <code
                          className="code-inline"
                          style={{ fontSize: "11px" }}
                        >
                          {trans.toState}
                        </code>
                      </div>
                    </TableCell>
                    <TableCell
                      className="wfd-table-hide-xs"
                      style={{ fontWeight: 500, fontSize: "13px" }}
                    >
                      {trans.label || <span className="text-muted-sm">—</span>}
                    </TableCell>
                    <TableCell className="wfd-table-hide-xs">
                      {trans.allowedRoles.length === 0 ? (
                        <span className="text-muted-sm">
                          {t("workflows.anyRole")}
                        </span>
                      ) : (
                        <div
                          style={{
                            display: "flex",
                            gap: "4px",
                            flexWrap: "wrap",
                          }}
                        >
                          {trans.allowedRoles.map((r) => (
                            <span key={r} className="badge badge-primary">
                              {r}
                            </span>
                          ))}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="wfd-table-hide-xs">
                      {!trans.requiresComment &&
                      trans.requiresFields.length === 0 &&
                      !trans.outcome ? (
                        <span className="text-muted-sm">—</span>
                      ) : (
                        <div
                          style={{
                            display: "flex",
                            gap: "4px",
                            flexWrap: "wrap",
                          }}
                        >
                          {trans.outcome && (
                            <span className="badge badge-neutral">
                              {t(`workflows.outcome_${trans.outcome}`)}
                            </span>
                          )}
                          {trans.requiresComment && (
                            <span className="badge badge-warning">
                              {t("workflows.comment")}
                            </span>
                          )}
                          {trans.requiresFields.length > 0 && (
                            <span className="badge badge-warning">
                              {trans.requiresFields.length > 1
                                ? t("workflows.detailsCount", {
                                    count: trans.requiresFields.length,
                                  })
                                : t("workflows.detailCount", {
                                    count: trans.requiresFields.length,
                                  })}
                            </span>
                          )}
                        </div>
                      )}
                    </TableCell>
                    <TableCell
                      style={{ textAlign: "right", whiteSpace: "nowrap" }}
                    >
                      <div
                        style={{
                          display: "flex",
                          gap: "6px",
                          justifyContent: "flex-end",
                        }}
                      >
                        <IconButton
                          variant="edit"
                          onClick={() => {
                            setEditingTransition(trans);
                            setTransForm({
                              fromState: trans.fromState,
                              toState: trans.toState,
                              label: trans.label,
                              allowedRoles: [...trans.allowedRoles],
                              requiresComment: trans.requiresComment,
                              servicePermitted: trans.servicePermitted ?? false,
                              outcome: trans.outcome ?? "",
                            });
                            setTransError(null);
                          }}
                          title={t("workflows.editAction")}
                        >
                          <svg
                            width="13"
                            height="13"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          >
                            <path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7" />
                            <path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z" />
                          </svg>
                        </IconButton>
                        <IconButton
                          variant="delete"
                          disabled={deletingTransId === trans.id}
                          onClick={() =>
                            setConfirmDelete({
                              message: t("workflows.confirmDeleteAction", {
                                name:
                                  trans.label ||
                                  `${trans.fromState} → ${trans.toState}`,
                              }),
                              onConfirm: () => {
                                setConfirmDelete(null);
                                void handleDeleteTransition(trans.id);
                              },
                            })
                          }
                          title={t("workflows.deleteAction")}
                        >
                          {deletingTransId === trans.id ? (
                            <span style={{ fontSize: "11px" }}>…</span>
                          ) : (
                            <svg
                              width="13"
                              height="13"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            >
                              <polyline points="3 6 5 6 21 6" />
                              <path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6" />
                              <path d="M10 11v6M14 11v6" />
                            </svg>
                          )}
                        </IconButton>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
      )}

      {/* ── Fields Tab ─────────────────────────────────────── */}
      {activeTab === "fields" && (
        <div
          className="data-panel"
          style={{
            borderTop: "none",
            borderTopLeftRadius: 0,
            borderTopRightRadius: 0,
            marginBottom: "20px",
          }}
        >
          <SectionHeader
            label={t("workflows.detailsToCollect")}
            count={fields.length}
            action={
              <Button
                variant="primary"
                size="sm"
                onClick={() => setShowAddField(true)}
              >
                + {t("workflows.addDetail")}
              </Button>
            }
          />
          {fieldsLoading ? (
            <div style={{ padding: "20px", textAlign: "center" }}>
              <div className="spinner" style={{ margin: "0 auto" }} />
            </div>
          ) : fields.length === 0 ? (
            <div
              className="empty-state-inline"
              style={{ padding: "28px", fontSize: "13px" }}
            >
              {t("workflows.noDetailsDesc")}
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead style={{ width: "28px" }}></TableHead>
                  <TableHead>{t("workflows.detail")}</TableHead>
                  <TableHead className="wfd-table-hide-xs">
                    {t("workflows.type")}
                  </TableHead>
                  <TableHead className="wfd-table-hide-xs">
                    {t("workflows.required")}
                  </TableHead>
                  <TableHead style={{ width: "80px" }}></TableHead>
                </TableRow>
              </TableHeader>
              <DndContext
                sensors={fieldSensors}
                collisionDetection={closestCenter}
                onDragEnd={(e) => void handleFieldDragEnd(e)}
              >
                <SortableContext
                  items={[...fields]
                    .sort((a, b) => a.sortOrder - b.sortOrder)
                    .map((f) => f.id)}
                  strategy={verticalListSortingStrategy}
                >
                  <TableBody>
                    {[...fields]
                      .sort((a, b) => a.sortOrder - b.sortOrder)
                      .map((f) => (
                        <SortableFieldRow
                          key={f.id}
                          field={f}
                          dragDisabled={f.isSystem || !canManageWorkflow}
                        >
                          <TableCell>
                            <div>
                              <div
                                style={{ fontWeight: 600, fontSize: "13px" }}
                              >
                                {f.label}
                              </div>
                              <code
                                className="code-inline"
                                style={{ fontSize: "11px" }}
                              >
                                {f.name}
                              </code>
                            </div>
                          </TableCell>
                          <TableCell className="wfd-table-hide-xs">
                            <span className="badge badge-muted">
                              {f.fieldType}
                            </span>
                          </TableCell>
                          <TableCell className="wfd-table-hide-xs">
                            {f.isRequired ? (
                              <span className="badge badge-primary">
                                {t("workflows.yes")}
                              </span>
                            ) : (
                              <span className="text-muted-sm">—</span>
                            )}
                          </TableCell>
                          <TableCell
                            style={{
                              textAlign: "right",
                              whiteSpace: "nowrap",
                            }}
                          >
                            <div
                              style={{
                                display: "flex",
                                gap: "6px",
                                justifyContent: "flex-end",
                              }}
                            >
                              {/* A system field (every workflow's title) is protected:
                                  the API refuses to edit or delete it. */}
                              {!f.isSystem && (
                                <>
                                  <IconButton
                                    variant="edit"
                                    onClick={() => {
                                      setEditingField(f);
                                      setFieldForm({
                                        name: f.name,
                                        label: f.label,
                                        fieldType: f.fieldType,
                                        isRequired: f.isRequired,
                                        // The edit form leaves the options as they are.
                                        enumRows: [],
                                      });
                                      setFieldError(null);
                                    }}
                                    title={t("workflows.editDetail")}
                                  >
                                    <svg
                                      width="13"
                                      height="13"
                                      viewBox="0 0 24 24"
                                      fill="none"
                                      stroke="currentColor"
                                      strokeWidth="2"
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                    >
                                      <path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7" />
                                      <path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z" />
                                    </svg>
                                  </IconButton>
                                  <IconButton
                                    variant="delete"
                                    disabled={deletingFieldId === f.id}
                                    onClick={() =>
                                      setConfirmDelete({
                                        message: t(
                                          "workflows.confirmDeleteDetail",
                                          { name: f.label },
                                        ),
                                        onConfirm: () => {
                                          setConfirmDelete(null);
                                          void handleDeleteField(f.id);
                                        },
                                      })
                                    }
                                    title={t("workflows.deleteDetail")}
                                  >
                                    {deletingFieldId === f.id ? (
                                      <span style={{ fontSize: "11px" }}>
                                        …
                                      </span>
                                    ) : (
                                      <svg
                                        width="13"
                                        height="13"
                                        viewBox="0 0 24 24"
                                        fill="none"
                                        stroke="currentColor"
                                        strokeWidth="2"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                      >
                                        <polyline points="3 6 5 6 21 6" />
                                        <path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6" />
                                        <path d="M10 11v6M14 11v6" />
                                      </svg>
                                    )}
                                  </IconButton>
                                </>
                              )}
                            </div>
                          </TableCell>
                        </SortableFieldRow>
                      ))}
                  </TableBody>
                </SortableContext>
              </DndContext>
            </Table>
          )}
        </div>
      )}

      {/* ── Settings Tab ───────────────────────────────────── */}
      {activeTab === "settings" && (
        <div
          style={{
            background: "var(--bg-secondary)",
            border: "1px solid var(--border-color)",
            borderTop: "none",
            borderTopLeftRadius: 0,
            borderTopRightRadius: 0,
            borderBottomLeftRadius: "8px",
            borderBottomRightRadius: "8px",
            padding: "24px",
            marginBottom: "20px",
          }}
        >
          {/* Admin assignment — full width, above the two-column grid */}
          <div
            className="data-panel wfd-settings-panel"
            style={{ marginBottom: "20px" }}
          >
            <SectionHeader label={t("workflows.workflowAdmins")} />
            <p
              style={{
                fontSize: "13px",
                color: "var(--text-secondary)",
                marginBottom: "14px",
                lineHeight: 1.5,
              }}
            >
              {t("workflows.workflowAdminsDesc")}
              {!isAdminListEditor &&
                " " + t("workflows.workflowAdminsRestricted")}
            </p>

            {/* Admin pills */}
            {assignedTo.length > 0 && (
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: "8px",
                  marginBottom: "14px",
                }}
              >
                {assignedTo.map((userId) => {
                  const u = orgUsers.find((o) => o.userId === userId);
                  const isCreator = userId === workflow.createdBy;
                  // Creator is only removable by a global admin (never by
                  // themselves, never by a fellow non-creator admin).
                  const canRemove =
                    isAdminListEditor && !(isCreator && !isAdmin);

                  return (
                    <AssignedUserChip
                      key={userId}
                      userId={userId}
                      user={u}
                      isCreator={isCreator}
                      canRemove={canRemove}
                      savingAssign={savingAssign}
                      onRemove={() =>
                        void handleAssign(
                          assignedTo.filter((id) => id !== userId),
                        )
                      }
                    />
                  );
                })}
              </div>
            )}

            {isAdminListEditor && (
              <>
                <MultiUserPicker
                  users={orgUsers}
                  value={assignedTo}
                  onChange={(uids) => void handleAssign(uids)}
                  placeholder={t("workflows.addWorkflowAdminsPlaceholder")}
                  disabled={savingAssign}
                />
                {savingAssign && (
                  <p
                    style={{
                      fontSize: "12px",
                      color: "var(--text-muted)",
                      marginTop: "8px",
                    }}
                  >
                    {t("workflows.saving")}
                  </p>
                )}
              </>
            )}
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: "20px",
              alignItems: "start",
            }}
            className="wfd-settings-grid"
          >
            {/* Left: workflow details + state colors */}
            <div
              style={{ display: "flex", flexDirection: "column", gap: "20px" }}
            >
              <div className="data-panel wfd-settings-panel">
                <SectionHeader label={t("workflows.workflowDetails")} />
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: "14px",
                  }}
                >
                  {[
                    { label: t("workflows.workflowId"), value: id ?? "" },
                    {
                      label: t("workflows.startingStep"),
                      value: workflow.initialState,
                    },
                    {
                      label: t("workflows.finalSteps"),
                      value:
                        workflow.states
                          .filter((s) => s.isTerminal)
                          .map((s) => s.label)
                          .join(", ") || t("workflows.none"),
                    },
                    {
                      label: t("workflows.stepsWithDeadlines"),
                      value:
                        slaStates > 0
                          ? t("workflows.stepsWithDeadlinesCount", {
                              sla: slaStates,
                              total: workflow.states.length,
                            })
                          : t("workflows.noDeadlinesSet"),
                    },
                    {
                      label: t("workflows.status"),
                      value: workflow.isActive
                        ? t("workflows.active")
                        : t("workflows.inactive"),
                    },
                    {
                      label: t("workflows.created"),
                      value: new Date(workflow.createdAt).toLocaleDateString(
                        undefined,
                        { year: "numeric", month: "long", day: "numeric" },
                      ),
                    },
                  ].map((row) => (
                    <div key={row.label}>
                      <div
                        style={{
                          fontSize: "10px",
                          fontWeight: 700,
                          color: "var(--text-muted)",
                          textTransform: "uppercase",
                          letterSpacing: "0.5px",
                          marginBottom: "3px",
                        }}
                      >
                        {row.label}
                      </div>
                      <div
                        style={{
                          fontSize: "13px",
                          fontWeight: 500,
                          color: "var(--text-primary)",
                          wordBreak: "break-all",
                          fontFamily:
                            row.label === t("workflows.workflowId")
                              ? "var(--font-mono, monospace)"
                              : undefined,
                        }}
                      >
                        {row.value}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* State color legend */}
              {workflow.states.length > 0 && (
                <div className="data-panel wfd-settings-panel">
                  <SectionHeader label={t("workflows.stepColors")} />
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: "8px",
                    }}
                  >
                    {sortedStates.map((s) => (
                      <div
                        key={s.id}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "10px",
                          padding: "8px 12px",
                          borderRadius: "var(--radius-sm)",
                          background: "var(--bg-tertiary)",
                        }}
                      >
                        <span
                          style={{
                            width: "12px",
                            height: "12px",
                            borderRadius: "50%",
                            background: s.color ?? "var(--accent-primary)",
                            flexShrink: 0,
                            boxShadow: `0 0 0 2px ${s.color ?? "var(--accent-primary)"}33`,
                          }}
                        />
                        <span
                          style={{
                            fontSize: "13px",
                            fontWeight: 500,
                            color: "var(--text-primary)",
                            flex: 1,
                          }}
                        >
                          {s.label}
                        </span>
                        <code
                          className="code-inline"
                          style={{ fontSize: "10px" }}
                        >
                          {s.color ?? "—"}
                        </code>
                        {s.name === workflow.initialState && (
                          <span
                            style={{
                              fontSize: "9px",
                              fontWeight: 700,
                              color: "var(--accent-primary)",
                              textTransform: "uppercase",
                              letterSpacing: "0.4px",
                            }}
                          >
                            {t("workflows.start")}
                          </span>
                        )}
                        {s.isTerminal && (
                          <span
                            style={{
                              fontSize: "9px",
                              fontWeight: 700,
                              color: "var(--text-muted)",
                              textTransform: "uppercase",
                              letterSpacing: "0.4px",
                            }}
                          >
                            {t("workflows.end")}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Right: admin assignment + danger zone */}
            <div
              style={{ display: "flex", flexDirection: "column", gap: "20px" }}
            >
              {/* Child ticket limits */}
              <div className="data-panel wfd-settings-panel">
                <SectionHeader label={t("workflows.subTaskLimits")} />
                <p
                  style={{
                    fontSize: "13px",
                    color: "var(--text-secondary)",
                    marginBottom: "14px",
                    lineHeight: 1.5,
                  }}
                >
                  {t("workflows.subTaskLimitsDesc")}
                </p>
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: "12px",
                    marginBottom: "14px",
                  }}
                >
                  <div>
                    <label
                      style={{
                        display: "block",
                        fontSize: "11px",
                        fontWeight: 700,
                        color: "var(--text-muted)",
                        textTransform: "uppercase",
                        letterSpacing: "0.5px",
                        marginBottom: "5px",
                      }}
                    >
                      {t("workflows.maxNestingDepth")}
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={10}
                      className="portal-input"
                      style={{ width: "120px" }}
                      value={maxChildDepth}
                      onChange={(e) => setMaxChildDepth(e.target.value)}
                      placeholder="1"
                    />
                    <p
                      style={{
                        fontSize: "12px",
                        color: "var(--text-muted)",
                        marginTop: "4px",
                      }}
                    >
                      {t("workflows.maxNestingDepthHelp")}
                    </p>
                  </div>
                  <div>
                    <label
                      style={{
                        display: "block",
                        fontSize: "11px",
                        fontWeight: 700,
                        color: "var(--text-muted)",
                        textTransform: "uppercase",
                        letterSpacing: "0.5px",
                        marginBottom: "5px",
                      }}
                    >
                      {t("workflows.maxSubTasksPerTicket")}
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      className="portal-input"
                      style={{ width: "120px" }}
                      value={maxChildrenPerParent}
                      onChange={(e) => setMaxChildrenPerParent(e.target.value)}
                      placeholder="10"
                    />
                    <p
                      style={{
                        fontSize: "12px",
                        color: "var(--text-muted)",
                        marginTop: "4px",
                      }}
                    >
                      {t("workflows.maxSubTasksPerTicketHelp")}
                    </p>
                  </div>
                </div>
                <Button
                  variant="secondary"
                  disabled={savingChildSettings}
                  onClick={() => void handleSaveChildSettings()}
                  style={{ minWidth: "110px" }}
                >
                  {savingChildSettings
                    ? t("workflows.saving")
                    : t("workflows.saveLimits")}
                </Button>
              </div>

              {/* Third-party API mention auto-grant (ADR-012 Phase C, R5) */}
              <div className="data-panel wfd-settings-panel">
                <SectionHeader label={t("workflows.mentionAccess")} />
                <p
                  style={{
                    fontSize: "13px",
                    color: "var(--text-muted)",
                    marginBottom: "14px",
                    lineHeight: 1.5,
                  }}
                >
                  {t("workflows.mentionAccessDesc")}
                </p>
                <label className="form-checkbox">
                  <input
                    type="checkbox"
                    checked={allowAutoGrantOnMention}
                    disabled={savingMentionToggle}
                    onChange={(e) =>
                      void handleToggleAutoGrantOnMention(e.target.checked)
                    }
                  />
                  <span>{t("workflows.mentionAccessCheckbox")}</span>
                </label>
              </div>

              {/* Admin state override (docs/specs/state-override.md D1) */}
              {isAdmin && (
                <div className="data-panel wfd-settings-panel">
                  <SectionHeader label={t("workflows.stateOverride")} />
                  <p
                    style={{
                      fontSize: "13px",
                      color: "var(--text-muted)",
                      marginBottom: "14px",
                      lineHeight: 1.5,
                    }}
                  >
                    {t("workflows.stateOverrideDesc")}
                  </p>
                  {overrideToggleError && (
                    <div
                      className="portal-alert-error"
                      style={{ marginBottom: "12px" }}
                    >
                      {overrideToggleError}
                    </div>
                  )}
                  <label className="form-checkbox">
                    <input
                      type="checkbox"
                      checked={allowStateOverride}
                      disabled={savingOverrideToggle}
                      onChange={(e) =>
                        void handleToggleStateOverride(e.target.checked)
                      }
                    />
                    <span>{t("workflows.stateOverrideCheckbox")}</span>
                  </label>
                </div>
              )}

              {/* Activate / Deactivate */}
              <div className="data-panel wfd-settings-panel">
                <SectionHeader label={t("workflows.workflowStatus")} />
                <p
                  style={{
                    fontSize: "13px",
                    color: "var(--text-secondary)",
                    marginBottom: "14px",
                    lineHeight: 1.5,
                  }}
                >
                  {workflow.isActive
                    ? t("workflows.statusActiveDesc")
                    : t("workflows.statusInactiveDesc")}
                </p>
                <Button
                  variant={workflow.isActive ? "secondary" : "primary"}
                  onClick={() => void handleToggleActive()}
                  disabled={togglingActive}
                  style={{ minWidth: "130px" }}
                >
                  {togglingActive
                    ? t("workflows.saving")
                    : workflow.isActive
                      ? t("workflows.deactivateWorkflow")
                      : t("workflows.activateWorkflow")}
                </Button>
              </div>

              {/* Danger zone — deletion is restricted to the creator or a
                  global admin (matches the backend's deleteWorkflow gate) */}
              {isAdminListEditor && (
                <div
                  className="data-panel wfd-settings-panel"
                  style={{
                    borderTop: "3px solid var(--danger)",
                    background: "hsla(0,84%,60%,.03)",
                  }}
                >
                  <SectionHeader label={t("workflows.dangerZone")} />
                  <p
                    style={{
                      fontSize: "13px",
                      color: "var(--text-secondary)",
                      marginBottom: "14px",
                      lineHeight: 1.5,
                    }}
                  >
                    {t("workflows.dangerZoneDesc")}
                  </p>
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={() => setShowDeleteWorkflow(true)}
                  >
                    {t("workflows.deleteWorkflow")}
                  </Button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Modals ─────────────────────────────────────────── */}

      {/* Add Field */}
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
              <h3 className="modal-title">{t("workflows.addDetail")}</h3>
            </DialogTitle>
            <DialogClose asChild>
              <button
                type="button"
                className="modal-close"
                aria-label={t("workflows.close")}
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
                    {t("workflows.labelRequired")}
                  </label>
                  <input
                    className="form-input"
                    placeholder={t("workflows.fieldLabelPlaceholder")}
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
                    {t("workflows.detailIdRequired")}
                  </label>
                  <input
                    className="form-input"
                    placeholder={t("workflows.detailIdPlaceholder")}
                    value={fieldForm.name}
                    onChange={(e) =>
                      setFieldForm((f) => ({ ...f, name: e.target.value }))
                    }
                    pattern="^[a-z_][a-z0-9_]*$"
                    title={t("workflows.snakeCaseOnly")}
                    required
                  />
                </div>
              </div>
              <div className="form-group">
                <label className="form-label">
                  {t("workflows.detailTypeRequired")}
                </label>
                <select
                  className="form-input"
                  value={fieldForm.fieldType}
                  onChange={(e) =>
                    setFieldForm((f) => ({
                      ...f,
                      fieldType: e.target.value,
                    }))
                  }
                >
                  {FIELD_TYPES.map((ft) => (
                    <option key={ft.value} value={ft.value}>
                      {t(ft.labelKey)}
                    </option>
                  ))}
                </select>
              </div>
              {fieldForm.fieldType === "enum" && (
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
                <span>{t("workflows.requiredField")}</span>
              </label>
            </div>
            <div className="modal-footer">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setShowAddField(false)}
              >
                {t("workflows.cancel")}
              </Button>
              <Button type="submit" variant="primary" disabled={savingField}>
                {savingField ? t("workflows.adding") : t("workflows.addDetail")}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Add State */}
      <Dialog
        open={showAddState}
        onOpenChange={(next) => {
          if (!next) setShowAddState(false);
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="modal"
          style={DIALOG_CONTENT_RESET}
        >
          <div className="modal-header">
            <DialogTitle asChild>
              <h3 className="modal-title">{t("workflows.addStep")}</h3>
            </DialogTitle>
            <DialogClose asChild>
              <button
                type="button"
                className="modal-close"
                aria-label={t("workflows.close")}
              >
                ×
              </button>
            </DialogClose>
          </div>
          <form onSubmit={(e) => void handleAddState(e)}>
            <div className="modal-body">
              {stateError && (
                <div
                  className="alert alert-error"
                  style={{ marginBottom: "16px" }}
                >
                  {stateError}
                </div>
              )}
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label">
                    {t("workflows.labelRequired")}
                  </label>
                  <input
                    className="form-input"
                    placeholder={t("workflows.stepLabelPlaceholder")}
                    value={stateForm.label}
                    onChange={(e) => {
                      const label = e.target.value;
                      const name = label
                        .toLowerCase()
                        .replace(/\s+/g, "_")
                        .replace(/[^a-z0-9_]/g, "");
                      setStateForm((f) => ({ ...f, label, name }));
                    }}
                    required
                    autoFocus
                  />
                </div>
                <div className="form-group">
                  <label className="form-label">
                    {t("workflows.stepIdRequired")}
                  </label>
                  <input
                    className="form-input"
                    placeholder={t("workflows.stepIdPlaceholder")}
                    value={stateForm.name}
                    onChange={(e) =>
                      setStateForm((f) => ({ ...f, name: e.target.value }))
                    }
                    pattern="^[a-z_][a-z0-9_]*$"
                    title={t("workflows.snakeCaseOnly")}
                    required
                  />
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label">{t("workflows.color")}</label>
                  <div
                    style={{
                      display: "flex",
                      gap: "8px",
                      alignItems: "center",
                    }}
                  >
                    <input
                      type="color"
                      value={stateForm.color}
                      onChange={(e) =>
                        setStateForm((f) => ({
                          ...f,
                          color: e.target.value,
                        }))
                      }
                      style={{
                        width: "40px",
                        height: "36px",
                        border: "none",
                        borderRadius: "6px",
                        cursor: "pointer",
                      }}
                    />
                    <input
                      className="form-input"
                      value={stateForm.color}
                      onChange={(e) =>
                        setStateForm((f) => ({
                          ...f,
                          color: e.target.value,
                        }))
                      }
                      placeholder="#6366f1"
                      style={{ flex: 1 }}
                    />
                  </div>
                </div>
                <div className="form-group">
                  <label className="form-label">{t("workflows.order")}</label>
                  <input
                    className="form-input"
                    type="number"
                    min={0}
                    value={stateForm.sortOrder}
                    onChange={(e) =>
                      setStateForm((f) => ({
                        ...f,
                        sortOrder: e.target.value,
                      }))
                    }
                  />
                </div>
              </div>
              <div className="form-group">
                <label className="form-label">
                  {t("workflows.deadlineHoursOptional")}
                </label>
                <input
                  className="form-input"
                  type="number"
                  min={1}
                  placeholder={t("workflows.slaHoursPlaceholder")}
                  value={stateForm.slaHours}
                  onChange={(e) =>
                    setStateForm((f) => ({
                      ...f,
                      slaHours: e.target.value,
                    }))
                  }
                />
              </div>
              <label className="form-checkbox">
                <input
                  type="checkbox"
                  checked={stateForm.isTerminal}
                  onChange={(e) =>
                    setStateForm((f) => ({
                      ...f,
                      isTerminal: e.target.checked,
                    }))
                  }
                />
                <span>
                  {t("workflows.isFinalStep")}
                  <br />
                  <span style={{ fontWeight: 400, color: "var(--text-muted)" }}>
                    {t("workflows.isFinalStepHelp")}
                  </span>
                </span>
              </label>
            </div>
            <div className="modal-footer">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setShowAddState(false)}
              >
                {t("workflows.cancel")}
              </Button>
              <Button type="submit" variant="primary" disabled={savingState}>
                {savingState ? t("workflows.adding") : t("workflows.addStep")}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Add Transition */}
      <Dialog
        open={showAddTransition}
        onOpenChange={(next) => {
          if (!next) setShowAddTransition(false);
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="modal"
          style={DIALOG_CONTENT_RESET}
        >
          <div className="modal-header">
            <DialogTitle asChild>
              <h3 className="modal-title">{t("workflows.addAction")}</h3>
            </DialogTitle>
            <DialogClose asChild>
              <button
                type="button"
                className="modal-close"
                aria-label={t("workflows.close")}
              >
                ×
              </button>
            </DialogClose>
          </div>
          <form onSubmit={(e) => void handleAddTransition(e)}>
            <div className="modal-body">
              {transError && (
                <div
                  className="alert alert-error"
                  style={{ marginBottom: "16px" }}
                >
                  {transError}
                </div>
              )}
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label">
                    {t("workflows.fromStepRequired")}
                  </label>
                  <select
                    className="form-input"
                    value={transForm.fromState}
                    onChange={(e) =>
                      setTransForm((f) => ({
                        ...f,
                        fromState: e.target.value,
                      }))
                    }
                    required
                  >
                    <option value="">{t("workflows.selectOption")}</option>
                    {stateNames.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="form-group">
                  <label className="form-label">
                    {t("workflows.toStepRequired")}
                  </label>
                  <select
                    className="form-input"
                    value={transForm.toState}
                    onChange={(e) =>
                      setTransForm((f) => ({
                        ...f,
                        toState: e.target.value,
                      }))
                    }
                    required
                  >
                    <option value="">{t("workflows.selectOption")}</option>
                    {stateNames.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="form-group">
                <label className="form-label">{t("workflows.label")}</label>
                <input
                  className="form-input"
                  placeholder={t("workflows.actionLabelPlaceholder")}
                  value={transForm.label}
                  onChange={(e) =>
                    setTransForm((f) => ({ ...f, label: e.target.value }))
                  }
                  autoFocus
                />
              </div>
              <div className="form-group">
                <label className="form-label">
                  {t("workflows.whoCanDoThisBlankAnyone")}
                </label>
                {availableRoles.length === 0 ? (
                  <p style={{ fontSize: "13px", color: "#6b7280" }}>
                    {t("workflows.loadingRoles")}
                  </p>
                ) : (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: "6px",
                      maxHeight: "160px",
                      overflowY: "auto",
                      border: "1px solid #e5e7eb",
                      borderRadius: "6px",
                      padding: "8px",
                    }}
                  >
                    {availableRoles.map((role) => (
                      <label
                        key={role}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "8px",
                          fontSize: "14px",
                          cursor: "pointer",
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={transForm.allowedRoles.includes(role)}
                          onChange={(e) =>
                            setTransForm((f) => ({
                              ...f,
                              allowedRoles: e.target.checked
                                ? [...f.allowedRoles, role]
                                : f.allowedRoles.filter((r) => r !== role),
                            }))
                          }
                        />
                        {role}
                      </label>
                    ))}
                  </div>
                )}
              </div>
              <div className="form-group">
                <label className="form-label">{t("workflows.outcome")}</label>
                <select
                  className="form-select"
                  value={transForm.outcome}
                  onChange={(e) =>
                    setTransForm((f) => ({
                      ...f,
                      outcome: e.target.value as TransitionOutcome | "",
                    }))
                  }
                >
                  <option value="">{t("workflows.outcomeNone")}</option>
                  {TRANSITION_OUTCOMES.map((o) => (
                    <option key={o} value={o}>
                      {t(`workflows.outcome_${o}`)}
                    </option>
                  ))}
                </select>
              </div>
              <label className="form-checkbox">
                <input
                  type="checkbox"
                  checked={transForm.requiresComment}
                  onChange={(e) =>
                    setTransForm((f) => ({
                      ...f,
                      requiresComment: e.target.checked,
                    }))
                  }
                />
                <span>{t("workflows.requiresComment")}</span>
              </label>
              <ServicePermittedCheckbox
                checked={transForm.servicePermitted}
                targetIsTerminal={
                  workflow.states.find((st) => st.name === transForm.toState)
                    ?.isTerminal === true
                }
                outcomeDeciding={
                  transForm.outcome === "approved" ||
                  transForm.outcome === "rejected"
                }
                onChange={(checked) =>
                  setTransForm((f) => ({ ...f, servicePermitted: checked }))
                }
              />
            </div>
            <div className="modal-footer">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setShowAddTransition(false)}
              >
                {t("workflows.cancel")}
              </Button>
              <Button type="submit" variant="primary" disabled={savingTrans}>
                {savingTrans ? t("workflows.adding") : t("workflows.addAction")}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Edit Field */}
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
                {t("workflows.editDetailTitle", { name: editingField?.label })}
              </h3>
            </DialogTitle>
            <DialogClose asChild>
              <button
                type="button"
                className="modal-close"
                aria-label={t("workflows.close")}
              >
                ×
              </button>
            </DialogClose>
          </div>
          <form onSubmit={(e) => void handleEditField(e)}>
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
                    {t("workflows.labelRequired")}
                  </label>
                  <input
                    className="form-input"
                    placeholder={t("workflows.fieldLabelPlaceholder")}
                    value={fieldForm.label}
                    onChange={(e) =>
                      setFieldForm((f) => ({ ...f, label: e.target.value }))
                    }
                    required
                    autoFocus
                  />
                </div>
                <div className="form-group">
                  <label className="form-label">
                    {t("workflows.detailIdCannotBeChanged")}
                  </label>
                  <input
                    className="form-input"
                    value={fieldForm.name}
                    disabled
                  />
                </div>
              </div>
              <div className="form-group">
                <label className="form-label">
                  {t("workflows.detailTypeCannotBeChanged")}
                </label>
                <input
                  className="form-input"
                  value={(() => {
                    const found = FIELD_TYPES.find(
                      (ft) => ft.value === fieldForm.fieldType,
                    );
                    return found ? t(found.labelKey) : fieldForm.fieldType;
                  })()}
                  disabled
                />
              </div>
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
                <span>{t("workflows.requiredField")}</span>
              </label>
            </div>
            <div className="modal-footer">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setEditingField(null)}
              >
                {t("workflows.cancel")}
              </Button>
              <Button type="submit" variant="primary" disabled={savingField}>
                {savingField
                  ? t("workflows.saving")
                  : t("workflows.saveChanges")}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Edit State */}
      <Dialog
        open={editingState !== null}
        onOpenChange={(next) => {
          if (!next) setEditingState(null);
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
                {t("workflows.editStepTitle", { name: editingState?.label })}
              </h3>
            </DialogTitle>
            <DialogClose asChild>
              <button
                type="button"
                className="modal-close"
                aria-label={t("workflows.close")}
              >
                ×
              </button>
            </DialogClose>
          </div>
          <form onSubmit={(e) => void handleEditState(e)}>
            <div className="modal-body">
              {stateError && (
                <div
                  className="alert alert-error"
                  style={{ marginBottom: "16px" }}
                >
                  {stateError}
                </div>
              )}
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label">
                    {t("workflows.labelRequired")}
                  </label>
                  <input
                    className="form-input"
                    placeholder={t("workflows.stepLabelPlaceholder")}
                    value={stateForm.label}
                    onChange={(e) => {
                      const label = e.target.value;
                      const name = label
                        .toLowerCase()
                        .replace(/\s+/g, "_")
                        .replace(/[^a-z0-9_]/g, "");
                      setStateForm((f) => ({ ...f, label, name }));
                    }}
                    required
                    autoFocus
                  />
                </div>
                <div className="form-group">
                  <label className="form-label">
                    {t("workflows.stepIdRequired")}
                  </label>
                  <input
                    className="form-input"
                    placeholder={t("workflows.stepIdPlaceholder")}
                    value={stateForm.name}
                    onChange={(e) =>
                      setStateForm((f) => ({ ...f, name: e.target.value }))
                    }
                    pattern="^[a-z_][a-z0-9_]*$"
                    title={t("workflows.snakeCaseOnly")}
                    required
                  />
                  <span
                    style={{
                      fontSize: "12px",
                      color: "var(--text-secondary, #6b7280)",
                    }}
                  >
                    {t("workflows.stepIdHelp")}
                  </span>
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label">{t("workflows.color")}</label>
                  <div
                    style={{
                      display: "flex",
                      gap: "8px",
                      alignItems: "center",
                    }}
                  >
                    <input
                      type="color"
                      value={stateForm.color}
                      onChange={(e) =>
                        setStateForm((f) => ({
                          ...f,
                          color: e.target.value,
                        }))
                      }
                      style={{
                        width: "40px",
                        height: "36px",
                        border: "none",
                        borderRadius: "6px",
                        cursor: "pointer",
                      }}
                    />
                    <input
                      className="form-input"
                      value={stateForm.color}
                      onChange={(e) =>
                        setStateForm((f) => ({
                          ...f,
                          color: e.target.value,
                        }))
                      }
                      placeholder="#6366f1"
                      style={{ flex: 1 }}
                    />
                  </div>
                </div>
                <div className="form-group">
                  <label className="form-label">{t("workflows.order")}</label>
                  <input
                    className="form-input"
                    type="number"
                    min={0}
                    value={stateForm.sortOrder}
                    onChange={(e) =>
                      setStateForm((f) => ({
                        ...f,
                        sortOrder: e.target.value,
                      }))
                    }
                  />
                </div>
              </div>
              <div className="form-group">
                <label className="form-label">
                  {t("workflows.deadlineHoursOptional")}
                </label>
                <input
                  className="form-input"
                  type="number"
                  min={1}
                  placeholder={t("workflows.slaHoursPlaceholder")}
                  value={stateForm.slaHours}
                  onChange={(e) =>
                    setStateForm((f) => ({
                      ...f,
                      slaHours: e.target.value,
                    }))
                  }
                />
              </div>
              <label className="form-checkbox">
                <input
                  type="checkbox"
                  checked={stateForm.isTerminal}
                  onChange={(e) =>
                    setStateForm((f) => ({
                      ...f,
                      isTerminal: e.target.checked,
                    }))
                  }
                />
                <span>
                  {t("workflows.isFinalStep")}
                  <br />
                  <span style={{ fontWeight: 400, color: "var(--text-muted)" }}>
                    {t("workflows.isFinalStepHelp")}
                  </span>
                </span>
              </label>
            </div>
            <div className="modal-footer">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setEditingState(null)}
              >
                {t("workflows.cancel")}
              </Button>
              <Button type="submit" variant="primary" disabled={savingState}>
                {savingState
                  ? t("workflows.saving")
                  : t("workflows.saveChanges")}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Edit Transition */}
      <Dialog
        open={editingTransition !== null}
        onOpenChange={(next) => {
          if (!next) setEditingTransition(null);
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="modal"
          style={DIALOG_CONTENT_RESET}
        >
          <div className="modal-header">
            <DialogTitle asChild>
              <h3 className="modal-title">{t("workflows.editAction")}</h3>
            </DialogTitle>
            <DialogClose asChild>
              <button
                type="button"
                className="modal-close"
                aria-label={t("workflows.close")}
              >
                ×
              </button>
            </DialogClose>
          </div>
          <form onSubmit={(e) => void handleEditTransition(e)}>
            <div className="modal-body">
              {transError && (
                <div
                  className="alert alert-error"
                  style={{ marginBottom: "16px" }}
                >
                  {transError}
                </div>
              )}
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label">
                    {t("workflows.fromStepCannotBeChanged")}
                  </label>
                  <input
                    className="form-input"
                    value={transForm.fromState}
                    disabled
                  />
                </div>
                <div className="form-group">
                  <label className="form-label">
                    {t("workflows.toStepCannotBeChanged")}
                  </label>
                  <input
                    className="form-input"
                    value={transForm.toState}
                    disabled
                  />
                </div>
              </div>
              <div className="form-group">
                <label className="form-label">{t("workflows.label")}</label>
                <input
                  className="form-input"
                  placeholder={t("workflows.actionLabelPlaceholder")}
                  value={transForm.label}
                  onChange={(e) =>
                    setTransForm((f) => ({ ...f, label: e.target.value }))
                  }
                  autoFocus
                />
              </div>
              <div className="form-group">
                <label className="form-label">
                  {t("workflows.whoCanDoThisBlankAnyone")}
                </label>
                {availableRoles.length === 0 ? (
                  <p style={{ fontSize: "13px", color: "#6b7280" }}>
                    {t("workflows.loadingRoles")}
                  </p>
                ) : (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: "6px",
                      maxHeight: "160px",
                      overflowY: "auto",
                      border: "1px solid #e5e7eb",
                      borderRadius: "6px",
                      padding: "8px",
                    }}
                  >
                    {availableRoles.map((role) => (
                      <label
                        key={role}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "8px",
                          fontSize: "14px",
                          cursor: "pointer",
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={transForm.allowedRoles.includes(role)}
                          onChange={(e) =>
                            setTransForm((f) => ({
                              ...f,
                              allowedRoles: e.target.checked
                                ? [...f.allowedRoles, role]
                                : f.allowedRoles.filter((r) => r !== role),
                            }))
                          }
                        />
                        {role}
                      </label>
                    ))}
                  </div>
                )}
              </div>
              <div className="form-group">
                <label className="form-label">{t("workflows.outcome")}</label>
                <select
                  className="form-select"
                  value={transForm.outcome}
                  onChange={(e) =>
                    setTransForm((f) => ({
                      ...f,
                      outcome: e.target.value as TransitionOutcome | "",
                    }))
                  }
                >
                  <option value="">{t("workflows.outcomeNone")}</option>
                  {TRANSITION_OUTCOMES.map((o) => (
                    <option key={o} value={o}>
                      {t(`workflows.outcome_${o}`)}
                    </option>
                  ))}
                </select>
              </div>
              <label className="form-checkbox">
                <input
                  type="checkbox"
                  checked={transForm.requiresComment}
                  onChange={(e) =>
                    setTransForm((f) => ({
                      ...f,
                      requiresComment: e.target.checked,
                    }))
                  }
                />
                <span>{t("workflows.requiresComment")}</span>
              </label>
              <ServicePermittedCheckbox
                checked={transForm.servicePermitted}
                targetIsTerminal={
                  workflow.states.find((st) => st.name === transForm.toState)
                    ?.isTerminal === true
                }
                outcomeDeciding={
                  transForm.outcome === "approved" ||
                  transForm.outcome === "rejected"
                }
                onChange={(checked) =>
                  setTransForm((f) => ({ ...f, servicePermitted: checked }))
                }
              />
            </div>
            <div className="modal-footer">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setEditingTransition(null)}
              >
                {t("workflows.cancel")}
              </Button>
              <Button type="submit" variant="primary" disabled={savingTrans}>
                {savingTrans
                  ? t("workflows.saving")
                  : t("workflows.saveChanges")}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Shared confirm-delete */}
      <ConfirmDeleteDialog
        open={confirmDelete !== null}
        message={confirmDelete?.message ?? ""}
        onConfirm={() => confirmDelete?.onConfirm()}
        onCancel={() => setConfirmDelete(null)}
        busy={
          deletingFieldId !== null ||
          deletingStateId !== null ||
          deletingTransId !== null
        }
      />

      {/* Delete workflow */}
      <ConfirmDeleteDialog
        open={showDeleteWorkflow}
        title={t("workflows.deleteWorkflowTitle")}
        message={t("workflows.deleteWorkflowConfirmMessage", {
          name: workflow.name,
        })}
        errorMessage={deleteWorkflowError}
        confirmLabel={t("workflows.deleteWorkflow")}
        busy={deletingWorkflow}
        onConfirm={() => void handleDeleteWorkflow()}
        onCancel={() => setShowDeleteWorkflow(false)}
      />

      {/* Nav-away guard — unsaved canvas changes */}
      <AlertDialog
        open={blocker.state === "blocked"}
        onOpenChange={(next) => {
          if (!next) blocker.reset();
        }}
      >
        <AlertDialogContent
          style={{
            background: "var(--bg-card, #fff)",
            border: "1px solid var(--border-color, #e5e7eb)",
            borderRadius: "12px",
            padding: "24px 26px",
            width: "360px",
            maxWidth: "360px",
            boxShadow: "0 8px 32px rgba(0,0,0,.16)",
          }}
        >
          <AlertDialogTitle
            style={{
              fontSize: "14px",
              fontWeight: 700,
              marginBottom: "8px",
            }}
          >
            {t("workflows.unsavedChangesTitle")}
          </AlertDialogTitle>
          <AlertDialogDescription
            style={{
              color: "var(--text-secondary)",
              marginBottom: "20px",
            }}
          >
            {t("workflows.unsavedChangesDesc")}
          </AlertDialogDescription>
          <AlertDialogFooter
            style={{ justifyContent: "flex-start", marginTop: 0 }}
          >
            <AlertDialogAction asChild>
              <Button variant="primary" onClick={() => blocker.proceed()}>
                {t("workflows.leaveWithoutSaving")}
              </Button>
            </AlertDialogAction>
            <AlertDialogCancel asChild>
              <Button variant="secondary">{t("workflows.stay")}</Button>
            </AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
