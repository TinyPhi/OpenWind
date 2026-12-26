import { useTranslation } from "react-i18next";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogClose,
  DialogTitle,
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel,
} from "@platform/ui";
import { fetchWithAuth, API_URL } from "../../lib/api.js";
import { showAlert } from "../../components/global-alert-dialog.js";
import {
  CircleActionButton,
  PauseIcon,
  PlayIcon,
  TickIcon,
  TrashIcon,
} from "../../components/action-icons.js";
import { UserPicker } from "../../components/user-picker.js";
import { avatarColor } from "../../lib/theme.js";
import { useModal } from "../../hooks/use-modal.js";
import type { Team } from "../teams/index.js";

interface TenantUser {
  userId: string;
  displayName: string;
  email: string;
  loginName?: string;
}

interface OnCallSchedule {
  id: string;
  teamId: string;
  label: string;
  startsAt: string;
  endsAt: string;
  primaryUserId: string;
  backupUserId: string | null;
  escalationManagerUserId: string | null;
  rotationId?: string | null;
}

interface ProjectedWindow {
  startsAt: string;
  endsAt: string;
  primaryUserId: string;
  backupUserId: string | null;
  escalationManagerUserId: string | null;
}

interface RotationView {
  id: string;
  teamId: string;
  cycleDays: number;
  status: "active" | "stopped";
  blocked: boolean;
  blockedReason: string | null;
  endsOn: string | null;
  nextStartsAt: string;
  nextPrimaryUserId: string | null;
  nextBackupUserId: string | null;
  projected?: ProjectedWindow[];
}

const MIN_CYCLE_DAYS = 3;
const MAX_CYCLE_DAYS = 90;
const DEFAULT_CYCLE_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Monday-anchored start of the week containing `d`. */
function startOfWeek(d: Date): Date {
  const day = d.getDay(); // 0=Sun..6=Sat
  const diff = (day + 6) % 7; // days since Monday
  const monday = new Date(d);
  monday.setHours(0, 0, 0, 0);
  monday.setDate(monday.getDate() - diff);
  return monday;
}

/** Calendar day difference robust to DST transitions (#1162). */
function calendarDayDiff(a: Date, b: Date): number {
  const utc1 = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const utc2 = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.floor((utc1 - utc2) / DAY_MS);
}

/**
 * Calendar day addition preserving wall-clock time across DST in the operator's browser timezone (#1162).
 * Roster UI grid rendering and interactive form previews operate in the user's local browser timezone,
 * matching user expectation for local shift handoffs.
 */
function addCalendarDaysLocal(date: Date, days: number): Date {
  const res = new Date(date);
  res.setDate(res.getDate() + days);
  return res;
}

/**
 * Roster — visual weekly on-call coverage per team (docs/specs/oncall-
 * routing.md T18). No third-party calendar library: a lightweight 7-column
 * CSS grid where each on_call_schedules row renders as a bar spanning the
 * days it overlaps this week, color-coded by primary user. Backed by
 * GET /admin/on-call-schedules?teamId&from&to.
 */
