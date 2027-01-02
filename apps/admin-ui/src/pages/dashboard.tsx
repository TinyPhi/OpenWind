import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useGetIdentity } from "@refinedev/core";
import { useTranslation } from "react-i18next";
import { useLocale } from "../lib/language.js";
import { fetchWithAuth, API_URL } from "../lib/api.js";
import { useEntityTypes, toTypeSlug } from "../entity-type-context.js";
import {
  listNotifications,
  getUnreadCount,
  markNotificationRead,
  type NotificationItem,
} from "../lib/notifications-client.js";
import { relativeTime, toWorkflowSlug } from "../lib/format.js";
import { withAlpha } from "../lib/theme.js";
import { Button, TOKENS } from "@platform/ui";
import { useOrgView, OrgDashboardBody } from "./dashboard-org.js";
import { ApiKeyExpiryBanner } from "../components/api-key-expiry-banner.js";

// ── Personal dashboard ("My View") — docs/specs/personal-dashboard.md ─────────
// Reachable by every authenticated role. Gives the logged-in user a status
// overview of THEIR OWN work (assigned + created + watching, same predicate as
// /entities/my-tickets): how much of it, where it stands, and what needs
// attention right now — not a per-ticket listing (that's what /records already
// does; this page deliberately doesn't duplicate it). The tenant-wide KPI page
// that used to live at this route/name is now Analytics (analytics.tsx,
// admin/agent only, mounted at /analytics).

type WorkflowStateCount = { stateId: string; stateName: string; count: number };

type WorkflowBreakdown = {
  workflowId: string;
  workflowName: string;
  counts: WorkflowStateCount[];
  total: number;
};

type DueDateItem = {
  entityId: string;
  entityTypeId: string;
  entityTypeName: string;
  workflowId: string | null;
  title: string;
  dueDate: string;
  isOverdue: boolean;
};

// Every scoped ticket, irrespective of workflow, whether or not it has a
// due_date — unlike DueDateItem above, which only covers the has-a-due-date
// subset. This is the source for the flat "my tickets" tables.
type TicketSummary = {
  entityId: string;
  entityTypeId: string;
  entityTypeName: string;
  workflowId: string | null;
  workflowName: string | null;
  stateName: string;
  title: string;
  dueDate: string | null;
  isOverdue: boolean;
};

type SlaRiskItem = {
  entityId: string;
  entityTypeId: string;
  entityTypeName: string;
  title: string;
  workflowId: string;
  stateName: string;
  hoursOver: number;
};

type AdminWorkflow = {
  workflowId: string;
  workflowName: string;
  entityTypeId: string;
};

type SavedViewSummary = {
  id: string;
  name: string;
  entityTypeId: string;
  entityTypeName: string;
};

type PendingApprovalItem = {
  requestId: string;
  entityId: string;
  entityTypeId: string;
  entityTypeName: string;
  title: string;
  requesterId: string;
  workflowId: string;
  workflowName: string;
  requestedLevel: "read_only" | "read_comment" | "read_write";
  createdAt: string;
};

// "View as subordinate" (docs/specs/my-org-view.md R9) -- present only when fetched from
// /dashboard/team-member-view/:userId, absent for the caller's own /dashboard/my-view.
type TargetUser = { userId: string; name: string };

type MyView = {
  targetUser?: TargetUser;
  truncated?: boolean;
  workflows: WorkflowBreakdown[];
  tickets: {
    items: TicketSummary[];
    totalQualifying: number;
    unavailable?: boolean;
  };
  dueDates: {
    items: DueDateItem[];
    totalQualifying: number;
    unavailable?: boolean;
  };
  slaRisk: {
    items: SlaRiskItem[];
    totalQualifying: number;
    unavailable?: boolean;
  };
  adminWorkflows: AdminWorkflow[];
  savedViews: SavedViewSummary[];
  pendingApprovals: {
    items: PendingApprovalItem[];
    totalQualifying: number;
    unavailable?: boolean;
  };
};

const EMPTY_VIEW: MyView = {
  workflows: [],
  tickets: { items: [], totalQualifying: 0 },
  dueDates: { items: [], totalQualifying: 0 },
  slaRisk: { items: [], totalQualifying: 0 },
  adminWorkflows: [],
  savedViews: [],
  pendingApprovals: { items: [], totalQualifying: 0 },
};

// Fixed categorical order (never cycled/reassigned by filtering) — same accent
// family analytics.tsx already uses, reused here for visual consistency across
// the two dashboard pages rather than inventing a second palette.
const CATEGORY_COLORS = [
  "hsl(211,100%,50%)",
  "hsl(265,84%,60%)",
  "hsl(150,75%,40%)",
  "hsl(35,90%,50%)",
  "hsl(340,80%,58%)",
  "hsl(185,80%,40%)",
];
const OTHER_COLOR = "hsl(222,10%,55%)";

function daysUntil(iso: string): number {
  return Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000);
}

function formatDueBadge(item: {
  dueDate: string | null;
  isOverdue: boolean;
}): string {
  if (item.dueDate === null) return "No due date";
  const d = daysUntil(item.dueDate);
  if (item.isOverdue) return `Overdue ${Math.abs(d)}d`;
  if (d === 0) return "Due today";
  return `Due in ${d}d`;
}

function formatHoursOver(hours: number): string {
  if (hours < 24) return `${Math.round(hours)}h over SLA`;
  return `${Math.round(hours / 24)}d over SLA`;
}

// Severity tiers for SLA-risk rows — a ticket 5 minutes over SLA and one 5
// days over were previously rendered in the exact same pink, giving no visual
// signal of how bad each one actually is.
function slaSeverityColor(hoursOver: number): string {
  if (hoursOver >= 72) return "hsl(350,85%,50%)";
  if (hoursOver >= 24) return "hsl(340,80%,58%)";
  return "hsl(35,90%,50%)";
}

