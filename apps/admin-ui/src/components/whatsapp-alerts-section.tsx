import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel,
} from "@platform/ui";
import { fetchWithAuth, API_URL } from "../lib/api.js";
import type { WhatsAppPreference } from "../lib/whatsapp-preference.js";
import { SettingsIconRow } from "./settings-icon-row.js";
import { WhatsAppSummarySchedule } from "./whatsapp-summary-schedule.js";

/**
 * Settings → Notifications → WhatsApp notifications, for every user. Consent
 * is the user's own (ADR-025 Decision 4, OQ-1 (a)): they answer the sign-in
 * pop-up, and here they can turn alerts off (withdraw) at any time, turn them
 * on (agreeing to the current communication policy if they have not yet, e.g.
 * after "No thanks"), or move them to their new profile number, and choose
 * when their ticket summary comes. Alerts in OpenWind and by email never
 * depend on this. The number itself is set by their admin/team. Activity
 * lists the user's own consent history from the audit log (numbers masked).
 */

interface ActivityRow {
  id: string;
  at: string;
  event: string;
  phone: string | null;
  policyVersion?: string | null;
  actorId: string;
  actorName: string | null;
}

const TOAST_MS = 4000;

const MESSAGES = {
  numberMissing:
    "Your profile has no WhatsApp number yet. Ask your admin to add it.",
  turnedOn: "WhatsApp alerts are on.",
  turnedOff:
    "WhatsApp alerts are off. Your alerts in OpenWind and by email continue.",
  summarySaved: "Summary schedule saved.",
} as const;

function describeActivity(row: ActivityRow): string {
  const number = row.phone ?? "your number";
  switch (row.event) {
    case "agreed":
      return row.policyVersion
        ? `Agreed to the communication policy (version ${row.policyVersion})`
        : "Agreed to the communication policy";
    case "enabled":
      return `WhatsApp alerts turned on for ${number}`;
    case "disabled":
      return "WhatsApp alerts turned off";
    case "declined":
      return "Said no thanks to WhatsApp alerts";
    case "number_changed":
      return `WhatsApp alerts moved to ${number}`;
    default:
      return "WhatsApp alerts updated";
  }
}

const WHATSAPP_GREEN = "#25D366";

const hintStyle: React.CSSProperties = {
  fontSize: 12,
  color: "var(--text-secondary)",
  display: "inline-flex",
  alignItems: "center",
  gap: 6,
};

const numberBoxStyle: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  height: 40,
  minWidth: 255,
  padding: "0 14px",
  borderRadius: "var(--radius-md, 10px)",
  border: "1px solid var(--border-color)",
  background: "var(--bg-secondary)",
  color: "var(--text-primary)",
  fontSize: 14,
  letterSpacing: "0.5px",
};

const detailsBoxStyle: React.CSSProperties = {
  margin: "14px 0 4px",
  padding: "4px 14px",
  borderRadius: "var(--radius-md, 10px)",
  background: "var(--bg-secondary)",
  border: "1px solid var(--border-color)",
};

const dialogNoteStyle: React.CSSProperties = {
  margin: "10px 0 0",
  fontSize: 13,
  color: "var(--text-secondary)",
};

function WhatsAppIcon(): React.ReactElement {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3.5 20.5l1.3-4.1A8.5 8.5 0 1 1 8 19.4l-4.5 1.1Z" />
      <path d="M9.2 8.6c.2-.5.5-.5.8-.5h.5c.2 0 .4 0 .5.4l.7 1.6c.1.2 0 .4-.1.6l-.5.6c-.1.1-.2.3 0 .5.4.7 1.5 1.9 2.7 2.4.2.1.4.1.5-.1l.6-.7c.2-.2.4-.2.6-.1l1.6.7c.3.1.4.3.4.5 0 .5-.2 1.3-.9 1.7-.6.4-1.6.6-3.4-.2-2.2-1-3.9-3.1-4.3-4.1-.4-1-.2-2.3.3-3.3Z" />
    </svg>
  );
}

function ClockIcon(): React.ReactElement {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="20"
      height="20"
      fill="none"
      viewBox="0 0 24 24"
      strokeWidth="2"
      stroke="currentColor"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 7v5l3 2" />
    </svg>
  );
}

function NoteIcon(): React.ReactElement {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="16"
      height="16"
      fill="none"
      viewBox="0 0 24 24"
      strokeWidth="2"
      stroke="currentColor"
      aria-hidden="true"
    >
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path strokeLinecap="round" d="M8 9h8M8 13h8M8 17h5" />
    </svg>
  );
}

