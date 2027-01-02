import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  useParams,
  Link,
  useNavigate,
  useSearchParams,
} from "react-router-dom";
import { filterTransitionsByRoles } from "../../lib/transition-roles.js";
import { needsRecordPage } from "../../lib/next-steps.js";
import { fetchWithAuth, API_URL } from "../../lib/api.js";
import { cardLinkProps } from "../../lib/card-link-props.js";
import { fetchUsersShared, type TenantUser } from "../../lib/use-users.js";
import { useEntityTypes, toTypeSlug } from "../../entity-type-context.js";
import { userManager } from "../../authProvider.js";
import { isRenderableIcon } from "../../lib/icon.js";
import {
  humanizeWorkflowName,
  toWorkflowSlug,
  relativeTime,
  formatDateOnly,
} from "../../lib/format.js";
import { BoardStepDialog } from "../../components/board-step-dialog.js";
import { TransitionModal } from "../../components/transition-modal.js";
import { useDebouncedCallback } from "../../hooks/use-debounce.js";
import {
  OriginCornerBadge,
  COLOR_BY_MECHANISM,
  LABEL_BY_MECHANISM,
  type Origin,
} from "../../components/origin-tag.js";
import {
  SEVERITY_LEVELS,
  SEVERITY_LABEL,
  SEVERITY_COLOR,
  type Severity,
} from "../../components/severity-tag.js";
import { rolesFromProfile } from "../../lib/identity-claims.js";

// ── Types ──────────────────────────────────────────────────────────────────────

type EntityField = {
  id: string;
  name: string;
  label: string;
  fieldType: string;
  isSystem: boolean;
  config: {
    options?: Array<string | { label: string; value: string; color?: string }>;
  };
};
type EntityInstance = {
  id: string;
  currentState: string | null;
  fields: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  assignedTo?: string | null;
  // docs/specs/third-party-api-origin-tagging.md — resolved server-side by
  // apps/api/src/lib/resolve-origin-display.ts. Absent/null = normal,
  // human, in-app creation, no tag rendered.
  origin?: Origin;
  // docs/specs/ticket-severity-and-tags.md — null only on tickets created
  // before this feature shipped (§V).
  severity?: Severity | null;
};
type OrgUser = {
  userId: string;
  email: string | null;
  displayName: string | null;
};
type WorkflowState = {
  id: string;
  name: string;
  label: string;
  color?: string | null;
};
type Transition = {
  id: string;
  fromState: string;
  toState: string;
  label: string;
  requiresComment: boolean;
  requiresFields: string[];
  allowedRoles?: string[];
};
type ChildTicket = {
  id: string;
  parentId: string;
  parentCurrentState: string | null;
  workflowId: string;
  fields: Record<string, unknown>;
  assignedTo: string | null;
  createdAt: string;
  accessReason: "assigned" | "mention" | "manual";
  origin?: Origin;
  severity?: Severity | null;
};

// ── Module-level drag state ────────────────────────────────────────────────────
let _activeDragType: "card" | "column" | null = null;
let _activeDragId: string | null = null;
let _activeDragCol: string | null = null;

// ── Helpers ────────────────────────────────────────────────────────────────────

function recordTitle(
  record: EntityInstance,
  fields: EntityField[],
  t: TFunction,
): string {
  for (const f of fields) {
    const v = fieldDisplay(record.fields[f.name], f.fieldType, t);
    if (v) return v;
  }
  return `#${record.id.slice(0, 8)}`;
}

function resolveAssigneeLabel(
  assignedTo: string | null | undefined,
  users: OrgUser[],
  t: TFunction,
): string {
  if (!assignedTo) return t("workflowRecords.unassigned");
  const assignee = users.find((u) => u.userId === assignedTo) ?? null;
  return (
    assignee?.displayName ?? assignee?.email ?? t("workflowRecords.unknown")
  );
}

function fieldDisplay(value: unknown, fieldType: string, t: TFunction): string {
  if (value === null || value === undefined) return "";
  if (fieldType === "boolean")
    return String(value) === "true"
      ? t("workflowRecords.yes")
      : t("workflowRecords.no");
  if (fieldType === "date" || fieldType === "datetime") {
    const dateOnly = formatDateOnly(value);
    if (dateOnly !== null) return dateOnly;
    const d = new Date(value as string);
    return isNaN(d.getTime()) ? String(value) : d.toLocaleDateString();
  }
  if (fieldType === "currency" && typeof value === "object") {
    const cv = value as { amount?: unknown; currency?: unknown };
    return `${cv.currency ?? ""} ${cv.amount ?? ""}`.trim();
  }
  return String(value);
}

export interface BuildRecordsRequestParams {
  entityTypeId: string;
  workflowId: string;
  workflowCreatedBy: string | null;
  workflowAssignedTo: string[];
  userSub: string | null;
  isUserRole: boolean;
  filterSeverities: Set<string> | Set<Severity>;
  filterTag: string;
  filterOrigin: string;
  /** The assignee filter's "Unassigned" choice, applied server-side. */
  filterUnassigned?: boolean;
}

export interface BuildRecordsRequestResult {
  url: string;
  useMyTickets: boolean;
}

export function buildRecordsRequest(
  params: BuildRecordsRequestParams,
): BuildRecordsRequestResult {
  const {
    entityTypeId,
    workflowId,
    workflowCreatedBy,
    workflowAssignedTo,
    userSub,
    isUserRole,
    filterSeverities,
    filterTag,
    filterOrigin,
    filterUnassigned,
  } = params;

  // A "user"-role caller who is this workflow's creator or in its
  // assignedTo list is a workflow admin and gets the same unrestricted
  // list access as admin/agent (mirrors apps/api/src/routes/entities/
  // list.ts's isWorkflowAdmin check) - isUserRole alone only reflects
  // the raw admin/agent role, so without this a workflow admin was
  // silently routed through /entities/my-tickets and only ever saw
  // their own tickets.
  const isWorkflowAdminForThisWorkflow =
    isUserRole &&
    userSub !== null &&
    (userSub === workflowCreatedBy || workflowAssignedTo.includes(userSub));
  const useMyTickets = isUserRole && !isWorkflowAdminForThisWorkflow;

  // docs/specs/ticket-severity-and-tags.md T16 — severity/tag/origin all
  // filter server-side, shared by both fetch paths (list.ts's own params
  // and my-tickets.ts's mirrored ones).
  const filterParams = new URLSearchParams();
  if (filterSeverities.size > 0) {
    filterParams.set("severity", [...filterSeverities].join(","));
  }
  if (filterTag) {
    filterParams.set("tag", filterTag);
  }
  if (filterOrigin) {
    filterParams.set("origin", filterOrigin);
  }
  // Server-side too, so an unassigned ticket past the first page still shows.
  if (filterUnassigned) {
    filterParams.set("unassigned", "true");
  }
  const filterQS = filterParams.toString();

  const url = useMyTickets
    ? `${API_URL}/entities/my-tickets?workflowId=${workflowId}${filterQS ? `&${filterQS}` : ""}`
    : `${API_URL}/entities?entityTypeId=${entityTypeId}&rootOnly=true${filterQS ? `&${filterQS}` : ""}`;

  return { url, useMyTickets };
}

interface ParsedRecords {
  records: EntityInstance[];
  childTickets: ChildTicket[];
}

// Shared by the shell's initial fetch and the list effect so both apply a
// response the same way (my-tickets nests parents/children under `data`).
function parseRecordsResponse(
  body: unknown,
  useMyTickets: boolean,
): ParsedRecords {
  const data = (body as { data?: unknown } | null)?.data;
  if (useMyTickets) {
    const myData = (data ?? {}) as {
      parentTickets?: EntityInstance[];
      childTickets?: ChildTicket[];
    };
    return {
      records: myData.parentTickets ?? [],
      childTickets: myData.childTickets ?? [],
    };
  }
  return {
    records: (data as EntityInstance[] | undefined) ?? [],
    childTickets: [],
  };
}

// A page is the API's largest (MAX_PAGE_SIZE). The board needs every card for its column counts,
// so it follows the cursor, but stops at a ceiling and says so (#1255).
const RECORDS_PAGE_SIZE = 100;
const RECORDS_CEILING = 500;

interface LoadedRecords extends ParsedRecords {
  // More records exist than the board shows.
  truncated: boolean;
}

// Newest first. /entities pages with a cursor; /entities/my-tickets already returns the newest
// tickets in one response and flags `hasMore`.
async function loadRecords(
  url: string,
  useMyTickets: boolean,
): Promise<LoadedRecords> {
  if (useMyTickets) {
    const body = await fetchWithAuth(url);
    const hasMore =
      (body as { data?: { hasMore?: boolean } } | null)?.data?.hasMore === true;
    return { ...parseRecordsResponse(body, true), truncated: hasMore };
  }
  const records: EntityInstance[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < RECORDS_CEILING / RECORDS_PAGE_SIZE; page++) {
    const pageUrl: string = `${url}&order=desc&limit=${RECORDS_PAGE_SIZE}${
      cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""
    }`;
    const body: unknown = await fetchWithAuth(pageUrl);
    records.push(...parseRecordsResponse(body, false).records);
    cursor =
      (body as { nextCursor?: string | null } | null)?.nextCursor ?? null;
    if (!cursor) return { records, childTickets: [], truncated: false };
  }
  return { records, childTickets: [], truncated: true };
}

// ── Child Ticket Card ──────────────────────────────────────────────────────────

function ChildTicketCard({
  ticket,
  typeSlug,
  users,
}: {
  ticket: ChildTicket;
  typeSlug: string;
  users: OrgUser[];
}): React.ReactElement {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const title =
    String(
      ticket.fields.title ?? ticket.fields.subject ?? ticket.fields.name ?? "",
    ).trim() || `#${ticket.id.slice(0, 8)}`;
  const isDone = String(ticket.fields.child_status ?? "open") === "done";

  const assigneeLabel = resolveAssigneeLabel(ticket.assignedTo, users, t);

  return (
    <div
      className="kb-card kb-card--child"
      {...cardLinkProps(
        () => void navigate(`/records/${typeSlug}/${ticket.id}`),
      )}
      style={
        ticket.severity
          ? { borderLeft: `3px solid ${SEVERITY_COLOR[ticket.severity]}` }
          : undefined
      }
    >
      <OriginCornerBadge origin={ticket.origin} />

      <div
        className="kb-card-title"
        style={ticket.origin ? { paddingRight: "74px" } : undefined}
      >
        {title}
      </div>

      <div className="kb-card-meta">
        <span className="kb-card-meta-label">
          {t("workflowRecords.stateLabel")}
        </span>
        <span
          className={`kb-child-status-badge ${isDone ? "kb-child-status-badge--done" : ""}`}
        >
          {isDone
            ? t("workflowRecords.stateClosed")
            : t("workflowRecords.stateOpen")}
        </span>
      </div>

      <div className="kb-card-footer">
        <span className="kb-card-time">
          {t("workflowRecords.created", {
            time: relativeTime(ticket.createdAt),
          })}
        </span>
        <span className="kb-card-assignee" title={assigneeLabel}>
          {ticket.assignedTo ? (
            <span className="kb-card-avatar kb-subtask-avatar">
              {assigneeLabel.slice(0, 1).toUpperCase()}
            </span>
          ) : null}
          {assigneeLabel}
        </span>
      </div>
    </div>
  );
}

// ── Card ───────────────────────────────────────────────────────────────────────