function formatDueDateLong(iso: string | null, locale: string): string {
  if (iso === null) return "—";
  return new Date(iso).toLocaleDateString(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

// ── state-mix donut data — top 5 states by count across every workflow, +
// "Other" bucket for the rest (never a generated hue per state — anti-pattern) ─

function buildStateMix(
  workflows: WorkflowBreakdown[],
): { label: string; value: number; color: string }[] {
  const byState = new Map<string, number>();
  for (const wf of workflows) {
    for (const c of wf.counts) {
      byState.set(c.stateName, (byState.get(c.stateName) ?? 0) + c.count);
    }
  }
  const sorted = [...byState.entries()].sort((a, b) => b[1] - a[1]);
  const top = sorted.slice(0, 5).map(([label, value], i) => ({
    label,
    value,
    color: CATEGORY_COLORS[i % CATEGORY_COLORS.length] ?? OTHER_COLOR,
  }));
  const rest = sorted.slice(5).reduce((sum, [, v]) => sum + v, 0);
  return rest > 0
    ? [...top, { label: "Other", value: rest, color: OTHER_COLOR }]
    : top;
}

// ── small chart primitives (inline SVG — matches analytics.tsx's convention,
// no charting library in this repo) ───────────────────────────────────────────

function Donut({
  segments,
  size = 120,
  strokeWidth = 16,
}: {
  segments: { label: string; value: number; color: string }[];
  size?: number;
  strokeWidth?: number;
}): React.ReactElement {
  const total = segments.reduce((sum, s) => sum + s.value, 0);
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  let offsetAccum = 0;

  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        stroke="var(--bg-tertiary)"
        strokeWidth={strokeWidth}
      />
      {total > 0 &&
        segments.map((s) => {
          const frac = s.value / total;
          const dash = frac * circumference;
          const dashArray = `${dash} ${circumference - dash}`;
          const dashOffset = -offsetAccum * circumference;
          offsetAccum += frac;
          return (
            <circle
              key={s.label}
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill="none"
              stroke={s.color}
              strokeWidth={strokeWidth}
              strokeDasharray={dashArray}
              strokeDashoffset={dashOffset}
              transform={`rotate(-90 ${size / 2} ${size / 2})`}
              strokeLinecap="butt"
            />
          );
        })}
      <text
        x="50%"
        y="47%"
        textAnchor="middle"
        fontSize="22"
        fontWeight="800"
        fill="var(--text-primary)"
      >
        {total}
      </text>
      <text
        x="50%"
        y="64%"
        textAnchor="middle"
        fontSize="9"
        fontWeight="600"
        letterSpacing="0.05em"
        fill="var(--text-muted)"
      >
        TICKETS
      </text>
    </svg>
  );
}

// Shimmer placeholder shaped like the content it stands in for, instead of a
// plain "Loading…" line in every card.
function Skeleton({
  height = "14px",
  width = "100%",
  round = false,
}: {
  height?: string;
  width?: string;
  round?: boolean;
}): React.ReactElement {
  return (
    <div
      style={{
        height,
        width,
        borderRadius: round ? "50%" : "6px",
        flexShrink: 0,
        background:
          "linear-gradient(90deg, var(--bg-tertiary) 25%, var(--bg-secondary) 50%, var(--bg-tertiary) 75%)",
        backgroundSize: "200% 100%",
        animation: "dash-skeleton 1.4s ease-in-out infinite",
      }}
    />
  );
}

function SkeletonRows({ count }: { count: number }): React.ReactElement {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          style={{ display: "flex", alignItems: "center", gap: "10px" }}
        >
          <Skeleton width="60%" />
          <Skeleton width="20%" />
        </div>
      ))}
    </div>
  );
}

function Legend({
  segments,
}: {
  segments: { label: string; value: number; color: string }[];
}): React.ReactElement {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "7px" }}>
      {segments.map((s) => (
        <div
          key={s.label}
          style={{ display: "flex", alignItems: "center", gap: "8px" }}
        >
          <span
            style={{
              width: "9px",
              height: "9px",
              borderRadius: "3px",
              background: s.color,
              flexShrink: 0,
            }}
          />
          <span
            style={{
              fontSize: "12px",
              color: "var(--text-secondary)",
              flex: 1,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {s.label}
          </span>
          <span
            style={{
              fontSize: "12px",
              fontWeight: 700,
              color: "var(--text-primary)",
            }}
          >
            {s.value}
          </span>
        </div>
      ))}
    </div>
  );
}

function WorkloadBar({
  workflow,
  maxTotal,
  color,
  onClick,
}: {
  workflow: WorkflowBreakdown;
  maxTotal: number;
  color: string;
  onClick: () => void;
}): React.ReactElement {
  const pct =
    maxTotal > 0
      ? Math.max(4, Math.round((workflow.total / maxTotal) * 100))
      : 0;

  return (
    <div
      onClick={onClick}
      className="interactive-hover-row"
      style={{
        cursor: "pointer",
        borderRadius: "var(--radius-sm)",
        padding: "8px 8px",
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          fontSize: "12px",
          marginBottom: "5px",
        }}
      >
        <span style={{ fontWeight: 600, color: "var(--text-primary)" }}>
          {workflow.workflowName}
        </span>
        <span style={{ fontWeight: 700, color: "var(--text-primary)" }}>
          {workflow.total}
        </span>
      </div>
      <div
        style={{
          height: "8px",
          borderRadius: "4px",
          background: "var(--bg-tertiary)",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            width: `${pct}%`,
            height: "100%",
            background: color,
            borderRadius: "4px",
            transition: "width .5s ease",
          }}
        />
      </div>
    </div>
  );
}

export function KpiTile({
  label,
  value,
  icon,
  color,
  onClick,
  active,
}: {
  label: string;
  value: number;
  icon: string;
  color: string;
  onClick?: () => void;
  active?: boolean;
}): React.ReactElement {
  const isInteractive = Boolean(onClick && !active);

  return (
    <div
      onClick={onClick}
      className={isInteractive ? "stat-card-interactive" : undefined}
      style={{
        background: active ? color : withAlpha(color, 0.1),
        border: "1px solid",
        borderRadius: "var(--radius-md)",
        padding: "18px 20px",
        cursor: onClick ? "pointer" : "default",
        display: "flex",
        alignItems: "center",
        gap: "14px",
        borderColor: active ? color : withAlpha(color, 0.25),
        boxShadow: active ? `0 4px 20px ${withAlpha(color, 0.35)}` : "none",
        ...(isInteractive
          ? ({
              ["--card-color" as string]: color,
              ["--card-glow" as string]: withAlpha(color, 0.2),
            } as React.CSSProperties)
          : {}),
      }}
    >
      <div
        style={{
          width: "40px",
          height: "40px",
          borderRadius: "10px",
          background: active ? "rgba(255,255,255,.22)" : withAlpha(color, 0.16),
          border: active
            ? "1px solid rgba(255,255,255,.4)"
            : `1px solid ${withAlpha(color, 0.3)}`,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: "19px",
          flexShrink: 0,
        }}
      >
        {icon}
      </div>
      <div style={{ minWidth: 0 }}>
        <div
          style={{
            fontSize: "11px",
            fontWeight: 600,
            color: active ? "#fff" : "var(--text-muted)",
            textTransform: "uppercase",
            letterSpacing: "0.06em",
            marginBottom: "2px",
          }}
        >
          {label}
        </div>
        <div
          style={{
            fontSize: "24px",
            fontWeight: 800,
            fontFamily: "var(--font-heading)",
            color: active ? "#fff" : "var(--text-primary)",
            lineHeight: 1,
          }}
        >
          {value}
        </div>
      </div>
    </div>
  );
}

