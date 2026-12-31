import type React from "react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { fetchWithAuth, API_URL } from "../lib/api.js";
import "./overview.css";

/**
 * Staff overview (docs/specs/overview-dashboard.md): one page of tiles and charts for the people who run the
 * work. Every number comes from GET /dashboard/overview, so the page downloads no records to count them.
 * Charts are loaded with this route only (lazy-routes.ts).
 */

const PERIODS = [7, 14, 30, 90] as const;
type Period = (typeof PERIODS)[number];

export interface OverviewData {
  days: number;
  workflowId: string | null;
  workflows: Array<{ id: string; name: string }>;
  kpis: {
    open: number;
    overdue: number;
    created: { current: number; previous: number };
    resolved: { current: number; previous: number };
    avgResolutionHours: number | null;
  };
  series: Array<{ day: string; created: number; resolved: number }>;
  byState: Array<{
    label: string;
    color: string | null;
    isTerminal: boolean;
    count: number;
  }>;
  bySeverity: Array<{ severity: string; count: number }>;
  aging: Array<{ bucket: string; count: number }>;
  workload: Array<{
    userId: string | null;
    name: string | null;
    count: number;
  }>;
}

const ACCENT = "var(--accent-primary, #6d5dfc)";
const GOOD = "#10b981";
const SEVERITY_COLORS: Record<string, string> = {
  critical: "#dc2626",
  high: "#f97316",
  medium: "#eab308",
  low: "#22c55e",
  unset: "#94a3b8",
};
const AGING_COLORS = ["#22c55e", "#84cc16", "#eab308", "#f97316", "#dc2626"];
const SEVERITY_ORDER = ["critical", "high", "medium", "low", "unset"];

/** Whole-number change against the previous period, or null when there is nothing to compare. */
export function changeVersus(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return Math.round(((current - previous) / previous) * 100);
}

function hoursLabel(hours: number, t: TFunction): string {
  return hours >= 48
    ? t("overview.days", { value: Math.round((hours / 24) * 10) / 10 })
    : t("overview.hours", { value: hours });
}

function Tile(props: {
  label: string;
  value: string;
  accent?: string;
  change?: { current: number; previous: number; days: number } | undefined;
  hint?: string | undefined;
}): React.ReactElement {
  const { t } = useTranslation();
  const pct = props.change
    ? changeVersus(props.change.current, props.change.previous)
    : null;
  return (
    <div className="overview-tile" data-testid="overview-tile">
      <p className="overview-tile-label">{props.label}</p>
      <p
        className="overview-tile-value"
        style={props.accent ? { color: props.accent } : undefined}
      >
        {props.value}
      </p>
      {props.change && (
        <p className="overview-tile-change">
          {pct === null
            ? props.change.previous === 0 && props.change.current === 0
              ? t("overview.noChange")
              : t("overview.noPrevious")
            : t("overview.versus", {
                change: `${pct > 0 ? "+" : ""}${pct}%`,
                days: props.change.days,
              })}
        </p>
      )}
      {props.hint && <p className="overview-tile-change">{props.hint}</p>}
    </div>
  );
}

function ChartCard(props: {
  title: string;
  summary: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <section className="overview-card">
      <h2 className="overview-card-title">{props.title}</h2>
      <div
        className="overview-chart"
        role="img"
        aria-label={`${props.title}. ${props.summary}`}
      >
        {props.children}
      </div>
    </section>
  );
}

