import { useTranslation } from "react-i18next";
import React from "react";
import { Button } from "@platform/ui";
import { fetchWithAuth, API_URL } from "../../lib/api.js";
import { signOutPlatformAdmin } from "./sign-out.js";
import { CreateSandboxModal } from "./create-sandbox-modal.js";
import { SandboxesTable } from "./sandboxes-table.js";
import { SandboxDetailPanel } from "./sandbox-detail-panel.js";
import { ActivityTimeline } from "./activity-timeline.js";
import { isExpiringSoon, type SandboxView } from "./format.js";
import "./platform-admin.css";

// The API's maximum page for GET /platform-admin/sandboxes (sandboxes-list.ts). It has no cursor, so
// when more sandboxes exist the dashboard says the list is cut off (#992).
const SANDBOX_LIST_LIMIT = 500;

interface PlatformAdminSession {
  userId: string;
  displayName: string;
  email: string;
}

interface PlatformRelease {
  version: string;
  commit: string;
}

/**
 * T17 (docs/specs/multi-org-sandbox.md) -- the platform-admin dashboard: sandboxes only
 * (regular tenants never appear, R2), create/reset/delete/change-trial (R6a), and the T16
 * activity timeline. Reached only after RequirePlatformAdmin (role) and
 * RequirePlatformAdminMfa (MFA) both pass.
 */