function ShieldIcon(): React.ReactElement {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="14"
      height="14"
      fill="none"
      viewBox="0 0 24 24"
      strokeWidth="2"
      stroke="currentColor"
      aria-hidden="true"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M9 12.75 11.25 15 15 9.75M12 2.714A11.959 11.959 0 0 1 3.598 6 11.99 11.99 0 0 0 3 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285Z"
      />
    </svg>
  );
}

function DialogBadge({
  background,
  color,
  children,
}: {
  background: string;
  color: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div
      aria-hidden="true"
      style={{
        width: 40,
        height: 40,
        borderRadius: 10,
        background,
        color,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        marginBottom: 14,
      }}
    >
      {children}
    </div>
  );
}

function DetailRow({
  label,
  value,
  strong = false,
}: {
  label: string;
  value: string;
  strong?: boolean;
}): React.ReactElement {
  return (
    <div
      style={{
        display: "flex",
        gap: 12,
        padding: "8px 0",
        fontSize: 14,
        borderBottom: "1px solid var(--border-color)",
      }}
    >
      <span
        style={{ width: 80, flexShrink: 0, color: "var(--text-secondary)" }}
      >
        {label}
      </span>
      <span
        style={{
          color: "var(--text-primary)",
          fontWeight: strong ? 600 : 400,
        }}
      >
        {value}
      </span>
    </div>
  );
}