function RecordCard({
  record,
  fields,
  typeSlug,
  stateLabel,
  users,
}: {
  record: EntityInstance;
  fields: EntityField[];
  typeSlug: string;
  stateLabel?: string | null | undefined;
  users: OrgUser[];
}): React.ReactElement {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const divRef = useRef<HTMLDivElement>(null);

  const title = recordTitle(record, fields, t);
  const assigneeLabel = resolveAssigneeLabel(record.assignedTo, users, t);

  return (
    <div
      ref={divRef}
      className="kb-card"
      draggable={true}
      onDragStart={(e) => {
        e.stopPropagation();
        e.dataTransfer.setData("text/plain", record.id);
        e.dataTransfer.effectAllowed = "move";
        _activeDragType = "card";
        _activeDragId = record.id;
        requestAnimationFrame(() => {
          divRef.current?.classList.add("kb-card--ghost");
        });
      }}
      onDragEnd={() => {
        _activeDragType = null;
        _activeDragId = null;
        divRef.current?.classList.remove("kb-card--ghost");
      }}
      {...cardLinkProps(
        () => void navigate(`/records/${typeSlug}/${record.id}`),
      )}
      style={
        record.severity
          ? { borderLeft: `3px solid ${SEVERITY_COLOR[record.severity]}` }
          : undefined
      }
    >
      <OriginCornerBadge origin={record.origin} />

      <div
        className="kb-card-title"
        style={record.origin ? { paddingRight: "74px" } : undefined}
      >
        {title}
      </div>

      {stateLabel && (
        <div className="kb-card-meta">
          <span className="kb-card-meta-label">
            {t("workflowRecords.stateLabel")}
          </span>
          <span className="kb-card-meta-value">{stateLabel}</span>
        </div>
      )}

      <div className="kb-card-footer">
        <span className="kb-card-time">
          {t("workflowRecords.created", {
            time: relativeTime(record.createdAt),
          })}
        </span>
        <span className="kb-card-assignee" title={assigneeLabel}>
          {record.assignedTo ? (
            <span className="kb-card-avatar">
              {assigneeLabel.slice(0, 1).toUpperCase()}
            </span>
          ) : null}
          {assigneeLabel}
        </span>
      </div>
    </div>
  );
}

// ── Column ─────────────────────────────────────────────────────────────────────

type ColDropState = "idle" | "valid" | "blocked" | "reorder";