export function PlatformAdminDashboard(): React.ReactElement {
  const { t } = useTranslation();
  const [session, setSession] = React.useState<PlatformAdminSession | null>(
    null,
  );
  const [release, setRelease] = React.useState<PlatformRelease | null>(null);
  const [sandboxes, setSandboxes] = React.useState<SandboxView[] | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [truncated, setTruncated] = React.useState(false);
  const [logoutError, setLogoutError] = React.useState<string | null>(null);
  const [createOpen, setCreateOpen] = React.useState(false);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [refreshKey, setRefreshKey] = React.useState(0);
  const isMountedRef = React.useRef(true);
  const refreshSeq = React.useRef(0);

  React.useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const refresh = React.useCallback((): void => {
    setRefreshKey((k) => k + 1);
    const seq = ++refreshSeq.current;
    fetchWithAuth(
      `${API_URL}/platform-admin/sandboxes?limit=${SANDBOX_LIST_LIMIT}`,
    )
      .then((res) => {
        if (!isMountedRef.current || seq !== refreshSeq.current) return;
        // fetchWithAuth returns unknown; { data: SandboxView[]; hasMore } is the
        // platform-admin/sandboxes list contract.
        const body = res as { data: SandboxView[]; hasMore?: boolean };
        setSandboxes(body.data);
        setTruncated(body.hasMore === true);
        setLoadError(null);
      })
      .catch((err: unknown) => {
        if (!isMountedRef.current || seq !== refreshSeq.current) return;
        setLoadError(
          err instanceof Error
            ? err.message
            : t("platformAdmin.couldNotLoadSandboxes"),
        );
      });
  }, []);

  React.useEffect(() => {
    // Ignore the answer once this effect is cleaned up, so under StrictMode (or a fast
    // remount) a slower first fetch can't overwrite the live one.
    let cancelled = false;
    fetchWithAuth(`${API_URL}/platform-admin/session`)
      .then((res) => {
        if (cancelled) return;
        // fetchWithAuth returns unknown; { data: PlatformAdminSession } is the
        // platform-admin/session contract.
        setSession((res as { data: PlatformAdminSession }).data);
      })
      .catch(() => {
        // Non-fatal -- the dashboard is still usable without the identity banner;
        // RequirePlatformAdminMfa already confirmed the session is valid to get here.
      });
    fetchWithAuth(`${API_URL}/platform-admin/version`)
      .then((res) => {
        if (cancelled) return;
        // fetchWithAuth returns unknown; { data: PlatformRelease } is the
        // platform-admin/version contract.
        setRelease((res as { data: PlatformRelease }).data);
      })
      .catch(() => {
        // Non-fatal -- the version line is left out.
      });
    refresh();
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  async function handleLogout(): Promise<void> {
    setLogoutError(null);
    try {
      const redirectTo = await signOutPlatformAdmin();
      if (redirectTo) window.location.href = redirectTo;
    } catch {
      setLogoutError(t("platformAdmin.logoutFailed"));
    }
  }

  const tenantNames = React.useMemo(
    () => new Map((sandboxes ?? []).map((s) => [s.id, s.name])),
    [sandboxes],
  );
  const selected = sandboxes?.find((s) => s.id === selectedId) ?? null;
  const closePanel = React.useCallback(() => setSelectedId(null), []);

  const stats = sandboxes && [
    { label: t("platformAdmin.sandboxes"), value: sandboxes.length },
    {
      label: t("platformAdmin.activeTrials"),
      value: sandboxes.filter((s) => s.trialStatus === "active").length,
    },
    {
      label: t("platformAdmin.expiringWithin7Days"),
      value: sandboxes.filter((s) => isExpiringSoon(s.trialEndsAt)).length,
    },
    {
      label: t("platformAdmin.expired"),
      value: sandboxes.filter((s) => s.trialStatus === "expired").length,
    },
  ];

  return (
    <div className="pa-page">
      <header className="pa-header">
        <div>
          <div className="pa-eyebrow">OpenWind</div>
          <h1 className="page-title" style={{ margin: 0 }}>
            {t("platformAdmin.title")}
          </h1>
          {session && (
            <p className="page-subtitle" style={{ margin: "4px 0 0" }}>
              {t("platformAdmin.signedInAs", {
                name: session.displayName,
                email: session.email,
              })}
            </p>
          )}
          {release?.version && (
            <p className="pa-muted" style={{ margin: "4px 0 0" }}>
              {t("platformAdmin.runningVersion", {
                version: release.version,
                commit: release.commit.slice(0, 8),
              })}
            </p>
          )}
        </div>
        <div className="pa-header-actions">
          <Button variant="secondary" onClick={refresh}>
            {t("platformAdmin.refresh")}
          </Button>
          <Button variant="primary" onClick={() => setCreateOpen(true)}>
            {t("platformAdmin.createSandbox")}
          </Button>
          <Button variant="secondary" onClick={() => void handleLogout()}>
            {t("platformAdmin.logOut")}
          </Button>
        </div>
      </header>

      {logoutError && (
        <p role="alert" style={{ color: "var(--danger, #dc2626)" }}>
          {logoutError}
        </p>
      )}

      {loadError && (
        <p role="alert" style={{ color: "var(--danger)" }}>
          {loadError}
        </p>
      )}

      <section
        className="pa-stats"
        aria-label={t("platformAdmin.sandboxSummary")}
      >
        {(
          stats ?? [0, 1, 2, 3].map((i) => ({ label: String(i), value: null }))
        ).map((s) => (
          <div className="stat-card" key={s.label}>
            {s.value === null ? (
              <>
                <div className="pa-skeleton" style={{ width: "60%" }} />
                <div
                  className="pa-skeleton"
                  style={{ width: "30%", height: 26, marginTop: 12 }}
                />
              </>
            ) : (
              <>
                <div className="stat-title">{s.label}</div>
                <div className="stat-value">{s.value}</div>
              </>
            )}
          </div>
        ))}
      </section>

      <div className="pa-grid">
        <section className="pa-panel" aria-labelledby="pa-sandboxes-title">
          <div className="pa-panel-header">
            <h2 id="pa-sandboxes-title" className="pa-panel-title">
              {t("platformAdmin.sandboxes")}
            </h2>
            {sandboxes && (
              <span className="pa-muted">
                {t("platformAdmin.totalCount", { count: sandboxes.length })}
              </span>
            )}
          </div>
          {truncated && (
            <p role="status" className="pa-muted" style={{ margin: "0 0 8px" }}>
              {t("platformAdmin.listTruncated", { limit: SANDBOX_LIST_LIMIT })}
            </p>
          )}
          {sandboxes ? (
            <SandboxesTable
              sandboxes={sandboxes}
              onSelect={(s) => setSelectedId(s.id)}
              onActionDone={refresh}
            />
          ) : (
            !loadError && (
              <div aria-label={t("platformAdmin.loadingSandboxes")}>
                {[0, 1, 2, 3].map((i) => (
                  <div
                    key={i}
                    className="pa-skeleton"
                    style={{ height: 36, marginBottom: 10 }}
                  />
                ))}
              </div>
            )
          )}
        </section>

        <section className="pa-panel" aria-labelledby="pa-activity-title">
          <div className="pa-panel-header">
            <h2 id="pa-activity-title" className="pa-panel-title">
              {t("platformAdmin.activity")}
            </h2>
          </div>
          <ActivityTimeline
            tenantNames={tenantNames}
            currentUserId={session?.userId ?? null}
            refreshKey={refreshKey}
          />
        </section>
      </div>

      {selected && (
        <SandboxDetailPanel
          sandbox={selected}
          tenantNames={tenantNames}
          currentUserId={session?.userId ?? null}
          refreshKey={refreshKey}
          onClose={closePanel}
          onActionDone={refresh}
        />
      )}

      <CreateSandboxModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => {
          setCreateOpen(false);
          refresh();
        }}
      />
    </div>
  );
}