export function WhatsAppAlertsSection(): React.ReactElement {
  const [state, setState] = useState<WhatsAppPreference | null>(null);
  const [activity, setActivity] = useState<ActivityRow[]>([]);
  const [dialog, setDialog] = useState<"on" | "off" | null>(null);
  const [policyOpen, setPolicyOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; error: boolean } | null>(
    null,
  );
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((text: string, error = false) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ text, error });
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  }, []);

  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    },
    [],
  );

  const loadActivity = useCallback(async () => {
    const res = (await fetchWithAuth(
      `${API_URL}/preferences/whatsapp/activity`,
    )) as { data?: ActivityRow[] };
    setActivity(res.data ?? []);
  }, []);

  useEffect(() => {
    void fetchWithAuth(`${API_URL}/preferences/whatsapp`)
      .then((res) => {
        const data = (res as { data?: WhatsAppPreference }).data;
        if (!data) return;
        setState(data);
        if (data.available) void loadActivity().catch(() => undefined);
      })
      .catch(() => setLoadError("Could not load WhatsApp alert settings."));
  }, [loadActivity]);

  async function save(enabled: boolean): Promise<void> {
    setSaving(true);
    try {
      const res = (await fetchWithAuth(`${API_URL}/preferences/whatsapp`, {
        method: "PUT",
        // Turning on agrees to the policy version shown in the dialog.
        body: JSON.stringify(
          enabled && state
            ? { enabled, policyVersion: state.policy.version }
            : { enabled },
        ),
      })) as { data?: WhatsAppPreference };
      if (res.data) setState(res.data);
      await loadActivity().catch(() => undefined);
      showToast(enabled ? MESSAGES.turnedOn : MESSAGES.turnedOff);
    } catch (err) {
      showToast(
        err instanceof Error
          ? err.message
          : "Could not save. Please try again.",
        true,
      );
    } finally {
      setSaving(false);
    }
  }

  function onTurnOn(): void {
    if (!state?.profilePhone) {
      showToast(MESSAGES.numberMissing, true);
      return;
    }
    setPolicyOpen(false);
    setDialog("on");
  }

  if (state === null) {
    return (
      <div className="settings-field">
        <span className="settings-field-hint">
          {loadError ?? "Loading WhatsApp alert settings…"}
        </span>
      </div>
    );
  }

  const toastView = toast && (
    <div
      role={toast.error ? "alert" : "status"}
      style={{
        position: "fixed",
        bottom: 24,
        right: 24,
        zIndex: 1100,
        maxWidth: 360,
        display: "flex",
        alignItems: "flex-start",
        gap: 10,
        padding: "12px 16px",
        borderRadius: "var(--radius-md, 10px)",
        background: "var(--bg-elevated, var(--bg-card))",
        border: "1px solid var(--border-color)",
        borderLeft: `4px solid ${toast.error ? "var(--warning, #f59e0b)" : "hsl(160, 70%, 45%)"}`,
        boxShadow: "var(--shadow-lg)",
        color: "var(--text-primary)",
        fontSize: 14,
        lineHeight: 1.45,
      }}
    >
      <span
        aria-hidden="true"
        style={{
          flexShrink: 0,
          fontWeight: 700,
          color: toast.error ? "var(--warning, #f59e0b)" : "hsl(160, 70%, 45%)",
        }}
      >
        {toast.error ? "!" : "✓"}
      </span>
      <span>{toast.text}</span>
    </div>
  );

  // Says only what turning off will do now: the NMS opt-out needs the
  // organisation's key and the server switch, and turning on again needs
  // WhatsApp to be available.
  const turnOffText = [
    state.optOutAvailable
      ? `OpenWind stops sending you WhatsApp alerts and the ticket summary, and asks the WhatsApp service to stop messaging ${state.phone ?? "your number"}.`
      : "OpenWind stops sending you WhatsApp alerts and the ticket summary.",
    "Your alerts in OpenWind and by email continue.",
    state.available
      ? "You can turn WhatsApp alerts on again at any time."
      : null,
  ]
    .filter((part) => part !== null)
    .join(" ");

  const turnOffDialog = (
    <AlertDialog
      open={dialog === "off"}
      onOpenChange={(open) => {
        if (!open) setDialog(null);
      }}
    >
      <AlertDialogContent>
        <AlertDialogTitle>Turn off WhatsApp alerts?</AlertDialogTitle>
        <AlertDialogDescription>{turnOffText}</AlertDialogDescription>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep on</AlertDialogCancel>
          <AlertDialogAction onClick={() => void save(false)}>
            Turn off
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  // Unavailable for the organisation, but a consent may still be stored: the
  // user can always withdraw it (ADR-025 Decision 4), or alerts would start
  // again once an admin turns WhatsApp back on.
  if (!state.available) {
    return (
      <>
        <SettingsIconRow
          icon={<WhatsAppIcon />}
          iconBackground={WHATSAPP_GREEN}
          iconColor="#fff"
          title="WhatsApp notifications"
          hint={
            state.orgEnabled === false
              ? "Your administrator turned WhatsApp notifications off for the organisation."
              : "WhatsApp alerts aren't set up on this server yet."
          }
          control={
            state.consentStored ? (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={saving}
                onClick={() => setDialog("off")}
              >
                Turn off
              </button>
            ) : undefined
          }
        />
        {toastView}
        {turnOffDialog}
      </>
    );
  }

  // While on, alerts go to the number agreed to; otherwise show the profile's.
  const shownNumber = state.enabled ? state.phone : state.profilePhone;
  const numberMoved =
    state.enabled &&
    state.profilePhone !== null &&
    state.profilePhone !== state.phone;
  // Turning on also agrees to the current policy when not agreed yet.
  const agreesToPolicy = state.agreedPolicyVersion !== state.policy.version;

  return (
    <>
      <SettingsIconRow
        icon={<WhatsAppIcon />}
        iconBackground={WHATSAPP_GREEN}
        iconColor="#fff"
        title="WhatsApp notifications"
        hint={
          state.enabled
            ? "On — you can turn WhatsApp alerts off at any time."
            : state.consentStored
              ? "Paused — the communication policy changed. Turn on to agree to the new version, or turn off to withdraw your consent."
              : "Off — your alerts in OpenWind and by email continue."
        }
        control={
          state.enabled ? (
            <span
              style={{ display: "inline-flex", alignItems: "center", gap: 10 }}
            >
              <span
                aria-label="WhatsApp alerts"
                style={{
                  fontSize: 13,
                  fontWeight: 600,
                  padding: "4px 10px",
                  borderRadius: 999,
                  background: "hsla(160, 70%, 45%, 0.15)",
                  color: "hsl(160, 70%, 35%)",
                }}
              >
                On
              </span>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={saving}
                onClick={() => setDialog("off")}
              >
                Turn off
              </button>
            </span>
          ) : (
            <span
              style={{ display: "inline-flex", alignItems: "center", gap: 10 }}
            >
              {/* A consent to an older policy version is still stored, with
                  its number: the user can always withdraw it (ADR-025
                  Decision 4), even with no number on their profile. */}
              {state.consentStored ? (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={saving}
                  onClick={() => setDialog("off")}
                >
                  Turn off
                </button>
              ) : null}
              <button
                type="button"
                className="btn btn-secondary"
                disabled={saving}
                onClick={onTurnOn}
              >
                Turn on
              </button>
            </span>
          )
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <span
              id="whatsapp-number-label"
              style={{
                fontWeight: 600,
                fontSize: 14,
                color: "var(--text-primary)",
              }}
            >
              Your WhatsApp number
            </span>
            <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
              Taken from your profile. Ask your admin to change it.
            </span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span
              aria-labelledby="whatsapp-number-label"
              style={{
                ...numberBoxStyle,
                color: shownNumber
                  ? "var(--text-primary)"
                  : "var(--text-secondary)",
              }}
            >
              {shownNumber ?? "No number on your profile yet"}
            </span>
            {numberMoved && (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={saving}
                onClick={() => setDialog("on")}
              >
                Use {state.profilePhone}
              </button>
            )}
          </div>
          {numberMoved && (
            <span style={{ ...hintStyle, color: "var(--warning, #f59e0b)" }}>
              Your profile number changed. Alerts still go to the number you
              agreed to until you confirm the new one.
            </span>
          )}
          <span style={hintStyle}>
            <ShieldIcon />
            Used only for ticket alerts and your ticket summary.
            {state.agreedPolicyVersion !== null &&
              ` You agreed to the communication policy (version ${state.agreedPolicyVersion}).`}
          </span>
        </div>
      </SettingsIconRow>

      <SettingsIconRow
        icon={<NoteIcon />}
        iconBackground="var(--bg-tertiary)"
        iconColor="var(--text-primary)"
        iconShape="round"
        title="Ticket summary"
        hint="Choose when your WhatsApp ticket summary comes."
      >
        <WhatsAppSummarySchedule
          pref={state}
          onSaved={(next) => {
            setState(next);
            showToast(MESSAGES.summarySaved);
          }}
          onError={(message) => showToast(message, true)}
        />
      </SettingsIconRow>

      <SettingsIconRow
        icon={<ClockIcon />}
        iconBackground="var(--bg-tertiary)"
        iconColor="var(--text-primary)"
        iconShape="round"
        title="Activity"
        hint="When you agreed to the policy and when alerts were turned on."
      >
        {activity.length === 0 ? (
          <span style={hintStyle}>
            <NoteIcon />
            No changes yet.
          </span>
        ) : (
          <ul
            aria-label="WhatsApp alerts activity"
            style={{ listStyle: "none", margin: 0, padding: 0 }}
          >
            {activity.map((row) => (
              <li
                key={row.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 16,
                  padding: "8px 0",
                  fontSize: 13,
                  borderBottom: "1px solid var(--border-color)",
                }}
              >
                <span
                  style={{
                    minWidth: 180,
                    fontSize: 13,
                    color: "var(--text-secondary)",
                  }}
                >
                  {new Date(row.at).toLocaleString()}
                </span>
                <span style={{ flex: 1, color: "var(--text-primary)" }}>
                  {describeActivity(row)}
                </span>
                <span style={{ fontSize: 13, color: "var(--text-secondary)" }}>
                  {`${row.actorName ?? "Unknown user"}/${row.actorId}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </SettingsIconRow>

      {toastView}

      <AlertDialog
        open={dialog === "on"}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      >
        <AlertDialogContent>
          <DialogBadge background={WHATSAPP_GREEN} color="#fff">
            <WhatsAppIcon />
          </DialogBadge>
          <AlertDialogTitle>
            {numberMoved
              ? "Send WhatsApp alerts to your new number?"
              : "Turn on WhatsApp alerts?"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            OpenWind will message you on WhatsApp when there's new activity on
            your tickets.
          </AlertDialogDescription>
          <div style={detailsBoxStyle}>
            <DetailRow
              label="Sent to"
              value={state.profilePhone ?? ""}
              strong
            />
            {state.senderNumber && (
              <DetailRow label="Sent from" value={state.senderNumber} />
            )}
            <DetailRow
              label="Example"
              value='"Ticket #e60c8865 assigned to you (High)"'
            />
            <DetailRow
              label="Used for"
              value="Ticket alerts and your ticket summary. No marketing."
            />
          </div>
          {agreesToPolicy && (
            <>
              <p style={dialogNoteStyle}>
                By turning on, you agree to the company communication policy
                (version {state.policy.version}).{" "}
                <button
                  type="button"
                  className="btn-link"
                  style={{
                    background: "none",
                    border: 0,
                    padding: 0,
                    color: "var(--accent, var(--primary))",
                    cursor: "pointer",
                    textDecoration: "underline",
                    fontSize: 13,
                  }}
                  onClick={() => setPolicyOpen((open) => !open)}
                >
                  {policyOpen ? "Hide the policy" : "Read the policy"}
                </button>
              </p>
              {policyOpen && (
                <div
                  style={{
                    ...detailsBoxStyle,
                    maxHeight: "30vh",
                    overflowY: "auto",
                    whiteSpace: "pre-wrap",
                    fontSize: 13,
                    padding: "10px 14px",
                  }}
                >
                  {state.policy.text}
                </div>
              )}
            </>
          )}
          <p style={dialogNoteStyle}>
            You can turn WhatsApp alerts off at any time here.
          </p>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void save(true)}>
              {numberMoved ? "Use this number" : "Turn on"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {turnOffDialog}
    </>
  );
}
