import React, { useEffect, useState } from "react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
} from "@platform/ui";
import { fetchWithAuth, API_URL } from "../lib/api.js";
import type { WhatsAppPreference } from "../lib/whatsapp-preference.js";

/**
 * Communication consent at sign-in (the organisation's policy): until the
 * signed-in user has agreed to the current policy version, a pop-up covers
 * OpenWind. "Continue" stays disabled until they tick the box; it cannot be
 * dismissed. The policy text opens inside the same pop-up. Agreeing turns WhatsApp alerts on for their profile number. A
 * new policy version asks again.
 *
 * If the check itself fails (API down), OpenWind is not blocked; the pop-up
 * comes back at the next sign-in.
 */

const policyTextStyle: React.CSSProperties = {
  maxHeight: "50vh",
  overflowY: "auto",
  whiteSpace: "pre-wrap",
  fontSize: 14,
  lineHeight: 1.55,
  color: "var(--text-primary)",
  padding: "12px 14px",
  borderRadius: "var(--radius-md, 10px)",
  background: "var(--bg-secondary)",
  border: "1px solid var(--border-color)",
};

const linkStyle: React.CSSProperties = {
  background: "none",
  border: 0,
  padding: 0,
  margin: "12px 0",
  color: "var(--accent, var(--primary))",
  cursor: "pointer",
  textDecoration: "underline",
  fontSize: 14,
  textAlign: "left",
};

const checkboxRowStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "flex-start",
  gap: 10,
  fontSize: 14,
  color: "var(--text-primary)",
  cursor: "pointer",
};

const WARNINGS: Record<string, string> = {
  WHATSAPP_PHONE_MISSING:
    "Your profile has no WhatsApp number yet. Ask your admin to add it; alerts start once it is set.",
  WHATSAPP_OPTIN_FAILED:
    "Your agreement is saved, but the WhatsApp service did not accept your number yet. You can turn alerts on again in Settings → Notifications.",
};

export function WhatsAppConsentGate({
  children,
}: {
  children: React.ReactNode;
}): React.ReactElement {
  const [pref, setPref] = useState<WhatsAppPreference | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [policyOpen, setPolicyOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function load(): Promise<void> {
    const res = (await fetchWithAuth(`${API_URL}/preferences/whatsapp`)) as {
      data?: WhatsAppPreference;
    };
    setPref(res.data ?? null);
  }

  useEffect(() => {
    load().catch(() => setPref(null));
  }, []);

  async function onContinue(): Promise<void> {
    if (!pref) return;
    setSaving(true);
    setError(null);
    try {
      const res = (await fetchWithAuth(
        `${API_URL}/preferences/whatsapp/consent`,
        {
          method: "POST",
          body: JSON.stringify({
            agreed: true,
            policyVersion: pref.policy.version,
          }),
        },
      )) as { data?: WhatsAppPreference; warning?: string };
      if (res.warning) setNotice(WARNINGS[res.warning] ?? null);
      if (res.data) setPref(res.data);
    } catch (err) {
      // A newer policy than the one shown: load it so the user reads it.
      setError(
        err instanceof Error
          ? err.message
          : "Could not save. Please try again.",
      );
      setAgreed(false);
      await load().catch(() => undefined);
    } finally {
      setSaving(false);
    }
  }

  const required = pref?.consentRequired === true;

  return (
    <>
      {children}

      <AlertDialog open={required}>
        <AlertDialogContent
          onEscapeKeyDown={(e) => e.preventDefault()}
          aria-describedby="whatsapp-consent-description"
        >
          {policyOpen ? (
            <>
              <AlertDialogTitle>
                Company communication policy (version {pref?.policy.version})
              </AlertDialogTitle>
              <div id="whatsapp-consent-description" style={policyTextStyle}>
                {pref?.policy.text}
              </div>
              <AlertDialogFooter>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setPolicyOpen(false)}
                >
                  Back
                </button>
              </AlertDialogFooter>
            </>
          ) : (
            <>
              <AlertDialogTitle>Communication consent</AlertDialogTitle>
              <AlertDialogDescription id="whatsapp-consent-description">
                OpenWind sends ticket alerts and your ticket summary on WhatsApp
                {pref?.profilePhone ? ` to ${pref.profilePhone}` : ""}
                {pref?.senderNumber
                  ? `, from ${pref.senderNumber} (OpenWind)`
                  : ""}
                . Your organisation decides these communication rules.
              </AlertDialogDescription>

              <button
                type="button"
                style={linkStyle}
                onClick={() => setPolicyOpen(true)}
              >
                Read the company communication policy
              </button>

              <label style={checkboxRowStyle}>
                <input
                  type="checkbox"
                  checked={agreed}
                  disabled={saving}
                  onChange={(e) => setAgreed(e.target.checked)}
                  style={{ marginTop: 3 }}
                />
                <span>
                  I agree to receive OpenWind notifications on WhatsApp, as
                  described in the company communication policy (version{" "}
                  {pref?.policy.version}).
                </span>
              </label>

              {error && (
                <p
                  role="alert"
                  style={{
                    margin: "10px 0 0",
                    fontSize: 13,
                    color: "var(--danger)",
                  }}
                >
                  {error}
                </p>
              )}

              <AlertDialogFooter>
                <AlertDialogAction
                  disabled={!agreed || saving}
                  onClick={(e) => {
                    // Keep the dialog until the save answers.
                    e.preventDefault();
                    void onContinue();
                  }}
                >
                  {saving ? "Saving…" : "Continue"}
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={notice !== null}
        onOpenChange={(open) => {
          if (!open) setNotice(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogTitle>Agreement saved</AlertDialogTitle>
          <AlertDialogDescription>{notice}</AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogAction onClick={() => setNotice(null)}>
              OK
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