export type TicketFilter =
  | "all"
  | "due-soon"
  | "overdue"
  | "due-week"
  | "at-risk";

export function FilterTabs({
  active,
  onChange,
  counts,
}: {
  active: TicketFilter;
  onChange: (f: TicketFilter) => void;
  counts: { all: number; dueSoon: number; overdue: number };
}): React.ReactElement {
  const { t } = useTranslation();
  const tabs: { key: TicketFilter; label: string; count: number }[] = [
    { key: "all", label: t("dashboard.filterAll"), count: counts.all },
    {
      key: "due-soon",
      label: t("dashboard.filterDueSoon"),
      count: counts.dueSoon,
    },
    { key: "overdue", label: t("dashboard.overdue"), count: counts.overdue },
  ];
  return (
    <div
      className="dash-filter-tabs"
      style={{
        display: "flex",
        justifyContent: "center",
        flexWrap: "wrap",
        gap: "8px",
        marginBottom: "16px",
      }}
    >
      {tabs.map((tab) => {
        const isActive = active === tab.key;
        return (
          <button
            key={tab.key}
            onClick={() => onChange(tab.key)}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "6px",
              padding: "7px 16px",
              borderRadius: "999px",
              fontSize: "12px",
              fontWeight: 700,
              cursor: "pointer",
              border: isActive
                ? "1px solid hsl(211,100%,50%)"
                : "1px solid var(--border-color)",
              background: isActive
                ? "hsla(211,100%,50%,.12)"
                : "var(--bg-tertiary)",
              color: isActive ? "hsl(211,100%,45%)" : "var(--text-secondary)",
              transition: "background .15s, border-color .15s",
            }}
          >
            {tab.label}
            <span
              style={{
                fontSize: "11px",
                fontWeight: 700,
                padding: "1px 6px",
                borderRadius: "999px",
                background: isActive
                  ? "hsl(211,100%,50%)"
                  : "var(--bg-secondary)",
                color: isActive ? "#fff" : "var(--text-muted)",
              }}
            >
              {tab.count}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function TicketRow({
  item,
  onOpen,
}: {
  item: TicketSummary;
  onOpen: (entityTypeId: string, entityId: string) => void;
}): React.ReactElement {
  const { locale } = useLocale();
  return (
    <tr
      onClick={() => onOpen(item.entityTypeId, item.entityId)}
      className="ticket-table-row"
    >
      <td
        style={{
          padding: "9px 4px",
          borderBottom: "1px solid var(--border-color)",
          color: "var(--text-primary)",
          maxWidth: "220px",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {/* No handler: its click, also from Enter, reaches the row. */}
        <button type="button" className="ticket-table-open">
          {item.title}
        </button>
      </td>
      <td
        style={{
          padding: "9px 4px",
          borderBottom: "1px solid var(--border-color)",
          color: "var(--text-secondary)",
          whiteSpace: "nowrap",
          maxWidth: "160px",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        {item.workflowName ?? "—"}
      </td>
      <td
        style={{
          padding: "9px 4px",
          borderBottom: "1px solid var(--border-color)",
          color: "var(--text-secondary)",
          whiteSpace: "nowrap",
        }}
      >
        {formatDueDateLong(item.dueDate, locale)}
      </td>
      <td
        style={{
          padding: "9px 4px",
          borderBottom: "1px solid var(--border-color)",
          color: item.isOverdue ? "var(--danger)" : "var(--warning)",
          fontWeight: 700,
          textAlign: "right",
          whiteSpace: "nowrap",
        }}
      >
        {formatDueBadge(item)}
      </td>
    </tr>
  );
}

type TicketSortKey = "title" | "workflowName" | "dueDate";
type SortDir = "asc" | "desc";

function SortableHeader({
  label,
  sortKey,
  align = "left",
  active,
  dir,
  onSort,
}: {
  label: string;
  sortKey: TicketSortKey;
  align?: "left" | "right";
  active: boolean;
  dir: SortDir;
  onSort: (key: TicketSortKey) => void;
}): React.ReactElement {
  return (
    <th
      onClick={() => onSort(sortKey)}
      style={{
        textAlign: align,
        fontSize: "11px",
        fontWeight: 600,
        textTransform: "uppercase",
        letterSpacing: "0.05em",
        color: active ? "var(--accent-primary)" : "var(--text-muted)",
        padding: "0 4px 8px",
        borderBottom: "1px solid var(--border-color)",
        whiteSpace: "nowrap",
        cursor: "pointer",
        userSelect: "none",
      }}
    >
      {label}
      {active && (dir === "asc" ? " ↑" : " ↓")}
    </th>
  );
}

export const PAGE_SIZE = 10;

// Shared paginator. Any list that can grow large (many tickets) should use
// this rather than rendering unbounded.
export function Pagination({
  page,
  totalItems,
  onChange,
}: {
  page: number;
  totalItems: number;
  onChange: (page: number) => void;
}): React.ReactElement | null {
  const { t } = useTranslation();
  const totalPages = Math.max(1, Math.ceil(totalItems / PAGE_SIZE));
  if (totalPages <= 1) return null;

  const from = (page - 1) * PAGE_SIZE + 1;
  const to = Math.min(page * PAGE_SIZE, totalItems);

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "12px",
        marginTop: "12px",
        paddingTop: "12px",
        borderTop: "1px solid var(--border-color)",
        fontSize: "12px",
        color: "var(--text-muted)",
      }}
    >
      <span>
        {t("dashboard.paginationRange", { from, to, total: totalItems })}
      </span>
      <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
        <button
          type="button"
          disabled={page <= 1}
          onClick={() => onChange(page - 1)}
          style={{
            padding: "4px 10px",
            borderRadius: "6px",
            border: "1px solid var(--border-color)",
            background: "var(--bg-tertiary)",
            color: "var(--text-primary)",
            fontSize: "12px",
            cursor: page <= 1 ? "default" : "pointer",
            opacity: page <= 1 ? 0.5 : 1,
          }}
        >
          {t("dashboard.prevPage")}
        </button>
        <span>{t("dashboard.pageOf", { page, total: totalPages })}</span>
        <button
          type="button"
          disabled={page >= totalPages}
          onClick={() => onChange(page + 1)}
          style={{
            padding: "4px 10px",
            borderRadius: "6px",
            border: "1px solid var(--border-color)",
            background: "var(--bg-tertiary)",
            color: "var(--text-primary)",
            fontSize: "12px",
            cursor: page >= totalPages ? "default" : "pointer",
            opacity: page >= totalPages ? 0.5 : 1,
          }}
        >
          {t("dashboard.nextPage")}
        </button>
      </div>
    </div>
  );
}

function TicketDueDateTable({
  items,
  unavailable,
  loading,
  emptyLabel,
  onOpen,
}: {
  items: TicketSummary[];
  unavailable?: boolean | undefined;
  loading: boolean;
  emptyLabel: string;
  onOpen: (entityTypeId: string, entityId: string) => void;
}): React.ReactElement {
  const { t } = useTranslation();
  // No sort applied by default — items arrive already ordered overdue-first
  // then soonest-first by the API. Clicking a header opts into a client-side
  // re-sort on top of that.
  const [sortKey, setSortKey] = useState<TicketSortKey | null>(null);
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const [page, setPage] = useState(1);

  function handleSort(key: TicketSortKey): void {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("asc");
    }
    setPage(1);
  }

  const sortedItems = useMemo(() => {
    if (!sortKey) return items;
    const sorted = [...items].sort((a, b) => {
      if (sortKey === "dueDate") {
        const av = a.dueDate ? new Date(a.dueDate).getTime() : Infinity;
        const bv = b.dueDate ? new Date(b.dueDate).getTime() : Infinity;
        return av - bv;
      }
      const av = (sortKey === "title" ? a.title : a.workflowName) ?? "";
      const bv = (sortKey === "title" ? b.title : b.workflowName) ?? "";
      return av.localeCompare(bv);
    });
    return sortDir === "asc" ? sorted : sorted.reverse();
  }, [items, sortKey, sortDir]);

  // Reset to page 1 whenever the underlying item set changes (parent's
  // filter/search/KPI-tile selection) — otherwise narrowing results could
  // strand the view on a now-empty page.
  useEffect(() => {
    setPage(1);
  }, [items]);

  const pagedItems = sortedItems.slice(
    (page - 1) * PAGE_SIZE,
    page * PAGE_SIZE,
  );

  return (
    <div>
      {unavailable ? (
        <div style={{ fontSize: "13px", color: "var(--text-muted)" }}>
          {t("dashboard.tempUnavailable")}
        </div>
      ) : loading ? (
        <SkeletonRows count={4} />
      ) : items.length === 0 ? (
        <div style={{ fontSize: "13px", color: "var(--text-muted)" }}>
          {emptyLabel}
        </div>
      ) : (
        <div className="table-scroll">
          <table
            style={{
              width: "100%",
              minWidth: "480px",
              borderCollapse: "collapse",
              fontSize: "13px",
            }}
          >
            <thead>
              <tr>
                <SortableHeader
                  label={t("dashboard.columnTicket")}
                  sortKey="title"
                  active={sortKey === "title"}
                  dir={sortDir}
                  onSort={handleSort}
                />
                <SortableHeader
                  label={t("dashboard.columnWorkflow")}
                  sortKey="workflowName"
                  active={sortKey === "workflowName"}
                  dir={sortDir}
                  onSort={handleSort}
                />
                <SortableHeader
                  label={t("dashboard.columnDueDate")}
                  sortKey="dueDate"
                  active={sortKey === "dueDate"}
                  dir={sortDir}
                  onSort={handleSort}
                />
                <th
                  style={{
                    textAlign: "right",
                    fontSize: "11px",
                    fontWeight: 600,
                    textTransform: "uppercase",
                    letterSpacing: "0.05em",
                    color: "var(--text-muted)",
                    padding: "0 4px 8px",
                    borderBottom: "1px solid var(--border-color)",
                    whiteSpace: "nowrap",
                  }}
                >
                  {t("dashboard.columnStatus")}
                </th>
              </tr>
            </thead>
            <tbody>
              {pagedItems.map((item) => (
                <TicketRow key={item.entityId} item={item} onOpen={onOpen} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!unavailable && !loading && (
        <Pagination
          page={page}
          totalItems={sortedItems.length}
          onChange={setPage}
        />
      )}
    </div>
  );
}

export function SectionHeader({
  title,
  icon,
  color,
  action,
}: {
  title: string;
  icon?: string;
  color?: string;
  action?: React.ReactNode;
}): React.ReactElement {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        flexWrap: "wrap",
        rowGap: "10px",
        paddingBottom: "14px",
        borderBottom: "1px solid var(--border-color)",
        marginBottom: "16px",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
        {icon && (
          <div
            style={{
              width: "26px",
              height: "26px",
              borderRadius: "8px",
              background: withAlpha(color ?? "hsl(211,100%,50%)", 0.14),
              border: `1px solid ${withAlpha(color ?? "hsl(211,100%,50%)", 0.28)}`,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: "13px",
              flexShrink: 0,
            }}
          >
            {icon}
          </div>
        )}
        <h3
          style={{
            fontSize: "13.5px",
            fontWeight: 700,
            color: "var(--text-primary)",
            letterSpacing: "0.01em",
            margin: 0,
          }}
        >
          {title}
        </h3>
      </div>
      {action}
    </div>
  );
}

// Card wrapper — data-panel with a colored top accent bar so panels read as
// distinct sections at a glance instead of a stack of identical gray boxes.
export function Card({
  accentColor,
  style,
  children,
}: {
  accentColor: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div
      className="data-panel"
      style={{
        padding: "20px",
        marginBottom: 0,
        borderTop: `3px solid ${accentColor}`,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

// ── main Dashboard ────────────────────────────────────────────────────────────

export function Dashboard(): React.ReactElement {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { getTypeById } = useEntityTypes();
  const { data: identity } = useGetIdentity<{ name: string }>();
  // "View as subordinate" (docs/specs/my-org-view.md R9): reached via /dashboard/team/:userId,
  // a manager reading a report's own dashboard. Absent on the normal /dashboard route.
  const { userId: viewAsUserId } = useParams<{ userId?: string }>();
  const isViewingAs = Boolean(viewAsUserId);
  const [view, setView] = useState<MyView>(EMPTY_VIEW);
  const [loading, setLoading] = useState(true);
  const [recentNotifications, setRecentNotifications] = useState<
    NotificationItem[]
  >([]);
  const [unreadCount, setUnreadCount] = useState(0);
  // My Org View toggle (docs/specs/my-org-view.md R1/R4). A cheap capability probe gates
  // the toggle; the full payload is loaded only after selection. This state remains isolated
  // from My View failures and is disabled entirely while viewing as a subordinate.
  const [activeTab, setActiveTab] = useState<"my" | "org">("my");
  const { view: orgView, loading: orgViewLoading } = useOrgView(
    !isViewingAs,
    activeTab === "org",
  );

  useEffect(() => {
    if (activeTab === "org" && !orgView.hasReports && !orgViewLoading) {
      setActiveTab("my");
    }
  }, [activeTab, orgView.hasReports, orgViewLoading]);

  useEffect(() => {
    const endpoint = viewAsUserId
      ? `${API_URL}/dashboard/team-member-view/${encodeURIComponent(viewAsUserId)}`
      : `${API_URL}/dashboard/my-view`;
    // Switching report (/dashboard/team/A -> /B) must not show A's data under B: drop the old
    // view at once and ignore a response that arrives after the route changed.
    let cancelled = false;
    setLoading(true);
    setView(EMPTY_VIEW);
    fetchWithAuth(endpoint)
      .then((res) => {
        if (cancelled) return;
        const data = (res as { data?: MyView }).data;
        setView(data ?? EMPTY_VIEW);
      })
      .catch(() => {
        if (!cancelled) setView(EMPTY_VIEW);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [viewAsUserId]);

  useEffect(() => {
    // Notifications are always the CALLER's own inbox; showing them on a report's dashboard
    // would look like the report's, so skip them while viewing-as.
    if (isViewingAs) {
      setRecentNotifications([]);
      setUnreadCount(0);
      return;
    }
    let cancelled = false;
    listNotifications()
      .then(async (list) => {
        const count =
          list.nextCursor === null
            ? list.data.filter((n) => !n.read).length
            : await getUnreadCount();
        if (cancelled) return;
        setRecentNotifications(list.data.slice(0, 5));
        setUnreadCount(count);
      })
      .catch(() => {
        if (!cancelled) {
          setRecentNotifications([]);
          setUnreadCount(0);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isViewingAs]);

  const firstName = (identity?.name ?? "there").split(" ")[0] ?? "there";

  const totalTickets = useMemo(
    () => view.workflows.reduce((sum, w) => sum + w.total, 0),
    [view.workflows],
  );
  const overdueCount = useMemo(
    () => view.dueDates.items.filter((i) => i.isOverdue).length,
    [view.dueDates.items],
  );
  const dueThisWeekCount = useMemo(
    () =>
      view.dueDates.items.filter(
        (i) => !i.isOverdue && daysUntil(i.dueDate) <= 7,
      ).length,
    [view.dueDates.items],
  );
  const atRiskCount = view.slaRisk.totalQualifying;

  const stateMix = useMemo(
    () => buildStateMix(view.workflows),
    [view.workflows],
  );
  // Flat across every workflow, INCLUDING tickets with no due_date at all —
  // sourced from view.tickets (not view.dueDates, which only covers the
  // has-a-due-date subset). Already sorted overdue-first / soonest-first /
  // undated-last by the API (see buildTicketsSection in my-view.ts); split
  // here purely for the two-table UI, not merged with SLA risk (§V: never
  // merge the two signals).
  const overdueTickets = useMemo(
    () => view.tickets.items.filter((i) => i.isOverdue),
    [view.tickets.items],
  );
  // 7-day window, matching the "Due This Week" KPI tile's own count above —
  // distinct from the (now-removed) 2-day "due-soon" tab this replaced.
  const dueThisWeekTickets = useMemo(
    () =>
      view.tickets.items.filter(
        (i) => !i.isOverdue && i.dueDate !== null && daysUntil(i.dueDate) <= 7,
      ),
    [view.tickets.items],
  );
  // SLA risk stays a separate signal from due dates (§V: never merge the
  // two into one score/list) — this only cross-references ids to filter the
  // *ticket list* by "is this ticket also flagged at risk", it doesn't fold
  // risk data into the ticket rows themselves.
  const slaRiskIds = useMemo(
    () => new Set(view.slaRisk.items.map((i) => i.entityId)),
    [view.slaRisk.items],
  );
  const atRiskTickets = useMemo(
    () => view.tickets.items.filter((i) => slaRiskIds.has(i.entityId)),
    [view.tickets.items, slaRiskIds],
  );
  const [ticketFilter, setTicketFilter] = useState<TicketFilter>("all");
  const [ticketSearch, setTicketSearch] = useState("");
  const filteredTickets = useMemo(() => {
    const base =
      ticketFilter === "overdue"
        ? overdueTickets
        : ticketFilter === "due-week"
          ? dueThisWeekTickets
          : ticketFilter === "at-risk"
            ? atRiskTickets
            : view.tickets.items;
    const query = ticketSearch.trim().toLowerCase();
    if (!query) return base;
    return base.filter((t) => t.title.toLowerCase().includes(query));
  }, [
    ticketFilter,
    ticketSearch,
    overdueTickets,
    dueThisWeekTickets,
    atRiskTickets,
    view.tickets.items,
  ]);
  const maxWorkflowTotal = useMemo(
    () => Math.max(1, ...view.workflows.map((w) => w.total)),
    [view.workflows],
  );

  function openWorkflow(workflowName: string): void {
    // R6 — reuses /records's existing filter-chip contract exactly (§V): the
    // "assigned to me" chip is the closest existing equivalent to a
    // workflow+assigned-to-me filter for a workflow-level (not per-ticket) drill-down.
    void navigate(
      `/workflows/${toWorkflowSlug(workflowName)}/records?filter=assigned`,
    );
  }

  function openRecord(entityTypeId: string, entityId: string): void {
    const type = getTypeById(entityTypeId);
    if (!type) return;
    void navigate(
      `/records/${toTypeSlug(type.plural || type.name)}/${entityId}`,
    );
  }

  function openAdminWorkflow(workflowName: string): void {
    void navigate(`/workflows/${toWorkflowSlug(workflowName)}`);
  }

  function openNotification(n: NotificationItem): void {
    void markNotificationRead(n.id);
    setRecentNotifications((prev) =>
      prev.map((x) => (x.id === n.id ? { ...x, read: true } : x)),
    );
    setUnreadCount((prev) => (n.read ? prev : Math.max(0, prev - 1)));
    if (n.link) void navigate(n.link);
  }

  // R11 — saved_views has no consumer UI anywhere in admin-ui yet (no page
  // applies a saved filterConfig from a URL param), so this is a best-effort
  // quick link to the general records page rather than a true "apply this
  // view" deep link. Building that is future work, not part of this pass.
  function openSavedView(): void {
    void navigate("/records");
  }

  const hasWorkload = view.workflows.length > 0;
  const needsAttentionCount = overdueTickets.length + view.slaRisk.items.length;
  const viewingAsName = view.targetUser?.name ?? viewAsUserId ?? "";
  const headerInitial = isViewingAs
    ? (viewingAsName.charAt(0) || "?").toUpperCase()
    : firstName.charAt(0).toUpperCase();

  return (
    <div className="dash-page">
      {/* "View as subordinate" banner (R9): always first in this mode, so it can't be mistaken
          for the manager's own dashboard. Read-only: nothing here acts as the report. */}
      {isViewingAs && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "12px",
            padding: "10px 16px",
            borderRadius: "var(--radius-md)",
            background: "hsla(185,80%,40%,.12)",
            border: "1px solid hsla(185,80%,40%,.3)",
            marginBottom: "16px",
            fontSize: "13px",
            color: "var(--text-primary)",
          }}
        >
          <span>{t("dashboard.viewingAs", { name: viewingAsName })}</span>
          <Button
            variant="secondary"
            onClick={() => void navigate("/dashboard")}
          >
            {t("dashboard.backToMyDashboard")}
          </Button>
        </div>
      )}

      {!isViewingAs && <ApiKeyExpiryBanner />}

      {isViewingAs && view.truncated && (
        <div
          role="status"
          style={{
            padding: "10px 14px",
            marginBottom: "16px",
            borderRadius: "8px",
            border: "1px solid hsla(35,90%,50%,.35)",
            background: "hsla(35,90%,50%,.1)",
            color: "var(--text-secondary)",
            fontSize: "13px",
          }}
        >
          {t("dashboard.truncatedWarning")}
        </div>
      )}

      {/* ── header ────────────────────────────────────────────────────────── */}
      <div
        className="dash-header"
        style={{
          background: "var(--accent-gradient)",
          borderRadius: "var(--radius-md)",
          padding: "22px 26px",
          marginBottom: "20px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "16px",
          boxShadow: "0 8px 24px hsla(175,70%,44%,.25)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
          <div
            style={{
              width: "48px",
              height: "48px",
              borderRadius: "50%",
              background: "hsla(0,0%,100%,.2)",
              border: "1px solid hsla(0,0%,100%,.35)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: "18px",
              fontWeight: 800,
              color: "var(--on-accent)",
              flexShrink: 0,
            }}
          >
            {headerInitial}
          </div>
          <div>
            <div
              style={{
                fontSize: "11px",
                fontWeight: 700,
                color: "var(--on-accent)",
                textTransform: "uppercase",
                letterSpacing: "0.08em",
                marginBottom: "3px",
              }}
            >
              {isViewingAs
                ? t("dashboard.teamMemberDashboard")
                : t("dashboard.myDashboard")}
            </div>
            <h2
              style={{
                fontSize: "21px",
                fontWeight: 800,
                fontFamily: "var(--font-heading)",
                color: "var(--on-accent)",
                margin: 0,
              }}
            >
              {isViewingAs ? viewingAsName : `Hi ${firstName}`}
            </h2>
          </div>
        </div>
        <div
          className="dash-header-actions"
          style={{
            display: "flex",
            alignItems: "center",
            gap: "8px",
            padding: "8px 16px",
            borderRadius: "999px",
            background: "hsla(0,0%,100%,.1)",
            border: "1px solid hsla(0,0%,100%,.3)",
            fontSize: "13px",
            fontWeight: 700,
            color: "var(--on-accent)",
          }}
        >
          <span style={{ fontSize: "15px" }}>
            {loading ? "⏳" : needsAttentionCount > 0 ? "🔔" : "✅"}
          </span>
          {loading
            ? t("dashboard.loadingWork")
            : needsAttentionCount > 0
              ? t("dashboard.needsAttention", { count: needsAttentionCount })
              : t("dashboard.allCaughtUp")}
        </div>
      </div>

      {/* My Org View pill toggle (R1, R4): shown only when the caller has reports, whatever
          their role. Switches the body below in place; no route change. */}
      {!isViewingAs && orgView.hasReports && (
        <div
          style={{
            display: "flex",
            justifyContent: "center",
            marginBottom: "20px",
          }}
        >
          <div
            style={{
              position: "relative",
              display: "inline-flex",
              padding: "4px",
              borderRadius: "999px",
              border: `1px solid ${TOKENS.borderColor}`,
              background: "rgba(255,255,255,0.03)",
            }}
          >
            <div
              aria-hidden="true"
              style={{
                position: "absolute",
                top: "4px",
                bottom: "4px",
                left: "4px",
                width: "calc(50% - 4px)",
                borderRadius: "999px",
                background: "var(--accent-gradient)",
                boxShadow: "0 2px 10px hsla(175,70%,44%,.35)",
                transform:
                  activeTab === "org" ? "translateX(100%)" : "translateX(0)",
                transition: "transform .25s cubic-bezier(.4,0,.2,1)",
              }}
            />
            {(
              [
                { key: "my", label: t("dashboard.myView") },
                { key: "org", label: t("dashboard.orgView") },
              ] as const
            ).map((tab) => {
              const isActive = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setActiveTab(tab.key)}
                  style={{
                    position: "relative",
                    zIndex: 1,
                    minWidth: "120px",
                    padding: "7px 16px",
                    borderRadius: "999px",
                    border: "none",
                    background: "transparent",
                    fontSize: "13px",
                    fontWeight: 700,
                    cursor: "pointer",
                    color: isActive ? "var(--on-accent)" : TOKENS.textSecondary,
                    transition: "color .2s ease",
                  }}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {!isViewingAs && activeTab === "org" && orgView.hasReports ? (
        <OrgDashboardBody
          view={orgView}
          loading={orgViewLoading}
          onOpenRecord={openRecord}
        />
      ) : (
        <>
          {/* ── KPI strip ───────────────────────────────────────────────── */}
          <div
            className="dash-kpi"
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
              gap: "14px",
              marginBottom: "20px",
            }}
          >
            <KpiTile
              label={t("dashboard.myTickets")}
              value={loading ? 0 : totalTickets}
              icon="📋"
              color="hsl(211,100%,45%)"
              active={ticketFilter === "all"}
              onClick={() => setTicketFilter("all")}
            />
            <KpiTile
              label={t("dashboard.dueThisWeek")}
              value={loading ? 0 : dueThisWeekCount}
              icon="📅"
              color="hsl(35,90%,50%)"
              active={ticketFilter === "due-week"}
              onClick={() => setTicketFilter("due-week")}
            />
            <KpiTile
              label={t("dashboard.overdue")}
              value={loading ? 0 : overdueCount}
              icon="⏰"
              color="hsl(350,80%,60%)"
              active={ticketFilter === "overdue"}
              onClick={() => setTicketFilter("overdue")}
            />
            <KpiTile
              label={t("dashboard.atSlaRisk")}
              value={loading ? 0 : atRiskCount}
              icon="⚠️"
              color="hsl(340,80%,58%)"
              active={ticketFilter === "at-risk"}
              onClick={() => setTicketFilter("at-risk")}
            />
          </div>

          {/* ── My Tickets — flat across every workflow (not grouped), whether or
          not they have a due date. Filtered by which KPI tile above is
          active (My Tickets / Due This Week / Overdue / At SLA Risk) rather
          than a separate tab strip — the tiles ARE the filter control.
          Clicking a row goes straight to the ticket's detail page. ──────── */}
          <Card
            accentColor="hsl(211,100%,50%)"
            style={{ marginBottom: "20px" }}
          >
            <SectionHeader
              title={t("dashboard.myTickets")}
              icon="📋"
              color="hsl(211,100%,50%)"
              action={
                <input
                  type="text"
                  value={ticketSearch}
                  onChange={(e) => setTicketSearch(e.target.value)}
                  placeholder={t("dashboard.searchByTitle")}
                  style={{
                    fontSize: "12px",
                    padding: "6px 12px",
                    borderRadius: "999px",
                    border: "1px solid var(--border-color)",
                    background: "var(--bg-secondary)",
                    color: "var(--text-primary)",
                    width: "180px",
                    maxWidth: "100%",
                  }}
                />
              }
            />
            <TicketDueDateTable
              items={filteredTickets}
              unavailable={view.tickets.unavailable}
              loading={loading}
              emptyLabel={
                ticketSearch.trim()
                  ? t("dashboard.noTicketsSearch")
                  : ticketFilter === "overdue"
                    ? t("dashboard.nothingOverdue")
                    : ticketFilter === "due-week"
                      ? t("dashboard.nothingDueThisWeek")
                      : ticketFilter === "at-risk"
                        ? t("dashboard.nothingOverSla")
                        : t("dashboard.noTicketsYet")
              }
              onOpen={openRecord}
            />
            {!loading &&
              ticketFilter === "all" &&
              !ticketSearch.trim() &&
              view.tickets.totalQualifying > filteredTickets.length && (
                <div
                  style={{
                    fontSize: "12px",
                    color: "var(--text-muted)",
                    textAlign: "center",
                    marginTop: "12px",
                  }}
                >
                  {t("dashboard.showingOf", {
                    shown: filteredTickets.length,
                    total: view.tickets.totalQualifying,
                  })}
                </div>
              )}
          </Card>

          {/* ── two-column body ───────────────────────────────────────────────── */}
          <div
            className="dash-body"
            style={{
              display: "grid",
              gridTemplateColumns: "1.1fr 0.9fr",
              gap: "20px",
            }}
          >
            {/* left column — workload + status mix */}
            <div
              style={{ display: "flex", flexDirection: "column", gap: "20px" }}
            >
              <Card accentColor="hsl(265,84%,60%)">
                <SectionHeader
                  title={t("dashboard.myWorkload")}
                  icon="📊"
                  color="hsl(265,84%,60%)"
                />
                {loading ? (
                  <SkeletonRows count={3} />
                ) : !hasWorkload ? (
                  <div
                    style={{
                      fontSize: "13px",
                      fontWeight: 700,
                      color: "var(--text-muted)",
                    }}
                  >
                    {t("dashboard.zeroWorkflows")}
                  </div>
                ) : (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: "2px",
                    }}
                  >
                    {view.workflows.map((wf, i) => (
                      <WorkloadBar
                        key={wf.workflowId}
                        workflow={wf}
                        maxTotal={maxWorkflowTotal}
                        color={
                          CATEGORY_COLORS[i % CATEGORY_COLORS.length] ??
                          OTHER_COLOR
                        }
                        onClick={() => openWorkflow(wf.workflowName)}
                      />
                    ))}
                  </div>
                )}
              </Card>

              <Card accentColor="hsl(150,75%,40%)">
                <SectionHeader
                  title={t("dashboard.statusMix")}
                  icon="🧩"
                  color="hsl(150,75%,40%)"
                />
                {loading ? (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "22px",
                    }}
                  >
                    <Skeleton height="120px" width="120px" round />
                    <div style={{ flex: 1 }}>
                      <SkeletonRows count={3} />
                    </div>
                  </div>
                ) : (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: "22px",
                    }}
                  >
                    {/* Donut already renders a full grey ring with a literal
                        "0" center label when segments total 0 - no separate
                        empty-state branch needed. */}
                    <Donut segments={stateMix} />
                    <div style={{ flex: "1 1 160px", minWidth: 0 }}>
                      <Legend segments={stateMix} />
                    </div>
                  </div>
                )}
              </Card>
            </div>

            {/* right column — SLA risk (kept separate from due dates — §V: the
            two are different signals, never merged into one score/list) ──── */}
            <Card accentColor="hsl(340,80%,58%)">
              <SectionHeader
                title={t("dashboard.slaRisk")}
                icon="⚠️"
                color="hsl(340,80%,58%)"
                action={
                  <span
                    style={{
                      fontSize: "10px",
                      fontWeight: 700,
                      padding: "2px 8px",
                      borderRadius: "20px",
                      background: "hsla(340,80%,58%,.12)",
                      color: "hsl(340,80%,58%)",
                      border: "1px solid hsla(340,80%,58%,.25)",
                    }}
                  >
                    {view.slaRisk.totalQualifying}
                  </span>
                }
              />
              {view.slaRisk.unavailable ? (
                <div style={{ fontSize: "13px", color: "var(--text-muted)" }}>
                  {t("dashboard.tempUnavailable")}
                </div>
              ) : loading ? (
                <SkeletonRows count={3} />
              ) : view.slaRisk.items.length === 0 ? (
                <div style={{ fontSize: "13px", color: "var(--text-muted)" }}>
                  {t("dashboard.nothingOverSla")}
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column" }}>
                  {view.slaRisk.items.map((s, idx) => (
                    <div
                      key={s.entityId}
                      onClick={() => openRecord(s.entityTypeId, s.entityId)}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "10px",
                        padding: "9px 4px",
                        borderBottom:
                          idx < view.slaRisk.items.length - 1
                            ? "1px solid var(--border-color)"
                            : "none",
                        cursor: "pointer",
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div
                          style={{
                            fontSize: "13px",
                            color: "var(--text-primary)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {s.title}
                        </div>
                        <div
                          style={{
                            fontSize: "11px",
                            color: "var(--text-muted)",
                          }}
                        >
                          {s.stateName}
                        </div>
                      </div>
                      <span
                        style={{
                          fontSize: "11px",
                          fontWeight: 700,
                          color: slaSeverityColor(s.hoursOver),
                          whiteSpace: "nowrap",
                          flexShrink: 0,
                        }}
                      >
                        {formatHoursOver(s.hoursOver)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </div>

          {/* ── v1.1 widgets — rendered for the caller's own dashboard, not when viewing a
          report (R9: personal-workspace items, empty by design for a subordinate). Each
          card shows a 0 value in its body when its own list is empty. ─────────── */}
          {!isViewingAs && (
            <div
              className="dash-body"
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
                gap: "20px",
                marginTop: "20px",
              }}
            >
              <Card accentColor="hsl(211,100%,50%)">
                <SectionHeader
                  title={t("dashboard.notifications")}
                  icon="🔔"
                  color="hsl(211,100%,50%)"
                  action={
                    <span
                      style={{
                        fontSize: "10px",
                        fontWeight: 700,
                        padding: "2px 8px",
                        borderRadius: "20px",
                        background: "hsla(211,100%,50%,.12)",
                        color: "hsl(211,100%,45%)",
                        border: "1px solid hsla(211,100%,50%,.25)",
                      }}
                    >
                      {t("dashboard.unreadCount", { count: unreadCount })}
                    </span>
                  }
                />
                {recentNotifications.length === 0 ? (
                  <div
                    style={{
                      fontSize: "13px",
                      fontWeight: 700,
                      color: "var(--text-muted)",
                    }}
                  >
                    {t("dashboard.zeroNotifications")}
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column" }}>
                    {recentNotifications.map((n, idx) => (
                      <div
                        key={n.id}
                        onClick={() => openNotification(n)}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "10px",
                          padding: "9px 4px",
                          borderBottom:
                            idx < recentNotifications.length - 1
                              ? "1px solid var(--border-color)"
                              : "none",
                          cursor: "pointer",
                        }}
                      >
                        {!n.read && (
                          <div
                            style={{
                              width: "7px",
                              height: "7px",
                              borderRadius: "50%",
                              background: "hsl(211,100%,50%)",
                              flexShrink: 0,
                            }}
                          />
                        )}
                        <div
                          style={{
                            flex: 1,
                            minWidth: 0,
                            marginLeft: n.read ? "17px" : 0,
                          }}
                        >
                          <div
                            style={{
                              fontSize: "13px",
                              color: "var(--text-primary)",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {n.title}
                          </div>
                        </div>
                        <span
                          style={{
                            fontSize: "11px",
                            color: "var(--text-muted)",
                            whiteSpace: "nowrap",
                            flexShrink: 0,
                          }}
                        >
                          {relativeTime(n.createdAt)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </Card>

              <Card accentColor="hsl(185,80%,40%)">
                <SectionHeader
                  title={t("dashboard.workflowsIAdminister")}
                  icon="🛡️"
                  color="hsl(185,80%,40%)"
                />
                {view.adminWorkflows.length === 0 ? (
                  <div
                    style={{
                      fontSize: "13px",
                      fontWeight: 700,
                      color: "var(--text-muted)",
                    }}
                  >
                    {t("dashboard.zeroWorkflows")}
                  </div>
                ) : (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: "2px",
                    }}
                  >
                    {view.adminWorkflows.map((wf) => (
                      <div
                        key={wf.workflowId}
                        onClick={() => openAdminWorkflow(wf.workflowName)}
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          padding: "9px 4px",
                          cursor: "pointer",
                          fontSize: "13px",
                          color: "var(--text-primary)",
                        }}
                      >
                        <span
                          style={{
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {wf.workflowName}
                        </span>
                        <span
                          style={{
                            color: "var(--text-muted)",
                            flexShrink: 0,
                          }}
                        >
                          →
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </Card>

              <Card accentColor="hsl(35,90%,50%)">
                <SectionHeader
                  title={t("dashboard.awaitingApproval")}
                  icon="✋"
                  color="hsl(35,90%,50%)"
                  action={
                    <span
                      style={{
                        fontSize: "10px",
                        fontWeight: 700,
                        padding: "2px 8px",
                        borderRadius: "20px",
                        background: "hsla(35,90%,50%,.12)",
                        color: "var(--warning)",
                        border: "1px solid hsla(35,90%,50%,.25)",
                      }}
                    >
                      {view.pendingApprovals.totalQualifying}
                    </span>
                  }
                />
                {view.pendingApprovals.unavailable ? (
                  <div style={{ fontSize: "13px", color: "var(--text-muted)" }}>
                    {t("dashboard.tempUnavailable")}
                  </div>
                ) : view.pendingApprovals.items.length === 0 ? (
                  <div
                    style={{
                      fontSize: "13px",
                      fontWeight: 700,
                      color: "var(--text-muted)",
                    }}
                  >
                    {t("dashboard.zeroPendingApprovals")}
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column" }}>
                    {view.pendingApprovals.items.map((a, idx) => (
                      <div
                        key={a.requestId}
                        onClick={() => openRecord(a.entityTypeId, a.entityId)}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "10px",
                          padding: "9px 4px",
                          borderBottom:
                            idx < view.pendingApprovals.items.length - 1
                              ? "1px solid var(--border-color)"
                              : "none",
                          cursor: "pointer",
                        }}
                      >
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div
                            style={{
                              fontSize: "13px",
                              color: "var(--text-primary)",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {a.title}
                          </div>
                          <div
                            style={{
                              fontSize: "11px",
                              color: "var(--text-muted)",
                            }}
                          >
                            {a.workflowName} · requested{" "}
                            {a.requestedLevel.replace("_", " ")}
                          </div>
                        </div>
                        <span
                          style={{
                            fontSize: "11px",
                            color: "var(--text-muted)",
                            whiteSpace: "nowrap",
                            flexShrink: 0,
                          }}
                        >
                          {relativeTime(a.createdAt)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </Card>

              <Card accentColor="hsl(265,84%,60%)">
                <SectionHeader
                  title={t("dashboard.savedViews")}
                  icon="⭐"
                  color="hsl(265,84%,60%)"
                />
                {view.savedViews.length === 0 ? (
                  <div
                    style={{
                      fontSize: "13px",
                      fontWeight: 700,
                      color: "var(--text-muted)",
                    }}
                  >
                    {t("dashboard.zeroSavedViews")}
                  </div>
                ) : (
                  <div
                    style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}
                  >
                    {view.savedViews.map((v) => (
                      <span
                        key={v.id}
                        onClick={openSavedView}
                        style={{
                          fontSize: "12px",
                          fontWeight: 600,
                          padding: "6px 12px",
                          borderRadius: "999px",
                          background: "var(--bg-tertiary)",
                          color: "var(--text-secondary)",
                          cursor: "pointer",
                        }}
                      >
                        {v.name}
                      </span>
                    ))}
                  </div>
                )}
              </Card>
            </div>
          )}
        </>
      )}
    </div>
  );
}