function KanbanColumn({
  state,
  records,
  fields,
  typeSlug,
  entityTypeId: _entityTypeId,
  workflowId: _workflowId,
  transitions,
  allRecords,
  onCardDrop,
  onColumnDrop,
  childTickets = [],
  users,
}: {
  state: WorkflowState | null;
  records: EntityInstance[];
  fields: EntityField[];
  typeSlug: string;
  entityTypeId: string;
  workflowId: string;
  transitions: Transition[];
  allRecords: EntityInstance[];
  onCardDrop: (recordId: string, toStateName: string) => void;
  onColumnDrop: (fromStateName: string, toStateName: string) => void;
  childTickets?: ChildTicket[];
  users: OrgUser[];
}): React.ReactElement {
  const { t } = useTranslation();
  const [dropState, setDropState] = useState<ColDropState>("idle");
  const enterCount = useRef(0);

  function resolveCardDropState(recordId: string | null): "valid" | "blocked" {
    if (!recordId || !state) return "blocked";
    const rec = allRecords.find((r) => r.id === recordId);
    if (!rec || rec.currentState === state.name) return "blocked";
    const ok = transitions.some(
      (t) => t.fromState === rec.currentState && t.toState === state.name,
    );
    return ok ? "valid" : "blocked";
  }

  function handleDragEnter(e: React.DragEvent): void {
    e.preventDefault();
    enterCount.current += 1;
    if (enterCount.current === 1) {
      if (_activeDragType === "column") {
        setDropState(
          _activeDragCol !== (state?.name ?? null) ? "reorder" : "idle",
        );
      } else {
        setDropState(resolveCardDropState(_activeDragId));
      }
    }
  }

  function handleDragLeave(): void {
    enterCount.current = Math.max(0, enterCount.current - 1);
    if (enterCount.current === 0) setDropState("idle");
  }

  function handleDragOver(e: React.DragEvent): void {
    e.preventDefault();
    if (_activeDragType === "column") {
      e.dataTransfer.dropEffect =
        _activeDragCol !== (state?.name ?? null) ? "move" : "none";
    } else {
      e.dataTransfer.dropEffect = dropState === "valid" ? "move" : "none";
    }
  }

  function handleDrop(e: React.DragEvent): void {
    e.preventDefault();
    enterCount.current = 0;
    setDropState("idle");

    if (_activeDragType === "column") {
      const fromCol = _activeDragCol;
      _activeDragType = null;
      _activeDragCol = null;
      if (fromCol && state && fromCol !== state.name) {
        onColumnDrop(fromCol, state.name);
      }
      return;
    }

    const recordId = e.dataTransfer.getData("text/plain") || _activeDragId;
    _activeDragId = null;
    _activeDragType = null;
    if (recordId && state && resolveCardDropState(recordId) === "valid") {
      onCardDrop(recordId, state.name);
    }
  }

  useEffect(() => {
    function onDragEnd(): void {
      enterCount.current = 0;
      setDropState("idle");
    }
    window.addEventListener("dragend", onDragEnd);
    return () => window.removeEventListener("dragend", onDragEnd);
  }, []);

  const accentColor = state?.color ?? "var(--accent-primary)";

  return (
    <div
      className={`kb-col kb-col--${dropState}`}
      style={
        state?.color
          ? {
              background: `color-mix(in srgb, ${state.color} 8%, var(--bg-secondary))`,
            }
          : undefined
      }
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      {/* Header — draggable for column reorder */}
      <div
        className="kb-col-header"
        draggable={state !== null}
        onDragStart={(e) => {
          if (!state) return;
          e.stopPropagation();
          e.dataTransfer.setData("application/x-col", state.name);
          e.dataTransfer.effectAllowed = "move";
          _activeDragType = "column";
          _activeDragCol = state.name;
        }}
        onDragEnd={() => {
          _activeDragType = null;
          _activeDragCol = null;
        }}
      >
        <div className="kb-col-header-left">
          <span
            className="kb-col-drag-handle"
            title={t("workflowRecords.dragToReorder")}
          >
            <svg width="10" height="14" viewBox="0 0 10 14" fill="none">
              <circle
                cx="3"
                cy="2.5"
                r="1.2"
                fill="currentColor"
                opacity=".5"
              />
              <circle
                cx="7"
                cy="2.5"
                r="1.2"
                fill="currentColor"
                opacity=".5"
              />
              <circle cx="3" cy="7" r="1.2" fill="currentColor" opacity=".5" />
              <circle cx="7" cy="7" r="1.2" fill="currentColor" opacity=".5" />
              <circle
                cx="3"
                cy="11.5"
                r="1.2"
                fill="currentColor"
                opacity=".5"
              />
              <circle
                cx="7"
                cy="11.5"
                r="1.2"
                fill="currentColor"
                opacity=".5"
              />
            </svg>
          </span>
          <span className="kb-col-dot" style={{ background: accentColor }} />
          <span className="kb-col-title">
            {state?.label ?? t("workflowRecords.unassigned")}
          </span>
        </div>
        <span className="kb-col-count">{records.length}</span>
      </div>

      {/* Cards */}
      <div className="kb-col-body">
        {records.map((rec) => (
          <RecordCard
            key={rec.id}
            record={rec}
            fields={fields}
            typeSlug={typeSlug}
            stateLabel={state?.label}
            users={users}
          />
        ))}

        {records.length === 0 &&
          dropState === "idle" &&
          childTickets.length === 0 && (
            <div className="kb-col-empty">{t("workflowRecords.noItems")}</div>
          )}

        {dropState === "valid" && (
          <div className="kb-drop-zone">
            {t("workflowRecords.dropToMoveHere")}
          </div>
        )}

        {dropState === "reorder" && (
          <div className="kb-reorder-zone">
            {t("workflowRecords.insertColumnHere")}
          </div>
        )}

        {/* Sub-tasks — rendered as full cards below parent cards */}
        {childTickets.length > 0 && (
          <div className="kb-subtasks">
            <div className="kb-subtasks-divider">
              <span className="kb-subtasks-label">
                {t("workflowRecords.subTasks", { count: childTickets.length })}
              </span>
            </div>
            {childTickets.map((ct) => (
              <ChildTicketCard
                key={ct.id}
                ticket={ct}
                typeSlug={typeSlug}
                users={users}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Main ───────────────────────────────────────────────────────────────────────

interface RecordsFilterState {
  dateField: "createdAt" | "updatedAt" | "";
  dateValue: string;
  assignedTo: string;
  origin: "" | "internal" | "external" | "redirected";
  severities: Set<Severity>;
  tagInput: string;
  tag: string;
  userSearch: string;
}

const DEFAULT_FILTERS: RecordsFilterState = {
  dateField: "",
  dateValue: "",
  assignedTo: "",
  origin: "",
  severities: new Set<Severity>(),
  tagInput: "",
  tag: "",
  userSearch: "",
};

export function WorkflowRecords(): React.ReactElement {
  const { t } = useTranslation();
  const { workflowSlug } = useParams<{ workflowSlug: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { getTypeById } = useEntityTypes();

  const activeFilter = searchParams.get("filter") ?? "all";

  const [workflowId, setWorkflowId] = useState<string>("");
  const [entityTypeId, setEntityTypeId] = useState<string>("");
  const [workflowName, setWorkflowName] = useState<string>("");
  const [workflowCreatedBy, setWorkflowCreatedBy] = useState<string | null>(
    null,
  );
  const [workflowAssignedTo, setWorkflowAssignedTo] = useState<string[]>([]);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [currentUserRoles, setCurrentUserRoles] = useState<string[]>([]);
  const [isUserRole, setIsUserRole] = useState(false);
  const [fields, setFields] = useState<EntityField[]>([]);
  const [records, setRecords] = useState<EntityInstance[]>([]);
  const [childTickets, setChildTickets] = useState<ChildTicket[]>([]);
  // docs/specs/ticket-severity-and-tags.md — filter changes only refetch the
  // ticket list (this flag), never the full-page `loading` state, so the
  // board/filter panel/inputs never unmount and lose focus mid-type.
  const [recordsRefreshing, setRecordsRefreshing] = useState(false);
  const [recordsTruncated, setRecordsTruncated] = useState(false);
  const [states, setStates] = useState<WorkflowState[]>([]);
  const [transitions, setTransitions] = useState<Transition[]>([]);
  // Drop targets only for transitions the viewer's roles allow (empty allowedRoles = anyone).
  // Conditions depend on the record and the actor, so those stay with the server.
  const permittedTransitions = useMemo(
    () => filterTransitionsByRoles(transitions, currentUserRoles),
    [transitions, currentUserRoles],
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [transitioning, setTransitioning] = useState(false);
  const [transError, setTransError] = useState<string | null>(null);

  const [users, setUsers] = useState<OrgUser[]>([]);
  const [viewMode, setViewMode] = useState<"board" | "list">(() =>
    typeof window !== "undefined" && window.innerWidth <= 640
      ? "list"
      : "board",
  );
  const [searchText, setSearchText] = useState("");
  const [searchExpanded, setSearchExpanded] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchWrapRef = useRef<HTMLDivElement>(null);
  // The records URL whose response is currently applied to `records` — set
  // only after a successful apply, so the list effect can skip re-requesting
  // exactly what is already shown and nothing else.
  const appliedRecordsUrlRef = useRef<string | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  // Filter panel redesign: accordion sections instead of one long stacked
  // list — each section collapses/expands independently, "Date" and
  // "Assigned to" (the two tallest sections) start collapsed so the panel
  // opens compact; the rest start open since their content is a single row
  // of chips.
  const [openFilterSections, setOpenFilterSections] = useState<Set<string>>(
    new Set(["source", "severity", "tag"]),
  );
  function toggleFilterSection(key: string): void {
    setOpenFilterSections((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }
  const [filters, setFilters] = useState<RecordsFilterState>(DEFAULT_FILTERS);
  const {
    dateField: filterDateField,
    dateValue: filterDateValue,
    assignedTo: filterAssignedTo,
    origin: filterOrigin,
    severities: filterSeverities,
    tagInput: filterTagInput,
    tag: filterTag,
    userSearch,
  } = filters;

  const debounceFilterTagUpdate = useDebouncedCallback<[string]>(
    (val: string) => {
      setFilters((prev) => ({ ...prev, tag: val.trim() }));
    },
    400,
  );

  function handleFilterTagInputChange(value: string): void {
    setFilters((prev) => ({ ...prev, tagInput: value }));
    debounceFilterTagUpdate(value);
  }
  const filterBtnRef = useRef<HTMLButtonElement>(null);
  const filterPanelRef = useRef<HTMLDivElement>(null);

  const [colOrder, setColOrder] = useState<string[]>([]);

  // A dropped card whose step needs a file (ADR-033): asked for in its own dialog.
  const [fileStep, setFileStep] = useState<{
    recordId: string;
    toStateName: string;
    transition: Transition;
  } | null>(null);
  const [pendingDrop, setPendingDrop] = useState<{
    recordId: string;
    toStateName: string;
    transition: Transition;
  } | null>(null);

  useEffect(() => {
    void userManager.getUser().then((u) => {
      if (!u) return;
      setCurrentUserId(u.profile.sub);
      const roles = rolesFromProfile(u.profile);
      setCurrentUserRoles(roles);
      setIsUserRole(!roles.includes("admin") && !roles.includes("agent"));
    });
  }, []);

  // Workflow shell — resolves the slug, loads workflow/states/fields/users and initial records.
  // Runs once per workflowSlug change; NOT re-run on filter changes, so the
  // full-page loading state (and therefore the whole board/filter panel)
  // never unmounts just because a filter was toggled or typed into.
  useEffect(() => {
    if (!workflowSlug) return;
    let cancelled = false;
    const isCancelled = (): boolean => cancelled;
    setLoading(true);
    setError(null);
    appliedRecordsUrlRef.current = null;

    // Resolve slug → id via the dedicated, ownership-unfiltered lookup — the
    // ownership-filtered list/summary endpoints only include workflows the
    // caller administers, which would 404 a plain ticket assignee here.
    fetchWithAuth(`${API_URL}/workflows/slugs`)
      .then(async (listRes) => {
        if (isCancelled()) return;
        const all =
          (
            listRes as {
              data?: Array<{ id: string; name: string }>;
            }
          ).data ?? [];

        const matched = all.find(
          (w) => toWorkflowSlug(w.name) === workflowSlug,
        );
        if (!matched)
          throw new Error(
            t("workflowRecords.workflowNotFound", { slug: workflowSlug }),
          );

        // Fetch full workflow detail (states + transitions)
        const wfRes = await fetchWithAuth(`${API_URL}/workflows/${matched.id}`);
        if (isCancelled()) return;
        const wf = (
          wfRes as {
            data: {
              id: string;
              name: string;
              entityTypeId: string;
              createdBy: string | null;
              assignedTo: string[] | null;
              states: WorkflowState[];
              transitions: Transition[];
            };
          }
        ).data;

        let userSub = currentUserId;
        let isUser = isUserRole;
        if (!userSub) {
          try {
            const u = await userManager.getUser();
            if (u) {
              userSub = u.profile.sub;
              const roles = rolesFromProfile(u.profile);
              isUser = !roles.includes("admin") && !roles.includes("agent");
            }
          } catch {
            // ignore
          }
        }

        const { url: recordUrl, useMyTickets } = buildRecordsRequest({
          entityTypeId: wf.entityTypeId,
          workflowId: wf.id,
          workflowCreatedBy: wf.createdBy,
          workflowAssignedTo: (wf.assignedTo as string[] | null) ?? [],
          userSub,
          isUserRole: isUser,
          filterSeverities,
          filterTag,
          filterOrigin,
          filterUnassigned: filterAssignedTo === "__unassigned__",
        });

        // Concurrently fetch fields, deduplicated users, and initial ticket records.
        // The records request settles instead of rejecting, so its failure can't
        // reject the entire Promise.all and crash the workflow shell into the
        // full-page error state.
        const [fieldsRes, usersData, recResult] = await Promise.all([
          fetchWithAuth(`${API_URL}/entity-types/${wf.entityTypeId}/fields`),
          // The page still works without the user list (assignee names), so a
          // /users failure must not reject the whole shell load.
          fetchUsersShared().catch((): TenantUser[] => []),
          loadRecords(recordUrl, useMyTickets).then(
            (loaded) => ({ ok: true as const, loaded }),
            () => ({ ok: false as const }),
          ),
        ]);

        if (isCancelled()) return;

        const loadedStates = wf.states as WorkflowState[];
        const loadedTransitions = wf.transitions as Transition[];
        setStates(loadedStates);
        setTransitions(loadedTransitions);
        setColOrder((prev) => {
          if (prev.length === 0) return loadedStates.map((s) => s.name);
          const kept = prev.filter((n) =>
            loadedStates.some((s) => s.name === n),
          );
          const added = loadedStates
            .filter((s) => !prev.includes(s.name))
            .map((s) => s.name);
          return [...kept, ...added];
        });

        // isSystem means protected, not hidden (docs/specs/mandatory-ticket-fields.md R2):
        // the helpdesk ticket's title is a system field, and title search needs it.
        setFields((fieldsRes as { data: EntityField[] }).data);
        setUsers(usersData);

        if (recResult.ok) {
          setRecords(recResult.loaded.records);
          setChildTickets(recResult.loaded.childTickets);
          setRecordsTruncated(recResult.loaded.truncated);
          appliedRecordsUrlRef.current = recordUrl;
        } else {
          // Left unmarked so the list effect retries this URL (and surfaces
          // the error if that fails too) instead of presenting a failed load
          // as an empty board.
          setRecords([]);
          setChildTickets([]);
          setRecordsTruncated(false);
        }

        setWorkflowId(wf.id);
        setWorkflowName(wf.name);
        setEntityTypeId(wf.entityTypeId);
        setWorkflowCreatedBy(wf.createdBy);
        setWorkflowAssignedTo((wf.assignedTo as string[] | null) ?? []);
      })
      .catch((err: unknown) => {
        if (!isCancelled())
          setError(
            err instanceof Error
              ? err.message
              : t("workflowRecords.failedToLoad"),
          );
      })
      .finally(() => {
        if (!isCancelled()) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [workflowSlug]);

  // Ticket list — re-fetches on its own whenever the workflow shell above
  // resolves OR any filter changes, using recordsRefreshing (a subtle,
  // non-blocking indicator) instead of the full-page `loading` state, so
  // typing in the tag filter or toggling a chip never remounts the page or
  // drops input focus.
  useEffect(() => {
    if (!workflowId || !entityTypeId) return;

    const { url, useMyTickets } = buildRecordsRequest({
      entityTypeId,
      workflowId,
      workflowCreatedBy,
      workflowAssignedTo,
      userSub: currentUserId,
      isUserRole,
      filterSeverities,
      filterTag,
      filterOrigin,
      filterUnassigned: filterAssignedTo === "__unassigned__",
    });

    // `records` already holds this URL's data (from the shell or an earlier
    // run), so skip the duplicate request. A run cancelled on its way to a
    // different URL (A → B → A before B resolves) skips its own finally, so
    // clear the indicator here or it stays on.
    if (appliedRecordsUrlRef.current === url) {
      setRecordsRefreshing(false);
      return;
    }

    setRecordsRefreshing(true);
    let cancelled = false;
    loadRecords(url, useMyTickets)
      .then((loaded) => {
        if (cancelled) return;
        setRecords(loaded.records);
        setChildTickets(loaded.childTickets);
        setRecordsTruncated(loaded.truncated);
        // Marked only once applied: if a dependency change keeps the URL but
        // cancels this request, the next run must still fetch it.
        appliedRecordsUrlRef.current = url;
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        appliedRecordsUrlRef.current = null;
        setError(
          err instanceof Error
            ? err.message
            : t("workflowRecords.failedToLoad"),
        );
      })
      .finally(() => {
        if (!cancelled) setRecordsRefreshing(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    workflowId,
    entityTypeId,
    isUserRole,
    currentUserId,
    workflowCreatedBy,
    workflowAssignedTo,
    filterSeverities,
    filterTag,
    filterOrigin,
    filterAssignedTo,
  ]);

  useEffect(() => {
    if (!searchExpanded) return;
    function onClickOutside(e: MouseEvent): void {
      if (
        searchWrapRef.current &&
        !searchWrapRef.current.contains(e.target as Node)
      ) {
        if (!searchText) setSearchExpanded(false);
      }
    }
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, [searchExpanded, searchText]);

  useEffect(() => {
    if (!filterOpen) return;
    function onClickOutside(e: MouseEvent): void {
      if (
        filterPanelRef.current &&
        !filterPanelRef.current.contains(e.target as Node) &&
        filterBtnRef.current &&
        !filterBtnRef.current.contains(e.target as Node)
      ) {
        setFilterOpen(false);
      }
    }
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, [filterOpen]);

  const entityType = entityTypeId ? getTypeById(entityTypeId) : undefined;
  const typeSlug = entityType
    ? toTypeSlug(entityType.plural || entityType.name)
    : "";

  const showSettings =
    currentUserId !== null &&
    (currentUserRoles.includes("admin") ||
      (workflowAssignedTo.length > 0 &&
        workflowAssignedTo.includes(currentUserId)));

  const orderedStates: WorkflowState[] = colOrder
    .map((name) => states.find((s) => s.name === name))
    .filter(Boolean) as WorkflowState[];

  // Derive title field name once
  const titleFieldName =
    fields.find(
      (f) => f.name === "subject" || f.name === "title" || f.name === "name",
    )?.name ?? null;

  // Apply search + filters
  const activeFilterCount = [
    filterDateField !== "" && filterDateValue !== "",
    filterAssignedTo !== "",
    filterOrigin !== "",
    filterSeverities.size > 0,
    filterTag !== "",
  ].filter(Boolean).length;

  // For general users: apply the chip filter from Records page URL param
  const chipFilteredRecords =
    isUserRole && activeFilter !== "all" && activeFilter !== "subtasks"
      ? records // my-tickets already returns only accessible records; chip filter is handled server-side by access reason — keep all for now, chip is visual on Records page only
      : records;

  const filteredRecords = chipFilteredRecords.filter((rec) => {
    if (searchText.trim()) {
      const title = titleFieldName
        ? String(rec.fields[titleFieldName] ?? "")
        : rec.id;
      if (!title.toLowerCase().includes(searchText.toLowerCase())) return false;
    }
    if (filterAssignedTo) {
      if (filterAssignedTo === "__unassigned__") {
        if (rec.assignedTo) return false;
      } else if (rec.assignedTo !== filterAssignedTo) {
        return false;
      }
    }
    if (filterDateField && filterDateValue) {
      const recDate = new Date(rec[filterDateField]);
      // Midnight local time: the bare YYYY-MM-DD would be midnight UTC, the day before west of UTC.
      const filterDate = new Date(`${filterDateValue}T00:00:00`);
      if (
        recDate.getFullYear() !== filterDate.getFullYear() ||
        recDate.getMonth() !== filterDate.getMonth() ||
        recDate.getDate() !== filterDate.getDate()
      )
        return false;
    }
    // Severity/tag/origin (Source) are all applied server-side now — see
    // the fetch effect above — so no client-side filter for them here.
    return true;
  });

  const grouped: Record<string, EntityInstance[]> = {};
  const unassigned: EntityInstance[] = [];
  for (const rec of filteredRecords) {
    if (rec.currentState && states.some((s) => s.name === rec.currentState)) {
      (grouped[rec.currentState] ??= []).push(rec);
    } else {
      unassigned.push(rec);
    }
  }

  // Group child tickets by their parent's current state for sub-tasks sections
  const childByState: Record<string, ChildTicket[]> = {};
  for (const ct of childTickets) {
    if (ct.parentCurrentState) {
      (childByState[ct.parentCurrentState] ??= []).push(ct);
    }
  }

  const columns: Array<{
    state: WorkflowState | null;
    recs: EntityInstance[];
    children: ChildTicket[];
  }> = [
    ...(unassigned.length > 0
      ? [{ state: null, recs: unassigned, children: [] }]
      : []),
    ...orderedStates.map((s) => ({
      state: s,
      recs: grouped[s.name] ?? [],
      children: childByState[s.name] ?? [],
    })),
  ];

  const handleColumnReorder = useCallback(
    (fromName: string, toName: string): void => {
      setColOrder((prev) => {
        const arr = [...prev];
        const fromIdx = arr.indexOf(fromName);
        const toIdx = arr.indexOf(toName);
        if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return prev;
        arr.splice(fromIdx, 1);
        const newToIdx = arr.indexOf(toName);
        arr.splice(newToIdx, 0, fromName);
        return arr;
      });
    },
    [],
  );

  const executeTransitionDrop = useCallback(
    async (
      recordId: string,
      toStateName: string,
      transition: Transition,
      comment: string,
      fieldUpdates: Record<string, unknown>,
    ): Promise<void> => {
      const rec = records.find((r) => r.id === recordId);
      if (!rec) return;

      setTransitioning(true);
      setTransError(null);

      setRecords((prev) =>
        prev.map((r) =>
          r.id === recordId
            ? {
                ...r,
                currentState: toStateName,
                fields: { ...r.fields, ...fieldUpdates },
              }
            : r,
        ),
      );

      // The fields are saved before the move. If only the move is refused, they stay changed.
      let savedFields = rec.fields;
      try {
        if (Object.keys(fieldUpdates).length > 0) {
          await fetchWithAuth(`${API_URL}/entities/${recordId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ fields: fieldUpdates }),
          });
          savedFields = { ...rec.fields, ...fieldUpdates };
        }
        await fetchWithAuth(`${API_URL}/entities/${recordId}/transitions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            transitionId: transition.id,
            ...(comment.trim() ? { comment: comment.trim() } : {}),
          }),
        });
      } catch (err) {
        setRecords((prev) =>
          prev.map((r) =>
            r.id === recordId
              ? { ...r, currentState: rec.currentState, fields: savedFields }
              : r,
          ),
        );
        setTransError(
          err instanceof Error
            ? err.message
            : t("workflowRecords.transitionFailed"),
        );
      } finally {
        setTransitioning(false);
      }
    },
    [records],
  );

  const handleCardDrop = useCallback(
    (recordId: string, toStateName: string): void => {
      const rec = records.find((r) => r.id === recordId);
      if (!rec || rec.currentState === toStateName) return;

      const transition = permittedTransitions.find(
        (t) => t.fromState === rec.currentState && t.toState === toStateName,
      );
      if (!transition) return;

      // A step that needs a file or a table is taken on the record page, where the file picker and the
      // "What to do next" answer are; the small move dialog here cannot attach a file to the record.
      if (needsRecordPage(transition.requiresFields, fields)) {
        // A file step opens its own dialog; a line-items table still needs the record page's editor.
        const needsTable = transition.requiresFields.some(
          (name) =>
            fields.find((f) => f.name === name)?.fieldType === "line_items",
        );
        if (needsTable) {
          setTransError(t("nextSteps.boardNeedsRecord"));
          return;
        }
        setTransError(null);
        setFileStep({ recordId, toStateName, transition });
        return;
      }

      const missingFields = transition.requiresFields.filter((name) => {
        const v = rec.fields[name];
        return v === null || v === undefined || v === "";
      });
      const needsModal = transition.requiresComment || missingFields.length > 0;

      if (needsModal) {
        setPendingDrop({ recordId, toStateName, transition });
        return;
      }

      void executeTransitionDrop(recordId, toStateName, transition, "", {});
    },
    [records, permittedTransitions, executeTransitionDrop, fields, t],
  );

  // Each callback names its own step: a slow earlier drop must not close or rewrite a later one.
  function patchRecord(
    recordId: string,
    patch: (r: EntityInstance) => EntityInstance,
  ): void {
    setRecords((prev) => prev.map((r) => (r.id === recordId ? patch(r) : r)));
  }

  function closeFileStep(step: NonNullable<typeof fileStep>): void {
    setFileStep((current) => (current === step ? null : current));
  }

  function handleModalConfirm(
    comment: string,
    fieldUpdates: Record<string, unknown>,
  ): void {
    if (!pendingDrop) return;
    const { recordId, toStateName, transition } = pendingDrop;
    setPendingDrop(null);
    void executeTransitionDrop(
      recordId,
      toStateName,
      transition,
      comment,
      fieldUpdates,
    );
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  if (loading) {
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: "100%",
          height: "100%",
          minHeight: "60vh",
        }}
      >
        <div className="spinner" />
      </div>
    );
  }
  if (error) {
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: "100%",
          height: "100%",
          minHeight: "60vh",
        }}
      >
        <div
          className="kb-error"
          style={{
            background: "var(--danger-light)",
            color: "var(--danger)",
            border: "1px solid hsla(350,80%,60%,.25)",
            borderRadius: "var(--radius-sm)",
            padding: "12px 16px",
            fontSize: "13px",
          }}
        >
          {error}
        </div>
      </div>
    );
  }

  const pendingRecord = pendingDrop
    ? records.find((r) => r.id === pendingDrop.recordId)
    : null;
  const pendingToState = pendingDrop
    ? states.find((s) => s.name === pendingDrop.toStateName)
    : null;

  const displayName = entityType?.plural ?? humanizeWorkflowName(workflowName);
  const displayIcon = isRenderableIcon(entityType?.icon)
    ? entityType?.icon
    : null;

  return (
    <div className="kb-page">
      {/* Transition modal */}
      {fileStep && (
        <BoardStepDialog
          key={`${fileStep.recordId}:${fileStep.transition.id}`}
          recordId={fileStep.recordId}
          transitionId={fileStep.transition.id}
          fieldDefs={fields.map((f) => ({ ...f, isRequired: true }))}
          moduleSlug={typeSlug || "unknown"}
          onSaved={(values) =>
            patchRecord(fileStep.recordId, (r) => ({
              ...r,
              fields: { ...r.fields, ...values },
            }))
          }
          onTaken={() => {
            patchRecord(fileStep.recordId, (r) => ({
              ...r,
              currentState: fileStep.toStateName,
            }));
            closeFileStep(fileStep);
          }}
          onClose={() => closeFileStep(fileStep)}
          onMessage={setTransError}
        />
      )}
      <TransitionModal
        // A new dialog per move: its comment and field values belong to one card and one step.
        key={
          pendingDrop
            ? `${pendingDrop.recordId}:${pendingDrop.transition.id}`
            : "none"
        }
        open={pendingDrop !== null && pendingRecord !== null}
        record={pendingRecord ?? { fields: {} }}
        transition={
          pendingDrop?.transition ?? {
            requiresComment: false,
            requiresFields: [],
          }
        }
        toStateLabel={pendingToState?.label ?? pendingDrop?.toStateName ?? ""}
        allFields={fields}
        onConfirm={handleModalConfirm}
        onCancel={() => setPendingDrop(null)}
      />

      {/* Top bar */}
      <div className="kb-topbar">
        <div className="kb-topbar-left">
          <button
            type="button"
            className="kb-back-btn"
            onClick={() => void navigate(-1)}
            title={t("workflowRecords.goBack")}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <path
                d="M10 13L5 8l5-5"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          <h1 className="kb-heading">
            {displayIcon && (
              <span className="kb-heading-icon">{displayIcon}</span>
            )}
            {displayName}
          </h1>
          <span className="kb-record-count">
            {activeFilterCount > 0 && filteredRecords.length !== records.length
              ? `${filteredRecords.length} / ${records.length}`
              : records.length}
          </span>
        </div>

        {/* Right-aligned toolbar */}
        <div className="kb-topbar-right">
          <div
            className="kb-view-toggle"
            role="group"
            aria-label={t("records.viewMode", { defaultValue: "View mode" })}
          >
            <button
              type="button"
              className={`kb-view-toggle-btn ${viewMode === "board" ? "kb-view-toggle-btn--active" : ""}`}
              aria-pressed={viewMode === "board"}
              onClick={() => setViewMode("board")}
            >
              {t("records.viewBoard", { defaultValue: "Board" })}
            </button>
            <button
              type="button"
              className={`kb-view-toggle-btn ${viewMode === "list" ? "kb-view-toggle-btn--active" : ""}`}
              aria-pressed={viewMode === "list"}
              onClick={() => setViewMode("list")}
            >
              {t("records.viewList", { defaultValue: "List" })}
            </button>
          </div>

          {transitioning && (
            <span className="kb-status-pill kb-status-pill--saving">
              <span className="kb-status-dot" />
              {t("workflowRecords.saving")}
            </span>
          )}
          {transError && (
            <span
              className="kb-status-pill kb-status-pill--error"
              onClick={() => setTransError(null)}
              style={{ cursor: "pointer" }}
            >
              ⚠ {transError}
            </span>
          )}

          {/* Collapsible search */}
          <div
            ref={searchWrapRef}
            className={`kb-search-wrap ${searchExpanded ? "kb-search-wrap-open" : ""}`}
          >
            <button
              type="button"
              className="kb-search-icon-btn"
              onClick={() => {
                setSearchExpanded(true);
                setTimeout(() => searchInputRef.current?.focus(), 50);
              }}
              title={t("workflowRecords.search")}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="11" cy="11" r="8" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
            </button>
            {searchExpanded && (
              <>
                <input
                  ref={searchInputRef}
                  className="kb-search"
                  placeholder={t("workflowRecords.searchByTitle")}
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                />
                {searchText && (
                  <button
                    type="button"
                    className="kb-search-clear"
                    onClick={() => setSearchText("")}
                  >
                    ×
                  </button>
                )}
              </>
            )}
          </div>

          {/* Filter */}
          <div style={{ position: "relative" }}>
            <button
              ref={filterBtnRef}
              type="button"
              className={`kb-circ-btn ${filterOpen ? "kb-circ-btn-open" : ""} ${activeFilterCount > 0 ? "kb-circ-btn-active" : ""}`}
              onClick={() => setFilterOpen((v) => !v)}
              title={t("workflowRecords.filters")}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
              </svg>
              {activeFilterCount > 0 && (
                <span className="kb-circ-badge">{activeFilterCount}</span>
              )}
            </button>

            {filterOpen && (
              <div ref={filterPanelRef} className="kb-filter-panel">
                <div className="kb-filter-panel-header">
                  <span className="kb-filter-panel-title">
                    {t("workflowRecords.filters")}
                  </span>
                  {activeFilterCount > 0 && (
                    <button
                      type="button"
                      className="kb-filter-clear-all"
                      onClick={() => {
                        debounceFilterTagUpdate.cancel();
                        setFilters(DEFAULT_FILTERS);
                      }}
                    >
                      {t("workflowRecords.clearAll")}
                    </button>
                  )}
                </div>

                <div className="kb-filter-panel-body">
                  {/* Date filter */}
                  <div className="kb-filter-section">
                    <button
                      type="button"
                      className="kb-filter-section-toggle"
                      onClick={() => toggleFilterSection("date")}
                    >
                      <span className="kb-filter-section-label">
                        {t("workflowRecords.date")}
                        {filterDateField && filterDateValue && (
                          <span className="kb-filter-section-count">1</span>
                        )}
                      </span>
                      <svg
                        className={`kb-filter-chevron ${openFilterSections.has("date") ? "kb-filter-chevron-open" : ""}`}
                        width="12"
                        height="12"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <polyline points="6 9 12 15 18 9" />
                      </svg>
                    </button>
                    {openFilterSections.has("date") && (
                      <div className="kb-filter-section-body">
                        <select
                          className="kb-filter-select"
                          value={filterDateField}
                          onChange={(e) => {
                            setFilters((prev) => ({
                              ...prev,
                              dateField: e.target.value as
                                | "createdAt"
                                | "updatedAt"
                                | "",
                              dateValue: "",
                            }));
                          }}
                        >
                          <option value="">
                            {t("workflowRecords.selectField")}
                          </option>
                          <option value="createdAt">
                            {t("workflowRecords.createdAt")}
                          </option>
                          <option value="updatedAt">
                            {t("workflowRecords.lastUpdated")}
                          </option>
                        </select>
                        {filterDateField && (
                          <input
                            type="date"
                            className="kb-filter-date-input"
                            value={filterDateValue}
                            onChange={(e) =>
                              setFilters((prev) => ({
                                ...prev,
                                dateValue: e.target.value,
                              }))
                            }
                            style={{ marginTop: "8px" }}
                          />
                        )}
                      </div>
                    )}
                  </div>

                  {/* Source filter — docs/specs/third-party-api-origin-tagging.md */}
                  <div className="kb-filter-section">
                    <button
                      type="button"
                      className="kb-filter-section-toggle"
                      onClick={() => toggleFilterSection("source")}
                    >
                      <span className="kb-filter-section-label">
                        {t("workflowRecords.source")}
                        {filterOrigin && (
                          <span className="kb-filter-section-count">1</span>
                        )}
                      </span>
                      <svg
                        className={`kb-filter-chevron ${openFilterSections.has("source") ? "kb-filter-chevron-open" : ""}`}
                        width="12"
                        height="12"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <polyline points="6 9 12 15 18 9" />
                      </svg>
                    </button>
                    {openFilterSections.has("source") && (
                      <div className="kb-filter-section-body">
                        <div className="kb-filter-origin-options">
                          {[
                            {
                              key: "" as const,
                              label: t("workflowRecords.any"),
                              color: null,
                            },
                            {
                              key: "internal" as const,
                              label: t("workflowRecords.internal"),
                              color: null,
                            },
                            {
                              key: "external" as const,
                              label: LABEL_BY_MECHANISM.api,
                              color: COLOR_BY_MECHANISM.api,
                            },
                            {
                              key: "redirected" as const,
                              label: LABEL_BY_MECHANISM.handoff,
                              color: COLOR_BY_MECHANISM.handoff,
                            },
                          ].map((opt) => (
                            <button
                              key={opt.key}
                              type="button"
                              className={`kb-filter-origin-chip ${filterOrigin === opt.key ? "kb-filter-origin-chip-active" : ""}`}
                              onClick={() =>
                                setFilters((prev) => ({
                                  ...prev,
                                  origin: opt.key,
                                }))
                              }
                              style={
                                opt.color && filterOrigin === opt.key
                                  ? {
                                      background: opt.color,
                                      borderColor: opt.color,
                                      color: "hsl(0, 0%, 100%)",
                                    }
                                  : undefined
                              }
                            >
                              {opt.color && (
                                <span
                                  className="kb-filter-origin-dot"
                                  style={{
                                    background:
                                      filterOrigin === opt.key
                                        ? "hsl(0, 0%, 100%)"
                                        : opt.color,
                                  }}
                                />
                              )}
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Severity filter — docs/specs/ticket-severity-and-tags.md R6 */}
                  <div className="kb-filter-section">
                    <button
                      type="button"
                      className="kb-filter-section-toggle"
                      onClick={() => toggleFilterSection("severity")}
                    >
                      <span className="kb-filter-section-label">
                        {t("workflowRecords.severity")}
                        {filterSeverities.size > 0 && (
                          <span className="kb-filter-section-count">
                            {filterSeverities.size}
                          </span>
                        )}
                      </span>
                      <svg
                        className={`kb-filter-chevron ${openFilterSections.has("severity") ? "kb-filter-chevron-open" : ""}`}
                        width="12"
                        height="12"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <polyline points="6 9 12 15 18 9" />
                      </svg>
                    </button>
                    {openFilterSections.has("severity") && (
                      <div className="kb-filter-section-body">
                        <div className="kb-filter-origin-options">
                          {SEVERITY_LEVELS.map((level) => {
                            const active = filterSeverities.has(level);
                            const color = SEVERITY_COLOR[level];
                            return (
                              <button
                                key={level}
                                type="button"
                                className={`kb-filter-origin-chip ${active ? "kb-filter-origin-chip-active" : ""}`}
                                onClick={() =>
                                  setFilters((prev) => {
                                    const next = new Set(prev.severities);
                                    if (next.has(level)) next.delete(level);
                                    else next.add(level);
                                    return { ...prev, severities: next };
                                  })
                                }
                                style={
                                  active
                                    ? {
                                        background: color,
                                        borderColor: color,
                                        color: "hsl(0, 0%, 100%)",
                                      }
                                    : undefined
                                }
                              >
                                <span
                                  className="kb-filter-origin-dot"
                                  style={{
                                    background: active
                                      ? "hsl(0, 0%, 100%)"
                                      : color,
                                  }}
                                />
                                {SEVERITY_LABEL[level]}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Tag filter — docs/specs/ticket-severity-and-tags.md R6 */}
                  <div className="kb-filter-section">
                    <button
                      type="button"
                      className="kb-filter-section-toggle"
                      onClick={() => toggleFilterSection("tag")}
                    >
                      <span className="kb-filter-section-label">
                        {t("workflowRecords.tag")}
                        {filterTag && (
                          <span className="kb-filter-section-count">1</span>
                        )}
                      </span>
                      <svg
                        className={`kb-filter-chevron ${openFilterSections.has("tag") ? "kb-filter-chevron-open" : ""}`}
                        width="12"
                        height="12"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <polyline points="6 9 12 15 18 9" />
                      </svg>
                    </button>
                    {openFilterSections.has("tag") && (
                      <div className="kb-filter-section-body">
                        <input
                          type="text"
                          className="kb-filter-select"
                          placeholder={t("workflowRecords.searchTags")}
                          value={filterTagInput}
                          onChange={(e) =>
                            handleFilterTagInputChange(e.target.value)
                          }
                        />
                      </div>
                    )}
                  </div>

                  {/* Assigned to filter */}
                  <div className="kb-filter-section">
                    <button
                      type="button"
                      className="kb-filter-section-toggle"
                      onClick={() => toggleFilterSection("assignedTo")}
                    >
                      <span className="kb-filter-section-label">
                        {t("workflowRecords.assignedTo")}
                        {filterAssignedTo && (
                          <span className="kb-filter-section-count">1</span>
                        )}
                      </span>
                      <svg
                        className={`kb-filter-chevron ${openFilterSections.has("assignedTo") ? "kb-filter-chevron-open" : ""}`}
                        width="12"
                        height="12"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <polyline points="6 9 12 15 18 9" />
                      </svg>
                    </button>
                    {openFilterSections.has("assignedTo") && (
                      <div className="kb-filter-section-body">
                        <div className="kb-filter-user-search-wrap">
                          <svg
                            width="12"
                            height="12"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          >
                            <circle cx="11" cy="11" r="8" />
                            <line x1="21" y1="21" x2="16.65" y2="16.65" />
                          </svg>
                          <input
                            className="kb-filter-user-search"
                            placeholder={t("workflowRecords.searchNameOrEmail")}
                            value={userSearch}
                            onChange={(e) =>
                              setFilters((prev) => ({
                                ...prev,
                                userSearch: e.target.value,
                              }))
                            }
                          />
                        </div>
                        <div className="kb-filter-assignee-list">
                          {!userSearch && (
                            <>
                              <button
                                type="button"
                                className={`kb-filter-assignee-item ${filterAssignedTo === "" ? "kb-filter-assignee-active" : ""}`}
                                onClick={() =>
                                  setFilters((prev) => ({
                                    ...prev,
                                    assignedTo: "",
                                  }))
                                }
                              >
                                <span className="kb-filter-assignee-avatar kb-filter-assignee-avatar-all">
                                  A
                                </span>
                                <span>{t("workflowRecords.anyone")}</span>
                                {filterAssignedTo === "" && (
                                  <svg
                                    className="kb-filter-check"
                                    width="12"
                                    height="12"
                                    viewBox="0 0 24 24"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="2.5"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                  >
                                    <polyline points="20 6 9 17 4 12" />
                                  </svg>
                                )}
                              </button>
                              <button
                                type="button"
                                className={`kb-filter-assignee-item ${filterAssignedTo === "__unassigned__" ? "kb-filter-assignee-active" : ""}`}
                                onClick={() =>
                                  setFilters((prev) => ({
                                    ...prev,
                                    assignedTo:
                                      prev.assignedTo === "__unassigned__"
                                        ? ""
                                        : "__unassigned__",
                                  }))
                                }
                              >
                                <span className="kb-filter-assignee-avatar kb-filter-assignee-avatar-none">
                                  ?
                                </span>
                                <span>{t("workflowRecords.unassigned")}</span>
                                {filterAssignedTo === "__unassigned__" && (
                                  <svg
                                    className="kb-filter-check"
                                    width="12"
                                    height="12"
                                    viewBox="0 0 24 24"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="2.5"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                  >
                                    <polyline points="20 6 9 17 4 12" />
                                  </svg>
                                )}
                              </button>
                            </>
                          )}
                          {users
                            .filter((u) => {
                              if (!userSearch) return true;
                              const q = userSearch.toLowerCase();
                              return (
                                (u.displayName ?? "")
                                  .toLowerCase()
                                  .includes(q) ||
                                (u.email ?? "").toLowerCase().includes(q)
                              );
                            })
                            .map((u) => (
                              <button
                                key={u.userId}
                                type="button"
                                className={`kb-filter-assignee-item ${filterAssignedTo === u.userId ? "kb-filter-assignee-active" : ""}`}
                                onClick={() =>
                                  setFilters((prev) => ({
                                    ...prev,
                                    assignedTo:
                                      prev.assignedTo === u.userId
                                        ? ""
                                        : u.userId,
                                  }))
                                }
                              >
                                <span className="kb-filter-assignee-avatar">
                                  {(
                                    u.displayName ??
                                    u.email ??
                                    t("workflowRecords.unknown")
                                  )
                                    .slice(0, 1)
                                    .toUpperCase()}
                                </span>
                                <span className="kb-filter-assignee-name">
                                  {u.displayName ??
                                    u.email ??
                                    t("workflowRecords.unknown")}
                                </span>
                                {filterAssignedTo === u.userId && (
                                  <svg
                                    className="kb-filter-check"
                                    width="12"
                                    height="12"
                                    viewBox="0 0 24 24"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="2.5"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                  >
                                    <polyline points="20 6 9 17 4 12" />
                                  </svg>
                                )}
                              </button>
                            ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Settings */}
          {showSettings && workflowSlug && (
            <Link
              to={`/workflows/${workflowSlug}`}
              className="kb-circ-btn"
              title={t("workflowRecords.workflowSettings")}
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z" />
              </svg>
            </Link>
          )}

          {/* New record. No `returnTo` -- record-create.tsx's own default
              (navigate to the new ticket's detail page) is what an ordinary
              in-app creation from this list should do; `returnTo` exists for
              flows that need to land somewhere specific afterward (e.g. the
              hosted handoff flow), not for this button (2026-09-22 fix --
              was unconditionally routing every creation back to this list
              instead of the new ticket). */}
          {entityTypeId && (
            <Link
              to={`/records/${typeSlug || entityTypeId}/new`}
              state={{
                workflowId,
                entityTypeId,
              }}
              className="kb-circ-btn kb-circ-btn-primary"
              title={t("workflowRecords.newRecord", {
                name:
                  entityType?.name ?? t("workflowRecords.defaultRecordName"),
              })}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <line x1="12" y1="5" x2="12" y2="19" />
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
            </Link>
          )}
        </div>
      </div>

      <div className="kb-divider" />

      {/* Board / List */}
      {records.length === 0 && states.length === 0 ? (
        <div className="kb-empty-state">
          <div className="kb-empty-icon">📋</div>
          <p className="kb-empty-title">
            {t("workflowRecords.emptyTitle", {
              name: displayName.toLowerCase(),
            })}
          </p>
          {(typeSlug || entityTypeId) && (
            <Link
              to={`/records/${typeSlug || entityTypeId}/new`}
              state={{
                workflowId,
                entityTypeId,
              }}
              className="kb-new-btn"
            >
              {t("workflowRecords.createFirst")}
            </Link>
          )}
        </div>
      ) : viewMode === "list" ? (
        <div className="kb-list-scroll">
          {recordsTruncated && (
            <div className="kb-truncated-notice" role="note">
              {t("workflowRecords.truncatedNotice", { count: records.length })}
            </div>
          )}
          {recordsRefreshing && (
            <div className="kb-records-refreshing-pill">
              {t("workflowRecords.updating")}
            </div>
          )}
          <div
            className={`kb-list-view ${recordsRefreshing ? "kb-board--refreshing" : ""}`}
          >
            {columns.every(
              (col) => col.recs.length === 0 && col.children.length === 0,
            ) ? (
              <div className="kb-col-empty">{t("workflowRecords.noItems")}</div>
            ) : (
              columns
                .filter((col) => col.recs.length > 0 || col.children.length > 0)
                .map(({ state, recs, children }) => {
                  const accentColor = state?.color ?? "var(--accent-primary)";
                  const groupLabel =
                    state?.label ?? t("workflowRecords.unassigned");
                  return (
                    <section
                      key={state?.name ?? "__unassigned__"}
                      className="kb-list-group"
                    >
                      <div className="kb-list-group-header">
                        <div className="kb-col-header-left">
                          <span
                            className="kb-col-dot"
                            style={{ background: accentColor }}
                          />
                          <span className="kb-col-title">{groupLabel}</span>
                        </div>
                        <span className="kb-col-count">
                          {recs.length + children.length}
                        </span>
                      </div>
                      <div className="kb-list-group-rows">
                        {recs.map((rec) => {
                          const title = recordTitle(rec, fields, t);
                          const assigneeLabel = resolveAssigneeLabel(
                            rec.assignedTo,
                            users,
                            t,
                          );
                          return (
                            <div
                              key={rec.id}
                              className="kb-list-row"
                              {...cardLinkProps(
                                () =>
                                  void navigate(
                                    `/records/${typeSlug}/${rec.id}`,
                                  ),
                              )}
                              style={
                                rec.severity
                                  ? {
                                      borderLeft: `3px solid ${SEVERITY_COLOR[rec.severity]}`,
                                    }
                                  : undefined
                              }
                            >
                              <div className="kb-list-row-top">
                                <span className="kb-list-row-title">
                                  {title}
                                </span>
                                <span className="kb-list-state-badge">
                                  <span
                                    className="kb-col-dot"
                                    style={{ background: accentColor }}
                                  />
                                  {groupLabel}
                                </span>
                              </div>
                              <div className="kb-list-row-meta">
                                <OriginCornerBadge origin={rec.origin} />
                                <span
                                  className="kb-list-row-assignee"
                                  title={assigneeLabel}
                                >
                                  {rec.assignedTo ? (
                                    <span className="kb-card-avatar">
                                      {assigneeLabel.slice(0, 1).toUpperCase()}
                                    </span>
                                  ) : null}
                                  {assigneeLabel}
                                </span>
                                <span className="kb-list-row-time">
                                  {relativeTime(rec.updatedAt || rec.createdAt)}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                        {children.map((ct) => {
                          const ctTitle =
                            String(
                              ct.fields.title ??
                                ct.fields.subject ??
                                ct.fields.name ??
                                "",
                            ).trim() || `#${ct.id.slice(0, 8)}`;
                          const ctDone =
                            String(ct.fields.child_status ?? "open") === "done";
                          const ctAssignee = resolveAssigneeLabel(
                            ct.assignedTo,
                            users,
                            t,
                          );
                          return (
                            <div
                              key={ct.id}
                              className="kb-list-row kb-list-row--child"
                              {...cardLinkProps(
                                () =>
                                  void navigate(
                                    `/records/${typeSlug}/${ct.id}`,
                                  ),
                              )}
                              style={
                                ct.severity
                                  ? {
                                      borderLeft: `3px solid ${SEVERITY_COLOR[ct.severity]}`,
                                    }
                                  : undefined
                              }
                            >
                              <div className="kb-list-row-top">
                                <span className="kb-list-row-title">
                                  {ctTitle}
                                </span>
                                <span
                                  className={`kb-child-status-badge ${ctDone ? "kb-child-status-badge--done" : ""}`}
                                >
                                  {ctDone
                                    ? t("workflowRecords.stateClosed")
                                    : t("workflowRecords.stateOpen")}
                                </span>
                              </div>
                              <div className="kb-list-row-meta">
                                <OriginCornerBadge origin={ct.origin} />
                                <span
                                  className="kb-list-row-assignee"
                                  title={ctAssignee}
                                >
                                  {ct.assignedTo ? (
                                    <span className="kb-card-avatar kb-subtask-avatar">
                                      {ctAssignee.slice(0, 1).toUpperCase()}
                                    </span>
                                  ) : null}
                                  {ctAssignee}
                                </span>
                                <span className="kb-list-row-time">
                                  {relativeTime(ct.createdAt)}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  );
                })
            )}
          </div>
        </div>
      ) : (
        <div className="kb-board-scroll">
          {recordsTruncated && (
            <div className="kb-truncated-notice" role="note">
              {t("workflowRecords.truncatedNotice", { count: records.length })}
            </div>
          )}
          {recordsRefreshing && (
            <div className="kb-records-refreshing-pill">
              {t("workflowRecords.updating")}
            </div>
          )}
          <div
            className={`kb-board ${recordsRefreshing ? "kb-board--refreshing" : ""}`}
          >
            {columns.map(({ state, recs, children }) => (
              <KanbanColumn
                key={state?.name ?? "__unassigned__"}
                state={state}
                records={recs}
                fields={fields}
                typeSlug={typeSlug}
                entityTypeId={entityTypeId}
                workflowId={workflowId}
                transitions={permittedTransitions}
                allRecords={records}
                onCardDrop={(recordId, toStateName) =>
                  handleCardDrop(recordId, toStateName)
                }
                onColumnDrop={handleColumnReorder}
                childTickets={children}
                users={users}
              />
            ))}
          </div>
        </div>
      )}

      <style>{`
        .kb-page {
          display: flex;
          flex-direction: column;
          height: 100%;
          padding: 0;
          overflow: hidden;
          background: var(--bg-primary);
          color: var(--text-primary);
          font-family: var(--font-sans);
        }

        .kb-topbar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 20px 28px 16px;
          flex-shrink: 0;
          gap: 12px;
        }
        .kb-topbar-left  { display: flex; align-items: center; gap: 10px; flex-shrink: 0; }
        .kb-topbar-right { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }

        .kb-heading {
          font-size: 18px; font-weight: 600;
          font-family: var(--font-heading);
          color: var(--text-primary); margin: 0;
          display: flex; align-items: center; gap: 8px;
        }
        .kb-heading-icon { font-size: 20px; }

        .kb-record-count {
          font-size: 12px; font-weight: 500;
          color: var(--text-muted); background: var(--bg-tertiary);
          border: 1px solid var(--border-color);
          border-radius: 20px; padding: 2px 8px;
        }

        .kb-divider {
          height: 1px; background: var(--border-color);
          flex-shrink: 0; margin: 0 28px;
        }

        .kb-status-pill {
          display: flex; align-items: center; gap: 6px;
          font-size: 12px; padding: 4px 10px;
          border-radius: 20px; font-weight: 500;
        }
        .kb-status-pill--saving {
          background: hsla(var(--accent-h,250),var(--accent-s,84%),var(--accent-l,60%),.12);
          color: var(--accent-primary);
          border: 1px solid hsla(var(--accent-h,250),var(--accent-s,84%),var(--accent-l,60%),.25);
        }
        .kb-status-pill--error {
          background: var(--danger-light); color: var(--danger);
          border: 1px solid hsla(350,80%,60%,.25);
        }
        .kb-status-dot {
          width: 6px; height: 6px; border-radius: 50%;
          background: currentColor;
          animation: kb-pulse 1.4s ease-in-out infinite;
        }
        @keyframes kb-pulse { 0%,100%{opacity:1} 50%{opacity:.3} }

        /* ── Circular icon buttons ── */
        .kb-circ-btn {
          display: inline-flex; align-items: center; justify-content: center;
          width: 34px; height: 34px; padding: 0; flex-shrink: 0;
          border-radius: 50%;
          background: var(--bg-secondary); border: 1px solid var(--border-color);
          color: var(--text-secondary); cursor: pointer; text-decoration: none;
          transition: background var(--transition-fast), color var(--transition-fast), border-color var(--transition-fast);
          position: relative;
        }
        .kb-circ-btn:hover { background: var(--bg-tertiary); color: var(--text-primary); }
        .kb-circ-btn-open { border-color: var(--accent-primary); color: var(--accent-primary); background: hsla(250,84%,60%,.08); }
        .kb-circ-btn-active { border-color: var(--accent-primary); color: var(--accent-primary); }
        .kb-circ-btn-primary { background: var(--accent-primary); border-color: var(--accent-primary); color: var(--on-accent); }
        .kb-circ-btn-primary:hover { opacity: .88; background: var(--accent-primary); color: var(--on-accent); }
        .kb-circ-badge {
          position: absolute; top: -4px; right: -4px;
          min-width: 18px; height: 18px; padding: 0 4px; border-radius: 999px;
          background: var(--accent-primary); color: var(--on-accent);
          font-size: 12px; font-weight: 700; line-height: 1;
          display: flex; align-items: center; justify-content: center;
          border: 1.5px solid var(--bg-primary);
        }
        .kb-back-btn {
          display: inline-flex; align-items: center; justify-content: center;
          width: 32px; height: 32px; padding: 0;
          border-radius: var(--radius-sm);
          background: var(--bg-secondary);
          border: 1px solid var(--border-color);
          color: var(--text-secondary);
          cursor: pointer;
          transition: background var(--transition-fast), color var(--transition-fast);
          flex-shrink: 0;
        }
        .kb-back-btn:hover { background: var(--bg-tertiary); color: var(--text-primary); }

        .kb-new-btn {
          display: inline-flex; align-items: center; gap: 6px;
          font-size: 13px; font-weight: 500; padding: 7px 14px;
          border-radius: var(--radius-sm);
          background: var(--accent-primary); color: var(--on-accent);
          text-decoration: none;
          transition: opacity var(--transition-fast), transform var(--transition-fast);
          white-space: nowrap;
        }
        .kb-new-btn:hover { opacity: .88; transform: translateY(-1px); }

        .kb-board-scroll {
          flex: 1; overflow-x: auto; overflow-y: hidden;
          padding: 20px 28px 24px;
          position: relative;
        }
        .kb-board {
          display: flex; gap: 12px; align-items: flex-start;
          min-height: calc(100vh - 185px);
          width: max-content;
          transition: opacity .15s ease;
        }
        .kb-board--refreshing { opacity: .55; }
        .kb-records-refreshing-pill {
          position: absolute; top: 8px; right: 28px; z-index: 50;
          display: flex; align-items: center; gap: 6px;
          padding: 4px 12px; border-radius: 999px;
          background: var(--bg-secondary); border: 1px solid var(--border-color);
          box-shadow: 0 4px 16px rgba(0,0,0,.3);
          font-size: 12px; font-weight: 600; color: var(--text-secondary);
          animation: kb-fadein .1s ease;
        }

        .kb-col {
          width: 272px;
          display: flex; flex-direction: column;
          background: var(--bg-secondary);
          border: 1px solid var(--border-color);
          border-radius: var(--radius-md);
          transition: border-color var(--transition-fast), box-shadow var(--transition-fast);
          min-height: 50vh;
          max-height: calc(100vh - 185px);
        }
        .kb-col--valid {
          border-color: var(--accent-primary);
          box-shadow: 0 0 0 2px hsla(var(--accent-h,250),var(--accent-s,84%),var(--accent-l,60%),.18);
        }
        .kb-col--blocked {
          border-color: var(--danger);
          box-shadow: 0 0 0 2px hsla(350,80%,60%,.14);
        }
        .kb-col--reorder {
          border-color: hsl(200,84%,55%);
          box-shadow: -4px 0 0 0 hsl(200,84%,55%);
        }

        .kb-col-header {
          display: flex; align-items: center; justify-content: space-between;
          padding: 10px 12px 10px 10px; flex-shrink: 0;
          border-bottom: 1px solid var(--border-subtle);
          cursor: grab;
          user-select: none;
        }
        .kb-col-header:active { cursor: grabbing; }
        .kb-col-header-left { display: flex; align-items: center; gap: 6px; }
        .kb-col-drag-handle {
          color: var(--text-muted); opacity: .5; flex-shrink: 0;
          display: flex; align-items: center;
        }
        .kb-col-header:hover .kb-col-drag-handle { opacity: 1; }
        .kb-col-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; pointer-events: none; }
        .kb-col-title {
          font-size: 12px; font-weight: 600;
          letter-spacing: .05em; text-transform: uppercase;
          color: var(--text-secondary); pointer-events: none;
        }
        .kb-col-count {
          font-size: 12px; font-weight: 600;
          color: var(--text-muted); background: var(--bg-tertiary);
          border: 1px solid var(--border-subtle);
          border-radius: 20px; padding: 1px 7px;
          min-width: 20px; text-align: center;
          pointer-events: none;
        }

        .kb-col-body {
          flex: 1; overflow-y: auto;
          padding: 10px 10px 4px;
          display: flex; flex-direction: column; gap: 7px;
          scrollbar-width: thin;
          scrollbar-color: var(--border-color) transparent;
        }
        .kb-col-empty {
          font-size: 12px; color: var(--text-muted);
          text-align: center; padding: 28px 0;
        }

        .kb-drop-zone {
          display: flex; align-items: center; justify-content: center;
          border: 2px dashed var(--accent-primary);
          border-radius: var(--radius-sm); padding: 14px;
          font-size: 12px; font-weight: 500; color: var(--accent-primary);
          background: hsla(var(--accent-h,250),var(--accent-s,84%),var(--accent-l,60%),.06);
          animation: kb-fadein .12s ease;
        }
        .kb-reorder-zone {
          display: flex; align-items: center; justify-content: center;
          border: 2px dashed hsl(200,84%,55%);
          border-radius: var(--radius-sm); padding: 14px;
          font-size: 12px; font-weight: 500; color: hsl(200,84%,55%);
          background: hsla(200,84%,55%,.06);
          animation: kb-fadein .12s ease;
        }
        @keyframes kb-fadein { from{opacity:0;transform:scaleY(.9)} to{opacity:1;transform:scaleY(1)} }

        .kb-subtasks {
          margin-top: 10px;
          padding: 8px 8px 10px;
          background: var(--bg-tertiary);
          border: 1px solid var(--border-subtle);
          border-radius: 10px;
          display: flex; flex-direction: column; gap: 8px;
        }
        .kb-subtasks-divider {
          display: flex; align-items: center; gap: 6px;
          padding: 0 2px;
        }
        .kb-subtasks-label {
          font-size: 12px; font-weight: 700; letter-spacing: .06em;
          color: var(--text-muted); text-transform: uppercase; white-space: nowrap;
          display: flex; align-items: center; gap: 5px;
        }
        .kb-subtasks-label::before {
          content: '';
          width: 6px; height: 6px; border-radius: 50%;
          background: var(--accent-primary); opacity: .6;
        }
        .kb-card--child {
          cursor: pointer;
          background: var(--bg-secondary);
          border-left: 3px solid var(--accent-primary);
        }
        .kb-child-status-badge {
          font-size: 12px; font-weight: 500;
          padding: 1px 6px; border-radius: 10px;
          background: var(--bg-tertiary);
          border: 1px solid var(--border-color);
          color: var(--text-muted);
          white-space: nowrap;
        }
        .kb-child-status-badge--done {
          background: hsla(142,72%,40%,.12);
          border-color: hsla(142,72%,40%,.3);
          color: hsl(142,60%,40%);
        }
        .kb-subtask-avatar {
          width: 20px; height: 20px; border-radius: 50%;
          background: var(--accent-primary); color: var(--on-accent);
          font-size: 12px; font-weight: 600;
          display: flex; align-items: center; justify-content: center;
          flex-shrink: 0;
        }

        .kb-col-footer {
          padding: 6px 10px 8px;
          border-top: 1px solid var(--border-subtle); flex-shrink: 0;
        }
        .kb-add-btn {
          display: flex; align-items: center; gap: 6px;
          font-size: 12px; font-weight: 500; color: var(--text-muted);
          padding: 6px 8px; border-radius: var(--radius-sm);
          background: none; border: none; cursor: pointer; width: 100%;
          transition: color var(--transition-fast), background var(--transition-fast);
        }
        .kb-add-btn:hover { color: var(--text-primary); background: var(--bg-tertiary); }

        .kb-card {
          position: relative;
          background: var(--bg-card);
          border: 1px solid var(--border-subtle);
          border-radius: var(--radius-sm);
          padding: 11px 12px;
          cursor: grab;
          user-select: none;
          -webkit-user-drag: element;
          box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
          transition:
            box-shadow var(--transition-fast),
            transform var(--transition-fast),
            opacity var(--transition-fast),
            border-color var(--transition-fast);
        }
        .kb-card-origin-corner {
          position: absolute;
          top: 8px;
          right: 8px;
          display: inline-flex;
          align-items: center;
          padding: 2px 7px;
          border-radius: 999px;
          font-size: 12px;
          font-weight: 700;
          letter-spacing: 0.03em;
          text-transform: uppercase;
          line-height: 1.4;
          white-space: nowrap;
          box-shadow: 0 1px 3px rgba(0, 0, 0, 0.15);
          z-index: 1;
        }
        .kb-card:hover {
          box-shadow: var(--shadow-sm);
          border-color: var(--border-focus);
          transform: translateY(-1px);
        }
        .kb-card:active { cursor: grabbing; }
        .kb-card--ghost { opacity: .35; }

        .kb-card-title {
          font-size: 13px; font-weight: 500;
          color: var(--text-primary); margin-bottom: 6px;
          line-height: 1.4; overflow: hidden;
          display: -webkit-box;
          -webkit-line-clamp: 2; -webkit-box-orient: vertical;
          pointer-events: none;
        }
        .kb-card-meta {
          display: flex; align-items: baseline; gap: 5px; margin-bottom: 4px;
          pointer-events: none;
        }
        .kb-card-meta-label {
          font-size: 12px; text-transform: uppercase; letter-spacing: .04em;
          color: var(--text-muted); flex-shrink: 0;
        }
        .kb-card-meta-value {
          font-size: 12px; color: var(--text-secondary);
          overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
        }
        .kb-card-footer {
          display: flex; align-items: center; justify-content: space-between;
          margin-top: 8px; padding-top: 7px;
          border-top: 1px solid var(--border-subtle);
          pointer-events: none;
          gap: 6px;
        }
        .kb-card-id   { font-size:12px; font-family:monospace; color:var(--text-muted); }
        .kb-card-time { font-size:12px; color:var(--text-muted); }
        .kb-card-assignee {
          display: flex; align-items: center; gap: 5px;
          font-size: 12px; color: var(--text-muted);
          overflow: hidden; white-space: nowrap; text-overflow: ellipsis; max-width: 120px;
        }
        .kb-card-avatar {
          width: 20px; height: 20px; border-radius: 50%; flex-shrink: 0;
          background: var(--accent-primary); color: var(--on-accent);
          display: flex; align-items: center; justify-content: center;
          font-size: 12px; font-weight: 600;
        }

        .kb-empty-state {
          flex: 1; display: flex; flex-direction: column;
          align-items: center; justify-content: center;
          gap: 12px; padding: 60px 24px;
        }
        .kb-empty-icon  { font-size: 40px; opacity: .4; }
        .kb-empty-title { font-size: 15px; color: var(--text-secondary); margin: 0; }
        .kb-error {
          background: var(--danger-light); color: var(--danger);
          border: 1px solid hsla(350,80%,60%,.25);
          border-radius: var(--radius-sm); padding: 12px 16px;
          font-size: 13px; margin: 24px 28px;
        }
        .kb-loading { display: flex; justify-content: center; padding: 60px; }

        /* ── Collapsible search ── */
        .kb-search-wrap {
          display: flex; align-items: center; gap: 0;
          background: var(--bg-secondary); border: 1px solid var(--border-color);
          border-radius: 34px; overflow: hidden;
          width: 34px; height: 34px;
          transition: width .22s cubic-bezier(.4,0,.2,1), border-color .15s, box-shadow .15s;
        }
        .kb-search-wrap-open {
          width: 200px;
          border-color: var(--accent-primary);
          box-shadow: 0 0 0 2px hsla(250,84%,60%,.14);
        }
        .kb-search-icon-btn {
          display: flex; align-items: center; justify-content: center;
          width: 34px; height: 34px; min-width: 34px; padding: 0;
          background: none; border: none; cursor: pointer;
          color: var(--text-secondary);
          transition: color var(--transition-fast);
        }
        .kb-search-wrap-open .kb-search-icon-btn { color: var(--accent-primary); }
        .kb-search {
          flex: 1; background: none; border: none; outline: none;
          font-size: 13px; color: var(--text-primary); min-width: 0;
          padding: 0;
        }
        .kb-search::placeholder { color: var(--text-muted); }
        .kb-search-clear {
          background: none; border: none; cursor: pointer;
          color: var(--text-muted); font-size: 15px; line-height: 1;
          padding: 0 8px 0 2px; display: flex; align-items: center;
          transition: color var(--transition-fast);
        }
        .kb-search-clear:hover { color: var(--text-primary); }


        .kb-filter-panel {
          position: absolute; top: calc(100% + 6px); right: 0; z-index: 300;
          width: 280px; background: var(--bg-secondary);
          border: 1px solid var(--border-color); border-radius: var(--radius-md);
          box-shadow: 0 8px 32px rgba(0,0,0,.45);
          animation: kb-fadein .1s ease;
          max-height: min(70vh, 560px);
          display: flex; flex-direction: column;
          overflow: hidden;
        }
        .kb-filter-panel-header {
          display: flex; align-items: center; justify-content: space-between;
          padding: 12px 14px 8px;
          border-bottom: 1px solid var(--border-color);
          flex-shrink: 0;
        }
        .kb-filter-panel-title { font-size: 12px; font-weight: 600; color: var(--text-secondary); text-transform: uppercase; letter-spacing: .05em; }
        .kb-filter-clear-all {
          background: none; border: none; cursor: pointer;
          font-size: 12px; color: var(--accent-primary); font-weight: 500;
          padding: 0; transition: opacity var(--transition-fast);
        }
        .kb-filter-clear-all:hover { opacity: .7; }

        /* Accordion: the whole section list scrolls as one region (below
           the sticky header), so opening several sections at once just
           scrolls rather than pushing the panel off-screen. */
        .kb-filter-panel-body { flex: 1; overflow-y: auto; min-height: 0; }
        .kb-filter-section { border-bottom: 1px solid var(--border-color); }
        .kb-filter-section:last-child { border-bottom: none; }
        .kb-filter-section-toggle {
          width: 100%; display: flex; align-items: center; justify-content: space-between;
          padding: 10px 14px; background: none; border: none; cursor: pointer;
          text-align: left;
        }
        .kb-filter-section-toggle:hover { background: var(--bg-tertiary); }
        .kb-filter-section-label {
          display: flex; align-items: center; gap: 6px;
          font-size: 12px; font-weight: 600; color: var(--text-muted);
          text-transform: uppercase; letter-spacing: .05em;
        }
        .kb-filter-section-count {
          display: inline-flex; align-items: center; justify-content: center;
          min-width: 18px; height: 18px; padding: 0 4px;
          border-radius: 999px; background: var(--accent-primary); color: var(--on-accent);
          font-size: 12px; font-weight: 700; text-transform: none; letter-spacing: 0;
        }
        .kb-filter-chevron { color: var(--text-muted); flex-shrink: 0; transition: transform .12s; }
        .kb-filter-chevron-open { transform: rotate(180deg); }
        .kb-filter-section-body { padding: 0 14px 12px; }

        .kb-filter-select {
          width: 100%; padding: 6px 9px;
          background: var(--bg-tertiary); border: 1px solid var(--border-color);
          border-radius: var(--radius-sm); color: var(--text-primary);
          font-size: 12.5px; cursor: pointer; outline: none;
          transition: border-color var(--transition-fast);
        }
        .kb-filter-select:focus { border-color: var(--accent-primary); }
        .kb-filter-date-input {
          width: 100%; padding: 6px 9px; box-sizing: border-box;
          background: var(--bg-tertiary); border: 1px solid var(--border-color);
          border-radius: var(--radius-sm); color: var(--text-primary);
          font-size: 12.5px; outline: none;
          transition: border-color var(--transition-fast);
        }
        .kb-filter-date-input:focus { border-color: var(--accent-primary); }

        .kb-filter-origin-options { display: flex; flex-wrap: wrap; gap: 6px; }
        .kb-filter-origin-chip {
          display: inline-flex; align-items: center; gap: 5px;
          padding: 4px 10px; border-radius: 999px;
          background: var(--bg-tertiary); border: 1px solid var(--border-color);
          color: var(--text-secondary); font-size: 12px; font-weight: 600;
          cursor: pointer; transition: background var(--transition-fast), border-color var(--transition-fast);
        }
        .kb-filter-origin-chip:hover { border-color: var(--border-focus); }
        .kb-filter-origin-chip-active { background: hsla(250,84%,60%,.12); border-color: hsla(250,84%,60%,.4); color: var(--accent-primary); }
        .kb-filter-origin-dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; }

        .kb-filter-user-search-wrap {
          display: flex; align-items: center; gap: 7px;
          background: var(--bg-tertiary); border: 1px solid var(--border-color);
          border-radius: var(--radius-sm); padding: 6px 9px; margin-bottom: 6px;
          transition: border-color var(--transition-fast);
        }
        .kb-filter-user-search-wrap:focus-within { border-color: var(--accent-primary); }
        .kb-filter-user-search-wrap svg { color: var(--text-muted); flex-shrink: 0; }
        .kb-filter-user-search {
          flex: 1; background: none; border: none; outline: none;
          font-size: 12.5px; color: var(--text-primary);
        }
        .kb-filter-user-search::placeholder { color: var(--text-muted); }

        .kb-filter-assignee-list { display: flex; flex-direction: column; gap: 1px; max-height: 180px; overflow-y: auto; }
        .kb-filter-assignee-item {
          display: flex; align-items: center; gap: 8px;
          padding: 6px 8px; border-radius: var(--radius-sm);
          background: none; border: none; cursor: pointer;
          font-size: 13px; color: var(--text-primary); text-align: left;
          transition: background var(--transition-fast);
          width: 100%;
        }
        .kb-filter-assignee-item:hover { background: hsla(250,84%,60%,.07); }
        .kb-filter-assignee-active { background: hsla(250,84%,60%,.12); color: var(--accent-primary); }
        .kb-filter-assignee-avatar {
          width: 24px; height: 24px; border-radius: 50%;
          background: hsla(250,84%,60%,.2); color: var(--accent-primary);
          font-size: 12px; font-weight: 700;
          display: flex; align-items: center; justify-content: center;
          flex-shrink: 0;
        }
        .kb-filter-assignee-avatar-all { background: var(--bg-tertiary); color: var(--text-muted); }
        .kb-filter-assignee-avatar-none { background: var(--bg-tertiary); color: var(--text-muted); font-style: italic; }
        .kb-filter-assignee-name { flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .kb-filter-check { flex-shrink: 0; color: var(--accent-primary); margin-left: auto; }

        .tm-overlay {
          position: fixed; inset: 0; z-index: 1000;
          background: rgba(0,0,0,.45);
          display: flex; align-items: center; justify-content: center;
          padding: 24px;
          animation: kb-fadein .1s ease;
        }
        .tm-modal {
          background: var(--bg-card);
          border: 1px solid var(--border-color);
          border-radius: var(--radius-md);
          box-shadow: var(--shadow-lg, 0 20px 60px rgba(0,0,0,.3));
          width: 100%; max-width: 440px;
          display: flex; flex-direction: column;
          overflow: hidden;
        }
        .tm-header {
          display: flex; align-items: center; justify-content: space-between;
          padding: 16px 20px; border-bottom: 1px solid var(--border-subtle);
          flex-shrink: 0;
        }
        .tm-header-left { display: flex; align-items: center; gap: 10px; }
        .tm-icon { font-size: 16px; color: var(--accent-primary); }
        .tm-title { font-size: 15px; font-weight: 600; color: var(--text-primary); }
        .tm-close {
          background: none; border: none; cursor: pointer;
          color: var(--text-muted); padding: 4px;
          border-radius: var(--radius-sm);
          display: flex; align-items: center; justify-content: center;
          transition: color var(--transition-fast), background var(--transition-fast);
        }
        .tm-close:hover { color: var(--text-primary); background: var(--bg-tertiary); }

        .tm-body { padding: 20px; display: flex; flex-direction: column; gap: 16px; overflow-y: auto; }

        .tm-field { display: flex; flex-direction: column; gap: 6px; }
        .tm-label {
          font-size: 12px; font-weight: 500; color: var(--text-secondary);
          display: flex; align-items: center; gap: 3px;
        }
        .tm-required { color: var(--danger); font-size: 13px; line-height: 1; }
        .tm-input {
          width: 100%; padding: 8px 10px;
          background: var(--bg-secondary);
          border: 1px solid var(--border-color);
          border-radius: var(--radius-sm);
          color: var(--text-primary); font-size: 13px;
          font-family: var(--font-sans);
          transition: border-color var(--transition-fast), box-shadow var(--transition-fast);
          box-sizing: border-box;
          outline: none;
        }
        .tm-input:focus {
          border-color: var(--accent-primary);
          box-shadow: 0 0 0 2px hsla(var(--accent-h,250),var(--accent-s,84%),var(--accent-l,60%),.18);
        }
        .tm-textarea { resize: vertical; min-height: 80px; }
        select.tm-input { cursor: pointer; }

        .tm-footer {
          display: flex; align-items: center; justify-content: flex-end; gap: 8px;
          padding: 14px 20px; border-top: 1px solid var(--border-subtle); flex-shrink: 0;
        }
        .tm-btn-cancel {
          background: none; border: 1px solid var(--border-color);
          color: var(--text-secondary); font-size: 13px; font-weight: 500;
          padding: 7px 16px; border-radius: var(--radius-sm); cursor: pointer;
          transition: background var(--transition-fast), color var(--transition-fast);
        }
        .tm-btn-cancel:hover { background: var(--bg-tertiary); color: var(--text-primary); }
        .tm-btn-confirm {
          background: var(--accent-primary); color: var(--on-accent);
          border: none; font-size: 13px; font-weight: 500;
          padding: 7px 18px; border-radius: var(--radius-sm); cursor: pointer;
          transition: opacity var(--transition-fast);
        }
        .tm-btn-confirm:hover:not(:disabled) { opacity: .88; }
        .tm-btn-confirm:disabled { opacity: .45; cursor: not-allowed; }

        /* ── Segmented Board / List toggle ── */
        .kb-view-toggle {
          display: inline-flex;
          align-items: center;
          background: var(--bg-secondary);
          border: 1px solid var(--border-color);
          border-radius: 999px;
          padding: 2px;
          gap: 2px;
          flex-shrink: 0;
        }
        .kb-view-toggle-btn {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          height: 28px;
          padding: 0 11px;
          border-radius: 999px;
          border: none;
          background: transparent;
          color: var(--text-primary);
          font-size: 12px;
          font-weight: 600;
          cursor: pointer;
          white-space: nowrap;
          transition: background var(--transition-fast), color var(--transition-fast);
        }
        .kb-view-toggle-btn:hover {
          color: var(--text-primary);
        }
        .kb-view-toggle-btn--active {
          background: #0f766e;
          color: #ffffff;
        }
        .kb-view-toggle-btn--active:hover {
          color: #ffffff;
        }

        /* ── List view ── */
        .kb-list-scroll {
          flex: 1;
          overflow-y: auto;
          overflow-x: hidden;
          padding: 20px 28px 24px;
          position: relative;
        }
        .kb-list-view {
          display: flex;
          flex-direction: column;
          gap: 16px;
          width: 100%;
          max-width: 100%;
        }
        .kb-list-group {
          display: flex;
          flex-direction: column;
          background: var(--bg-secondary);
          border: 1px solid var(--border-color);
          border-radius: var(--radius-md);
          overflow: hidden;
          min-width: 0;
        }
        .kb-list-group-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 10px 14px;
          border-bottom: 1px solid var(--border-subtle);
          background: var(--bg-tertiary);
        }
        .kb-list-group-rows {
          display: flex;
          flex-direction: column;
        }
        .kb-list-row {
          display: flex;
          flex-direction: column;
          gap: 6px;
          padding: 12px 14px;
          min-height: 44px;
          min-width: 0;
          background: var(--bg-card);
          border-bottom: 1px solid var(--border-subtle);
          cursor: pointer;
          transition: background var(--transition-fast);
        }
        .kb-list-row:last-child {
          border-bottom: none;
        }
        .kb-list-row:hover {
          background: var(--bg-tertiary);
        }
        .kb-list-row--child {
          border-left: 3px solid var(--accent-primary);
        }
        .kb-list-row-top {
          display: flex;
          align-items: flex-start;
          justify-content: space-between;
          gap: 8px;
          min-width: 0;
        }
        .kb-list-row-title {
          font-size: 14px;
          font-weight: 600;
          color: var(--text-primary);
          line-height: 1.4;
          min-width: 0;
          flex: 1;
          overflow-wrap: anywhere;
        }
        .kb-list-state-badge {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          font-size: 12px;
          font-weight: 600;
          padding: 2px 8px;
          border-radius: 999px;
          background: var(--bg-tertiary);
          border: 1px solid var(--border-color);
          color: var(--text-secondary);
          white-space: nowrap;
          flex-shrink: 0;
        }
        .kb-list-row-meta {
          display: flex;
          align-items: center;
          flex-wrap: wrap;
          gap: 8px 12px;
          font-size: 12px;
          color: var(--text-muted);
          min-width: 0;
        }
        .kb-list-row-meta .kb-card-origin-corner {
          position: static;
          box-shadow: none;
        }
        .kb-list-row-assignee {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          font-size: 12px;
          color: var(--text-secondary);
          min-width: 0;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          max-width: 100%;
        }
        .kb-list-row-time {
          font-size: 12px;
          color: var(--text-muted);
          margin-left: auto;
          white-space: nowrap;
        }

        /* ── Mobile responsiveness ──────────────────────────────────────
           Topbar-left (back + heading + count) and topbar-right (search,
           filter, settings, new) both had flex-shrink:0 with no wrap —
           their combined minimum width already exceeds a 375px viewport
           even with the search collapsed, let alone expanded. Wrap the
           topbar to two rows on mobile instead of letting it overflow. */
        @media (max-width: 640px) {
          .kb-topbar {
            flex-wrap: wrap;
            padding: 16px 16px 12px;
          }
          .kb-topbar-left {
            flex-shrink: 1;
            min-width: 0;
          }
          .kb-heading {
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
          }
          .kb-topbar-right {
            width: 100%;
            justify-content: flex-end;
            flex-wrap: wrap;
          }
          .kb-divider { margin: 0 16px; }
          .kb-board-scroll { padding: 16px 16px 20px; }
          .kb-list-scroll { padding: 16px 16px 20px; }
          .kb-error { margin: 20px 16px; }
        }

        @media (max-width: 640px) and (pointer: coarse) {
          .kb-view-toggle-btn {
            min-height: 44px;
            padding: 0 14px;
          }
        }

        @media (max-width: 480px) {
          .kb-topbar { padding: 14px 14px 10px; }
          .kb-search-wrap-open { width: 150px; }
          .kb-board-scroll { padding: 14px 14px 18px; }
          .kb-list-scroll { padding: 14px 14px 18px; }
          .kb-col { width: 240px; }
          .kb-filter-panel { max-width: calc(100vw - 24px); }
        }
      `}</style>
    </div>
  );
}