export function Overview(): React.ReactElement {
  const { t, i18n } = useTranslation();
  const [days, setDays] = useState<Period>(30);
  const [workflowId, setWorkflowId] = useState("");
  const [data, setData] = useState<OverviewData | null>(null);
  const [error, setError] = useState<"forbidden" | "failed" | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const query = new URLSearchParams({ days: String(days) });
    if (workflowId) query.set("workflowId", workflowId);
    fetchWithAuth(`${API_URL}/dashboard/overview?${query.toString()}`)
      .then((res) => {
        if (cancelled) return;
        setData((res as { data: OverviewData }).data);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const status = (err as { status?: number }).status;
        setError(status === 403 ? "forbidden" : "failed");
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [days, workflowId, attempt]);

  const dayFormat = new Intl.DateTimeFormat(i18n.language, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  const number = new Intl.NumberFormat(i18n.language);

  const header = (
    <header className="overview-header">
      <div>
        <h1 className="page-title">{t("overview.title")}</h1>
        <p className="overview-subtitle">{t("overview.subtitle")}</p>
      </div>
      <div className="overview-controls">
        <label>
          <span className="form-label">{t("overview.period")}</span>
          <select
            className="form-input"
            value={days}
            onChange={(e) => setDays(Number(e.target.value) as Period)}
          >
            {PERIODS.map((p) => (
              <option key={p} value={p}>
                {t("overview.lastDays", { n: p })}
              </option>
            ))}
          </select>
        </label>
        {data && data.workflows.length > 1 && (
          <label>
            <span className="form-label">{t("overview.workflow")}</span>
            <select
              className="form-input"
              value={workflowId}
              onChange={(e) => setWorkflowId(e.target.value)}
            >
              <option value="">{t("overview.allWorkflows")}</option>
              {data.workflows.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
    </header>
  );

  if (error === "forbidden") {
    return (
      <div className="overview">
        {header}
        <p role="alert" className="overview-message">
          {t("overview.forbidden")}
        </p>
      </div>
    );
  }
  if (error === "failed") {
    return (
      <div className="overview">
        {header}
        <p role="alert" className="overview-message">
          {t("overview.failed")}{" "}
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setAttempt((a) => a + 1)}
          >
            {t("overview.retry")}
          </button>
        </p>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="overview">
        {header}
        <p className="overview-message" aria-live="polite">
          {loading ? t("overview.loading") : ""}
        </p>
      </div>
    );
  }

  const total = data.byState.reduce((sum, s) => sum + s.count, 0);
  if (total === 0) {
    return (
      <div className="overview">
        {header}
        <p className="overview-message">{t("overview.empty")}</p>
      </div>
    );
  }

  const { kpis } = data;
  const trend = data.series.map((d) => ({
    ...d,
    label: dayFormat.format(new Date(`${d.day}T00:00:00Z`)),
  }));
  const severity = SEVERITY_ORDER.flatMap((key) => {
    const row = data.bySeverity.find((s) => s.severity === key);
    return row ? [{ ...row, name: t(`overview.severity.${key}`) }] : [];
  });
  const aging = data.aging.map((a, i) => ({
    ...a,
    name: t(`overview.aging.${a.bucket}`),
    color: AGING_COLORS[i] ?? ACCENT,
  }));
  const workload = data.workload.map((w) => ({
    ...w,
    label: w.name ?? w.userId ?? t("overview.unassigned"),
  }));

  return (
    <div className="overview" aria-busy={loading}>
      {header}

      <div className="overview-tiles">
        <Tile label={t("overview.open")} value={number.format(kpis.open)} />
        <Tile
          label={t("overview.overdue")}
          value={number.format(kpis.overdue)}
          accent={kpis.overdue > 0 ? "#dc2626" : GOOD}
        />
        <Tile
          label={t("overview.created")}
          value={number.format(kpis.created.current)}
          change={{ ...kpis.created, days }}
        />
        <Tile
          label={t("overview.resolved")}
          value={number.format(kpis.resolved.current)}
          change={{ ...kpis.resolved, days }}
        />
        <Tile
          label={t("overview.avgResolution")}
          value={
            kpis.avgResolutionHours === null
              ? "—"
              : hoursLabel(kpis.avgResolutionHours, t)
          }
        />
      </div>

      <div className="overview-grid">
        <ChartCard
          title={t("overview.trend")}
          summary={t("overview.trendSummary", {
            created: kpis.created.current,
            resolved: kpis.resolved.current,
            days,
          })}
        >
          <ResponsiveContainer width="100%" height={260}>
            <AreaChart
              data={trend}
              margin={{ top: 8, right: 12, left: -12, bottom: 0 }}
            >
              <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.25} />
              <XAxis dataKey="label" minTickGap={24} tick={{ fontSize: 11 }} />
              <YAxis allowDecimals={false} tick={{ fontSize: 11 }} width={36} />
              <Tooltip />
              <Legend />
              <Area
                type="monotone"
                dataKey="created"
                name={t("overview.created")}
                stroke={ACCENT}
                fill={ACCENT}
                fillOpacity={0.18}
                isAnimationActive={false}
              />
              <Area
                type="monotone"
                dataKey="resolved"
                name={t("overview.resolved")}
                stroke={GOOD}
                fill={GOOD}
                fillOpacity={0.18}
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard
          title={t("overview.byState")}
          summary={data.byState.map((s) => `${s.label} ${s.count}`).join(", ")}
        >
          <ResponsiveContainer
            width="100%"
            height={Math.max(200, data.byState.length * 40)}
          >
            <BarChart
              data={data.byState}
              layout="vertical"
              margin={{ left: 8, right: 16 }}
            >
              <XAxis
                type="number"
                allowDecimals={false}
                tick={{ fontSize: 11 }}
              />
              <YAxis
                type="category"
                dataKey="label"
                width={96}
                tick={{ fontSize: 12 }}
              />
              <Tooltip />
              <Bar
                dataKey="count"
                name={t("overview.records")}
                isAnimationActive={false}
              >
                {data.byState.map((s, i) => (
                  // The list is replaced as a whole, so the position is stable; the label alone can repeat.
                  <Cell key={`${s.label}:${i}`} fill={s.color ?? ACCENT} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard
          title={t("overview.bySeverity")}
          summary={severity.map((s) => `${s.name} ${s.count}`).join(", ")}
        >
          <ResponsiveContainer width="100%" height={260}>
            <PieChart>
              <Pie
                data={severity}
                dataKey="count"
                nameKey="name"
                innerRadius={52}
                outerRadius={88}
                paddingAngle={2}
                isAnimationActive={false}
              >
                {severity.map((s) => (
                  <Cell
                    key={s.severity}
                    fill={SEVERITY_COLORS[s.severity] ?? ACCENT}
                  />
                ))}
              </Pie>
              <Tooltip />
              <Legend />
            </PieChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard
          title={t("overview.agingTitle")}
          summary={aging.map((a) => `${a.name} ${a.count}`).join(", ")}
        >
          <ResponsiveContainer width="100%" height={260}>
            <BarChart
              data={aging}
              margin={{ top: 8, right: 12, left: -12, bottom: 0 }}
            >
              <CartesianGrid
                strokeDasharray="3 3"
                strokeOpacity={0.25}
                vertical={false}
              />
              <XAxis dataKey="name" tick={{ fontSize: 11 }} interval={0} />
              <YAxis allowDecimals={false} tick={{ fontSize: 11 }} width={36} />
              <Tooltip />
              <Bar
                dataKey="count"
                name={t("overview.open")}
                isAnimationActive={false}
              >
                {aging.map((a) => (
                  <Cell key={a.bucket} fill={a.color} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard
          title={t("overview.workload")}
          summary={workload.map((w) => `${w.label} ${w.count}`).join(", ")}
        >
          <ResponsiveContainer
            width="100%"
            height={Math.max(200, workload.length * 38)}
          >
            <BarChart
              data={workload}
              layout="vertical"
              margin={{ left: 8, right: 16 }}
            >
              <XAxis
                type="number"
                allowDecimals={false}
                tick={{ fontSize: 11 }}
              />
              <YAxis
                type="category"
                dataKey="label"
                width={96}
                tick={{ fontSize: 12 }}
              />
              <Tooltip />
              <Bar
                dataKey="count"
                name={t("overview.open")}
                fill={ACCENT}
                isAnimationActive={false}
              />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>
      </div>
    </div>
  );
}