export function RosterPage(): React.ReactElement {
  const { t } = useTranslation();
  const [teams, setTeams] = useState<Team[]>([]);
  const [users, setUsers] = useState<TenantUser[]>([]);
  const [selectedTeamId, setSelectedTeamId] = useState<string>("");
  const [weekStart, setWeekStart] = useState<Date>(() =>
    startOfWeek(new Date()),
  );
  const [schedules, setSchedules] = useState<OnCallSchedule[]>([]);
  const [rotations, setRotations] = useState<RotationView[]>([]);
  const [loading, setLoading] = useState(true);
  // The list route has no total count in its response, so an exact-limit
  // result is the only signal available that more rows may exist beyond the
  // page (PR #602 review, M3) -- not a precise "there are N more", just a
  // heuristic warning rather than silently showing an incomplete week.
  const [possiblyTruncated, setPossiblyTruncated] = useState(false);
  const createModal = useModal();
  const editModal = useModal<OnCallSchedule>();
  const deleteModal = useModal<OnCallSchedule>();
  const [projectedView, setProjectedView] = useState<ProjectedWindow | null>(
    null,
  );

  useEffect(() => {
    Promise.all([
      fetchWithAuth(`${API_URL}/admin/teams`),
      // Admin-only endpoint for on-call assignee pickers (PR #602 review,
      // BLOCKER-1) -- separate from GET /users, the @mention picker. Returns
      // admin, agent and "user" (employee) members.
      fetchWithAuth(`${API_URL}/admin/members`),
    ])
      .then(([teamsRes, usersRes]) => {
        const teamRows = (teamsRes as { data: Team[] }).data;
        setTeams(teamRows);
        setUsers((usersRes as { data: TenantUser[] }).data);
        setSelectedTeamId((prev) => prev || (teamRows[0]?.id ?? ""));
      })
      .catch(() => showAlert(t("roster.failedToLoad")));
  }, []);

  const weekEnd = useMemo(
    () => new Date(weekStart.getTime() + 7 * DAY_MS),
    [weekStart],
  );
  const days = useMemo(
    () =>
      Array.from(
        { length: 7 },
        (_, i) => new Date(weekStart.getTime() + i * DAY_MS),
      ),
    [weekStart],
  );

  // Guards against out-of-order responses: rapid week-paging can let a
  // stale request resolve after a newer one, overwriting the current
  // week's schedules with a previous week's data (review finding).
  const requestIdRef = useRef(0);

  const refresh = useCallback((): void => {
    const requestId = ++requestIdRef.current;
    if (!selectedTeamId) {
      setSchedules([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    const params = new URLSearchParams({
      teamId: selectedTeamId,
      from: weekStart.toISOString(),
      to: weekEnd.toISOString(),
      limit: "100",
    });
    fetchWithAuth(`${API_URL}/admin/on-call-schedules?${params.toString()}`)
      .then((res) => {
        if (requestId !== requestIdRef.current) return; // a newer request already resolved
        const rows = (res as { data: OnCallSchedule[] }).data;
        setSchedules(rows);
        setPossiblyTruncated(rows.length >= 100);
      })
      .catch(() => {
        if (requestId !== requestIdRef.current) return;
        showAlert(t("roster.failedToLoadSchedules"));
      })
      .finally(() => {
        if (requestId === requestIdRef.current) setLoading(false);
      });
  }, [selectedTeamId, weekStart, weekEnd]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Rotation state for the selected team (docs/specs/oncall-team-rotation.md R9). A failure only
  // hides the panel; the roster itself still works.
  const refreshRotations = useCallback((): void => {
    if (!selectedTeamId) {
      setRotations([]);
      return;
    }
    void Promise.resolve(
      fetchWithAuth(
        `${API_URL}/admin/on-call-rotations?teamId=${selectedTeamId}`,
      ),
    )
      .then((res) => {
        const data = (res as { data?: unknown } | null)?.data;
        setRotations(Array.isArray(data) ? (data as RotationView[]) : []);
      })
      .catch(() => setRotations([]));
  }, [selectedTeamId]);

  useEffect(() => {
    refreshRotations();
  }, [refreshRotations]);

  // Windows a repeating roster will make later: shown lightly, read-only, for the visible week.
  const projectedThisWeek = rotations
    .flatMap((r) => r.projected ?? [])
    .filter(
      (p) =>
        new Date(p.endsAt).getTime() > weekStart.getTime() &&
        new Date(p.startsAt).getTime() < weekEnd.getTime(),
    );

  const userName = (userId: string | null): string =>
    userId
      ? (users.find((u) => u.userId === userId)?.displayName ?? userId)
      : "—";

  async function handleDelete(schedule: OnCallSchedule): Promise<void> {
    try {
      await fetchWithAuth(`${API_URL}/admin/on-call-schedules/${schedule.id}`, {
        method: "DELETE",
      });
      deleteModal.close();
      refresh();
    } catch {
      showAlert(t("roster.failedToDelete"));
    }
  }

  return (
    <div>
      <div className="wfl-page-header">
        <div>
          <h2 className="page-title">{t("roster.title")}</h2>
          <p className="page-subtitle">{t("roster.subtitle")}</p>
        </div>
        <div className="wfl-header-actions">
          <Button
            variant="primary"
            onClick={() => createModal.open()}
            disabled={!selectedTeamId}
          >
            {t("roster.newSchedule")}
          </Button>
        </div>
      </div>

      {possiblyTruncated && (
        <div className="alert alert-error" style={{ marginBottom: 16 }}>
          {t("roster.truncatedWarning")}
        </div>
      )}

      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 16,
          marginBottom: 16,
        }}
      >
        <select
          className="form-input"
          style={{ maxWidth: 240 }}
          value={selectedTeamId}
          onChange={(e) => setSelectedTeamId(e.target.value)}
        >
          {teams.length === 0 && (
            <option value="">{t("roster.noTeams")}</option>
          )}
          {teams.map((team) => (
            <option key={team.id} value={team.id}>
              {team.name}
            </option>
          ))}
        </select>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Button
            variant="secondary"
            onClick={() =>
              setWeekStart((d) => new Date(d.getTime() - 7 * DAY_MS))
            }
          >
            {t("roster.prevWeek")}
          </Button>
          <span style={{ fontWeight: 600, fontSize: 14 }}>
            {weekStart.toLocaleDateString(undefined, {
              month: "short",
              day: "numeric",
            })}
            {" – "}
            {new Date(weekEnd.getTime() - DAY_MS).toLocaleDateString(
              undefined,
              {
                month: "short",
                day: "numeric",
              },
            )}
          </span>
          <Button
            variant="secondary"
            onClick={() =>
              setWeekStart((d) => new Date(d.getTime() + 7 * DAY_MS))
            }
          >
            {t("roster.nextWeek")}
          </Button>
        </div>
      </div>

      {loading ? (
        <div className="loading-center">
          <div className="spinner" />
          <span className="loader-text">{t("roster.loading")}</span>
        </div>
      ) : !selectedTeamId ? (
        <div className="wfl-empty">
          <h4>{t("roster.noTeamSelected")}</h4>
          <p>{t("roster.noTeamDesc")}</p>
        </div>
      ) : (
        <div className="data-panel" style={{ padding: 16 }}>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(7, 1fr)",
              gap: 4,
              marginBottom: 12,
            }}
          >
            {days.map((d) => (
              <div
                key={d.toISOString()}
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  textAlign: "center",
                  color: "var(--text-muted)",
                }}
              >
                {d.toLocaleDateString(undefined, {
                  weekday: "short",
                  day: "numeric",
                })}
              </div>
            ))}
          </div>

          {schedules.length === 0 && projectedThisWeek.length === 0 ? (
            <p
              className="page-subtitle"
              style={{ textAlign: "center", padding: "24px 0" }}
            >
              {t("roster.noSchedulesThisWeek")}
            </p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {schedules
                .filter(
                  (s) =>
                    new Date(s.endsAt).getTime() > weekStart.getTime() &&
                    new Date(s.startsAt).getTime() < weekEnd.getTime(),
                )
                .map((s) => {
                  const start = new Date(s.startsAt);
                  const end = new Date(s.endsAt);
                  // Clamp both ends to the visible 7-column grid (0-6 start,
                  // 1-7 end) -- the pre-filter above guarantees a real overlap
                  // exists, so this only trims the portion outside the week,
                  // it never fabricates a bar for a non-overlapping schedule
                  // (review finding: startOffset previously had no upper clamp).
                  const startOffset = Math.min(
                    6,
                    Math.max(0, calendarDayDiff(start, weekStart)),
                  );
                  const endOffset = Math.min(
                    7,
                    Math.max(
                      startOffset + 1,
                      calendarDayDiff(new Date(end.getTime() - 1), weekStart) +
                        1,
                    ),
                  );
                  const span = endOffset - startOffset;
                  const color = avatarColor(s.primaryUserId);

                  return (
                    <div
                      key={s.id}
                      style={{
                        display: "grid",
                        gridTemplateColumns: "repeat(7, 1fr)",
                        gap: 4,
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => editModal.open(s)}
                        title={t(
                          s.rotationId
                            ? "roster.barTitleRepeating"
                            : "roster.barTitle",
                          { label: s.label, name: userName(s.primaryUserId) },
                        )}
                        style={{
                          gridColumnStart: startOffset + 1,
                          gridColumnEnd: `span ${span}`,
                          background: color,
                          color: "#fff",
                          border: "none",
                          borderRadius: 6,
                          padding: "8px 10px",
                          textAlign: "left",
                          cursor: "pointer",
                          fontSize: 12,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {s.rotationId && (
                          <span
                            aria-label={t("roster.repeatingRoster")}
                            title={t("roster.partOfRepeating")}
                          >
                            ↻{" "}
                          </span>
                        )}
                        <strong>{s.label}</strong> · {userName(s.primaryUserId)}
                      </button>
                    </div>
                  );
                })}
              {projectedThisWeek.map((p) => {
                const start = new Date(p.startsAt);
                const end = new Date(p.endsAt);
                const startOffset = Math.min(
                  6,
                  Math.max(0, calendarDayDiff(start, weekStart)),
                );
                const endOffset = Math.min(
                  7,
                  Math.max(
                    startOffset + 1,
                    calendarDayDiff(new Date(end.getTime() - 1), weekStart) + 1,
                  ),
                );
                const color = avatarColor(p.primaryUserId);
                return (
                  <div
                    key={`projected-${p.startsAt}`}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(7, 1fr)",
                      gap: 4,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setProjectedView(p)}
                      title={t("roster.upcomingTitle", {
                        name: userName(p.primaryUserId),
                      })}
                      style={{
                        gridColumnStart: startOffset + 1,
                        gridColumnEnd: `span ${endOffset - startOffset}`,
                        background: `color-mix(in srgb, ${color} 25%, transparent)`,
                        color: "var(--text-primary)",
                        border: `1.5px dashed ${color}`,
                        borderRadius: 6,
                        padding: "8px 10px",
                        textAlign: "left",
                        cursor: "pointer",
                        fontSize: 12,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      <span aria-hidden="true">↻ </span>
                      <strong>{t("roster.upcoming")}</strong> ·{" "}
                      {userName(p.primaryUserId)}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      <Dialog
        open={projectedView !== null}
        onOpenChange={(next) => {
          if (!next) setProjectedView(null);
        }}
      >
        <DialogContent showCloseButton={false} style={{ maxWidth: 520 }}>
          <DialogTitle>{t("roster.upcomingWindow")}</DialogTitle>
          {projectedView && (
            <>
              <p className="page-subtitle">{t("roster.upcomingDesc")}</p>
              <dl
                style={{
                  display: "grid",
                  gridTemplateColumns: "auto 1fr",
                  gap: "6px 16px",
                }}
              >
                <dt>{t("roster.from")}</dt>
                <dd>{new Date(projectedView.startsAt).toLocaleString()}</dd>
                <dt>{t("roster.to")}</dt>
                <dd>{new Date(projectedView.endsAt).toLocaleString()}</dd>
                <dt>{t("roster.primary")}</dt>
                <dd>{userName(projectedView.primaryUserId)}</dd>
                <dt>{t("roster.backup")}</dt>
                <dd>
                  {projectedView.backupUserId
                    ? userName(projectedView.backupUserId)
                    : t("roster.none")}
                </dd>
                <dt>{t("roster.escalationManager")}</dt>
                <dd>
                  {projectedView.escalationManagerUserId
                    ? userName(projectedView.escalationManagerUserId)
                    : t("roster.none")}
                </dd>
              </dl>
              <p className="page-subtitle">{t("roster.upcomingHint")}</p>
              <DialogClose asChild>
                <Button variant="secondary">{t("roster.close")}</Button>
              </DialogClose>
            </>
          )}
        </DialogContent>
      </Dialog>

      <ScheduleFormModal
        open={createModal.isOpen}
        teams={teams}
        defaultTeamId={selectedTeamId}
        users={users}
        onClose={createModal.close}
        onSaved={() => {
          createModal.close();
          refresh();
          refreshRotations();
        }}
      />
      <ScheduleFormModal
        open={editModal.isOpen}
        schedule={editModal.item ?? undefined}
        rotation={rotations.find((r) => r.id === editModal.item?.rotationId)}
        userName={userName}
        teams={teams}
        defaultTeamId={selectedTeamId}
        users={users}
        onClose={editModal.close}
        onDelete={() => {
          if (editModal.item) deleteModal.open(editModal.item);
          editModal.close();
        }}
        onSaved={() => {
          editModal.close();
          refresh();
          refreshRotations();
        }}
      />

      <AlertDialog
        open={deleteModal.isOpen}
        onOpenChange={(next) => {
          if (!next) deleteModal.close();
        }}
      >
        <AlertDialogContent>
          <AlertDialogTitle>{t("roster.deleteTitle")}</AlertDialogTitle>
          <AlertDialogDescription>
            {deleteModal.item
              ? deleteModal.item.rotationId
                ? t("roster.deleteDescRepeating", {
                    label: deleteModal.item.label,
                  })
                : t("roster.deleteDesc", { label: deleteModal.item.label })
              : ""}
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("roster.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() =>
                deleteModal.item && void handleDelete(deleteModal.item)
              }
            >
              {t("roster.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function toLocalInputValue(iso: string): string {
  const d = new Date(iso);
  const tzOffsetMs = d.getTimezoneOffset() * 60_000;
  return new Date(d.getTime() - tzOffsetMs).toISOString().slice(0, 16);
}

interface ScheduleFormModalProps {
  open: boolean;
  schedule?: OnCallSchedule | undefined;
  /** The repeating roster this window belongs to, when editing one. */
  rotation?: RotationView | undefined;
  userName?: ((userId: string | null) => string) | undefined;
  teams: Team[];
  defaultTeamId: string;
  users: TenantUser[];
  onClose: () => void;
  onSaved: () => void;
  onDelete?: (() => void) | undefined;
}

interface ScheduleFormData {
  label: string;
  startsAt: string;
  endsAt: string;
  primaryUserId: string;
  backupUserId: string;
  escalationManagerUserId: string;
  repeatOn: boolean;
  overrideEnd: boolean;
  cycleDays: string;
}

// A window made before cycles existed may not be a whole number of days; those keep a typed end.
// Accounts for DST boundaries so a 7-day cycle across DST is recognized (#1162, G4).
function wholeCycleDays(schedule: OnCallSchedule): number | null {
  const starts = new Date(schedule.startsAt);
  const ends = new Date(schedule.endsAt);
  const diffMs = ends.getTime() - starts.getTime();
  const rounded = Math.round(diffMs / DAY_MS);
  if (rounded < MIN_CYCLE_DAYS || rounded > MAX_CYCLE_DAYS) {
    return null;
  }
  // Matches exact 24h multiple or local calendar days (DST-aware)
  if (
    diffMs === rounded * DAY_MS ||
    addCalendarDaysLocal(starts, rounded).getTime() === ends.getTime()
  ) {
    return rounded;
  }
  return null;
}

function initialScheduleFormData(
  schedule?: OnCallSchedule,
  rotation?: RotationView,
): ScheduleFormData {
  return {
    label: schedule?.label ?? "",
    startsAt: schedule ? toLocalInputValue(schedule.startsAt) : "",
    endsAt: schedule ? toLocalInputValue(schedule.endsAt) : "",
    primaryUserId: schedule?.primaryUserId ?? "",
    backupUserId: schedule?.backupUserId ?? "",
    escalationManagerUserId: schedule?.escalationManagerUserId ?? "",
    repeatOn: rotation?.status === "active",
    overrideEnd: false,
    cycleDays: String(
      (schedule ? wholeCycleDays(schedule) : null) ?? DEFAULT_CYCLE_DAYS,
    ),
  };
}

function ScheduleFormModal({
  open,
  schedule,
  rotation,
  userName,
  teams,
  defaultTeamId,
  users,
  onClose,
  onSaved,
  onDelete,
}: ScheduleFormModalProps): React.ReactElement {
  const { t } = useTranslation();
  const [formData, setFormData] = useState<ScheduleFormData>(() =>
    initialScheduleFormData(schedule, rotation),
  );
  // A window's team is fixed once created; a new window picks its team first.
  const [chosenTeamId, setChosenTeamId] = useState(
    schedule?.teamId ?? defaultTeamId,
  );
  // The dropdown always shows a team, so state must agree with it even when
  // the page's team was not selected yet at the moment the modal opened.
  const teamId =
    [schedule?.teamId, chosenTeamId, defaultTeamId, teams[0]?.id].find(
      (id) => !!id,
    ) ?? "";
  const [saving, setSaving] = useState(false);
  const [confirmingPause, setConfirmingPause] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // UserPicker portals its dropdown here instead of document.body, so it
  // stays inside DialogContent's DOM subtree -- Radix's Dialog focus trap
  // otherwise forces focus back into that subtree the instant it escapes to
  // an externally-portaled element (broke both search-input autofocus and
  // row-click selection). A callback ref (not a plain useRef) is required
  // here so the state update re-renders once the node first mounts.
  const [contentNode, setContentNode] = useState<HTMLDivElement | null>(null);

  const rotationStatus = rotation?.status;

  useEffect(() => {
    if (open) {
      setFormData(initialScheduleFormData(schedule, rotation));
      setChosenTeamId(schedule?.teamId ?? defaultTeamId);
      setError(null);
    }
  }, [open, schedule, rotationStatus, defaultTeamId]);

  const team = teams.find((t) => t.id === teamId);
  const memberIds = useMemo(
    () => (team?.members ?? []).map((m) => m.userId),
    [team],
  );
  // Pickers offer only the team's members, in rotation order. A team with no
  // members keeps the old any-eligible-user behaviour. When editing, whoever
  // already holds a role stays visible even if they have left the team.
  const pickerUsers = useMemo(() => {
    if (memberIds.length === 0) return users;
    const allowed = new Set(memberIds);
    if (schedule) {
      for (const id of [
        schedule.primaryUserId,
        schedule.backupUserId,
        schedule.escalationManagerUserId,
      ]) {
        if (id) allowed.add(id);
      }
    }
    const byId = new Map(users.map((u) => [u.userId, u]));
    const ordered = memberIds.flatMap((id) => byId.get(id) ?? []);
    const extra = users.filter(
      (u) => allowed.has(u.userId) && !memberIds.includes(u.userId),
    );
    return [...ordered, ...extra];
  }, [memberIds, users, schedule]);

  function changeTeam(nextTeamId: string): void {
    setChosenTeamId(nextTeamId);
    setFormData((prev) => ({
      ...prev,
      primaryUserId: "",
      backupUserId: "",
      escalationManagerUserId: "",
    }));
  }

  const {
    label,
    startsAt,
    endsAt,
    primaryUserId,
    backupUserId,
    escalationManagerUserId,
    repeatOn,
    overrideEnd,
    cycleDays,
  } = formData;

  function updateField<K extends keyof ScheduleFormData>(
    key: K,
    value: ScheduleFormData[K],
  ): void {
    setFormData((prev) => ({ ...prev, [key]: value }));
  }

  // PR #623 review (Vijit), G3: a schedule where primary/backup/escalation
  // overlap is a silent misconfiguration -- backup gets paged alongside
  // primary, defeating the point of a backup tier.
  const assignedUserIds = [
    primaryUserId,
    backupUserId,
    escalationManagerUserId,
  ].filter((id) => id.length > 0);
  const hasDuplicateAssignees =
    new Set(assignedUserIds).size !== assignedUserIds.length;

  const cycleDaysNumber = Number(cycleDays);
  const cycleDaysValid =
    Number.isInteger(cycleDaysNumber) &&
    cycleDaysNumber >= MIN_CYCLE_DAYS &&
    cycleDaysNumber <= MAX_CYCLE_DAYS;
  // A repeating roster rotates through the team, so it needs members to rotate through.
  const canRepeat = schedule ? !!rotation : memberIds.length > 0;
  const repeating = repeatOn && canRepeat;
  // A window that is running can only have its end changed.
  const started = !!schedule && new Date(schedule.startsAt) <= new Date();
  const autoEnd = !schedule || wholeCycleDays(schedule) !== null;
  // Un-ticking repeat on a running roster asks what to do with this cycle's end.
  const stoppingRepeat =
    !!schedule && rotation?.status === "active" && !repeatOn;
  const endEditable = !autoEnd || (stoppingRepeat && overrideEnd);
  // A window is exactly one cycle long, so its end is worked out, not typed.
  const effectiveEndsAt =
    autoEnd &&
    !endEditable &&
    cycleDaysValid &&
    startsAt &&
    !Number.isNaN(new Date(startsAt).getTime())
      ? toLocalInputValue(
          addCalendarDaysLocal(
            new Date(startsAt),
            cycleDaysNumber,
          ).toISOString(),
        )
      : endsAt;

  const isValid =
    label.trim().length > 0 &&
    startsAt.length > 0 &&
    effectiveEndsAt.length > 0 &&
    teamId.length > 0 &&
    primaryUserId.length > 0 &&
    new Date(startsAt) < new Date(effectiveEndsAt) &&
    !hasDuplicateAssignees &&
    (!autoEnd || endEditable || cycleDaysValid);

  // Pause and resume act on the whole repeating roster right away, apart from the form fields.
  async function changeRotation(status: "active" | "stopped"): Promise<void> {
    if (!rotation) return;
    setSaving(true);
    setError(null);
    try {
      await fetchWithAuth(`${API_URL}/admin/on-call-rotations/${rotation.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      });
      setConfirmingPause(false);
      onSaved();
    } catch (err) {
      setConfirmingPause(false);
      const code = (err as { status?: number }).status;
      if (!code || code < 500) {
        setError(
          err instanceof Error ? err.message : t("roster.failedToUpdateRoster"),
        );
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleSubmit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!isValid) return;
    setSaving(true);
    setError(null);
    try {
      const path = schedule
        ? `${API_URL}/admin/on-call-schedules/${schedule.id}`
        : `${API_URL}/admin/on-call-schedules`;
      // JSON drops undefined, so on an edit it would leave the old person on call; null clears.
      const noPerson = schedule ? null : undefined;
      await fetchWithAuth(path, {
        method: schedule ? "PATCH" : "POST",
        body: JSON.stringify({
          ...(schedule ? {} : { teamId }),
          label: label.trim(),
          // On an edit only what changed is sent: a running window refuses a changed start or
          // people, and the minute-precision input would otherwise look like a changed start.
          ...(!schedule || startsAt !== toLocalInputValue(schedule.startsAt)
            ? { startsAt: new Date(startsAt).toISOString() }
            : {}),
          endsAt: new Date(effectiveEndsAt).toISOString(),
          ...(primaryUserId !== schedule?.primaryUserId
            ? { primaryUserId }
            : {}),
          ...(!schedule || backupUserId !== (schedule.backupUserId ?? "")
            ? { backupUserId: backupUserId || noPerson }
            : {}),
          ...(!schedule ||
          escalationManagerUserId !== (schedule.escalationManagerUserId ?? "")
            ? {
                escalationManagerUserId: escalationManagerUserId || noPerson,
              }
            : {}),
          ...(!schedule && repeating
            ? { repeat: { cycleDays: cycleDaysNumber } }
            : {}),
          ...(schedule &&
          rotation &&
          repeating !== (rotation.status === "active")
            ? { rotationStatus: repeating ? "active" : "stopped" }
            : {}),
        }),
      });
      onSaved();
    } catch (err) {
      // 5xx already surfaced via the global error banner (lib/api.ts) --
      // avoid showing the same failure twice (PR #602 review, M2).
      const status = (err as { status?: number }).status;
      if (!status || status < 500) {
        setError(err instanceof Error ? err.message : t("roster.failedToSave"));
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        ref={setContentNode}
        showCloseButton={false}
        style={{ maxWidth: 680 }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "space-between",
          }}
        >
          <DialogTitle asChild>
            <h2 className="page-title">
              {schedule ? t("roster.editSchedule") : t("roster.newSchedule")}
            </h2>
          </DialogTitle>
          <DialogClose asChild>
            <button
              type="button"
              aria-label={t("roster.close")}
              style={{
                background: "none",
                border: "none",
                cursor: "pointer",
                fontSize: 20,
                lineHeight: 1,
                color: "var(--text-muted)",
              }}
            >
              ×
            </button>
          </DialogClose>
        </div>

        {error && (
          <div className="alert alert-error" style={{ marginTop: 16 }}>
            {error}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)}>
          <div className="form-group">
            <label className="form-label" htmlFor="schedule-team">
              {t("roster.team")} *
            </label>
            {schedule ? (
              <div id="schedule-team">
                {team?.name ?? t("roster.unknownTeam")}
              </div>
            ) : (
              <select
                id="schedule-team"
                className="form-input"
                value={teamId}
                onChange={(e) => changeTeam(e.target.value)}
              >
                {teams.map((tm) => (
                  <option key={tm.id} value={tm.id}>
                    {tm.name}
                  </option>
                ))}
              </select>
            )}
            {memberIds.length === 0 && teamId && (
              <p className="page-subtitle">{t("roster.noMembersHint")}</p>
            )}
          </div>
          <div className="form-group">
            <label className="form-label">{t("roster.label")} *</label>
            <input
              className="form-input"
              placeholder={t("roster.labelPlaceholder")}
              value={label}
              autoFocus
              onChange={(e) => updateField("label", e.target.value)}
              required
              maxLength={200}
            />
          </div>
          <div style={{ display: "flex", gap: 12 }}>
            <div className="form-group" style={{ flex: 1 }}>
              <label className="form-label">{t("roster.starts")} *</label>
              <input
                className="form-input"
                type="datetime-local"
                value={startsAt}
                disabled={started}
                onChange={(e) => updateField("startsAt", e.target.value)}
                required
              />
            </div>
            {autoEnd && (
              <div className="form-group" style={{ flex: 1 }}>
                <label className="form-label" htmlFor="schedule-cycle-days">
                  {t("roster.cycleLength")}
                </label>
                <input
                  id="schedule-cycle-days"
                  aria-label={t("roster.cycleLengthAria")}
                  className="form-input"
                  type="number"
                  min={MIN_CYCLE_DAYS}
                  max={MAX_CYCLE_DAYS}
                  value={cycleDays}
                  disabled={endEditable}
                  onChange={(e) => updateField("cycleDays", e.target.value)}
                />
              </div>
            )}
          </div>
          {started && (
            <p className="page-subtitle">{t("roster.runningHint")}</p>
          )}
          <div className="form-group">
            <label className="form-label">{t("roster.ends")} *</label>
            <input
              className="form-input"
              type="datetime-local"
              value={effectiveEndsAt}
              disabled={!endEditable}
              onChange={(e) => updateField("endsAt", e.target.value)}
              required
            />
            {autoEnd && !endEditable && (
              <p className="page-subtitle">{t("roster.endAutoHint")}</p>
            )}
            {autoEnd && !cycleDaysValid && (
              <div className="alert alert-error">
                {t("roster.cycleRangeError", {
                  min: MIN_CYCLE_DAYS,
                  max: MAX_CYCLE_DAYS,
                })}
              </div>
            )}
          </div>
          <div className="form-group">
            <label className="form-label">{t("roster.primaryOncall")} *</label>
            <UserPicker
              users={pickerUsers}
              disabled={started}
              value={primaryUserId || null}
              onChange={(id) => updateField("primaryUserId", id ?? "")}
              placeholder={t("roster.selectUser")}
              portalContainer={contentNode}
            />
          </div>
          <div className="form-group">
            <label className="form-label">{t("roster.backupOncall")}</label>
            <UserPicker
              users={pickerUsers}
              disabled={started}
              value={backupUserId || null}
              onChange={(id) => updateField("backupUserId", id ?? "")}
              placeholder={t("roster.none")}
              portalContainer={contentNode}
            />
          </div>
          <div className="form-group">
            <label className="form-label">
              {t("roster.escalationManager")}
            </label>
            <UserPicker
              users={pickerUsers}
              disabled={started}
              value={escalationManagerUserId || null}
              onChange={(id) =>
                updateField("escalationManagerUserId", id ?? "")
              }
              placeholder={t("roster.none")}
              portalContainer={contentNode}
            />
          </div>
          {(!schedule || rotation) && (
            <div className="form-group">
              <label className="form-label" htmlFor="schedule-repeat">
                <input
                  id="schedule-repeat"
                  type="checkbox"
                  checked={repeatOn && canRepeat}
                  disabled={!canRepeat}
                  onChange={(e) => updateField("repeatOn", e.target.checked)}
                />{" "}
                {t("roster.repeatAuto")}
              </label>
              {!canRepeat ? (
                <p className="page-subtitle">{t("roster.repeatNeedsMember")}</p>
              ) : (
                <p className="page-subtitle">{t("roster.repeatExplain")}</p>
              )}
              {schedule && rotation && repeating && userName && (
                <p className="page-subtitle">
                  {t("roster.nextWindowStarts", {
                    date: new Date(rotation.nextStartsAt).toLocaleDateString(
                      undefined,
                      { month: "short", day: "numeric", year: "numeric" },
                    ),
                  })}
                  {rotation.nextPrimaryUserId
                    ? t("roster.nextWindowPrimary", {
                        name: userName(rotation.nextPrimaryUserId),
                      })
                    : ""}
                  {rotation.nextBackupUserId
                    ? t("roster.nextWindowBackup", {
                        name: userName(rotation.nextBackupUserId),
                      })
                    : ""}
                  .
                </p>
              )}
              {schedule && rotation?.blocked && rotation.blockedReason && (
                <div className="alert alert-error">
                  {rotation.blockedReason}
                </div>
              )}
              {stoppingRepeat && (
                <fieldset
                  style={{ border: "none", padding: 0, margin: "8px 0" }}
                >
                  <legend className="form-label">
                    {t("roster.repeatOffEnd")}
                  </legend>
                  <label style={{ display: "block" }}>
                    <input
                      type="radio"
                      name="schedule-end-choice"
                      checked={!overrideEnd}
                      onChange={() => updateField("overrideEnd", false)}
                    />{" "}
                    {t("roster.keepAsSet", { days: cycleDaysNumber })}
                  </label>
                  <label style={{ display: "block" }}>
                    <input
                      type="radio"
                      name="schedule-end-choice"
                      checked={overrideEnd}
                      onChange={() => updateField("overrideEnd", true)}
                    />{" "}
                    {t("roster.changeIt")}
                  </label>
                </fieldset>
              )}
              {schedule && rotation && (
                <div style={{ marginTop: 8 }}>
                  {confirmingPause ? (
                    <div className="alert alert-error">
                      <p style={{ margin: "0 0 8px" }}>
                        {t("roster.pauseConfirm")}
                      </p>
                      <div style={{ display: "flex", gap: 8 }}>
                        <Button
                          type="button"
                          variant="secondary"
                          disabled={saving}
                          onClick={() => void changeRotation("stopped")}
                        >
                          {t("roster.pauseRoster")}
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() => setConfirmingPause(false)}
                        >
                          {t("roster.keepRunning")}
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          )}
          {hasDuplicateAssignees && (
            <div className="alert alert-error" style={{ marginTop: 8 }}>
              {t("roster.duplicateAssigneesError")}
            </div>
          )}
          <div
            style={{
              display: "flex",
              gap: 12,
              marginTop: 16,
              justifyContent: "flex-end",
            }}
          >
            {schedule && rotation && (
              <CircleActionButton
                type="button"
                color="yellow"
                label={
                  rotation.status === "active"
                    ? t("roster.pauseRoster")
                    : t("roster.resumeRoster")
                }
                icon={
                  rotation.status === "active" ? <PauseIcon /> : <PlayIcon />
                }
                disabled={saving || confirmingPause}
                onClick={() =>
                  rotation.status === "active"
                    ? setConfirmingPause(true)
                    : void changeRotation("active")
                }
              />
            )}
            {schedule && onDelete && (
              <CircleActionButton
                type="button"
                color="red"
                label={t("roster.deleteSchedule")}
                icon={<TrashIcon />}
                onClick={onDelete}
              />
            )}
            <CircleActionButton
              type="submit"
              color="green"
              label={
                schedule ? t("roster.saveChanges") : t("roster.createSchedule")
              }
              icon={<TickIcon />}
              disabled={saving || !isValid}
            />
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
