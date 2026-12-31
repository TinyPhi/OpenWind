import type React from "react";
import { useEffect, useState } from "react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
} from "@platform/ui";
import { useTranslation } from "react-i18next";
import { fetchWithAuth, API_URL } from "../lib/api.js";
import type { WhatsAppPreference } from "../lib/whatsapp-preference.js";

/**
 * Communication consent at sign-in (ADR-025 Decision 4, OQ-1 (a)): until the
 * signed-in user has answered the current policy version, a pop-up asks them.
 * "Continue" stays disabled until they tick the box; "No thanks" declines,
 * and the pop-up does not ask again until the policy version changes. The
 * policy text opens inside the same pop-up. Agreeing turns WhatsApp alerts on
 * for their profile number once the WhatsApp service accepts it; if it does
 * not, nothing is saved and the pop-up says so, so they can try again or say
 * "No thanks". Either way, in-app and email alerts do not change, and the
 * choice can be changed later in Settings → Notifications.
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

export function WhatsAppConsentGate({
  children,
}: {
  children: React.ReactNode;
}): React.ReactElement {
  const { t } = useTranslation();
  const [pref, setPref] = useState<WhatsAppPreference | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [policyOpen, setPolicyOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load(): Promise<void> {
    const res = (await fetchWithAuth(`${API_URL}/preferences/whatsapp`)) as {
      data?: WhatsAppPreference;
    };
    setPref(res.data ?? null);
  }

  useEffect(() => {
    load().catch(() => setPref(null));
  }, []);

  /** "I agree" (agreed = true) or "No thanks" (agreed = false). */
  async function answer(agreedToPolicy: boolean): Promise<void> {
    if (!pref) return;
    setSaving(true);
    setError(null);
    try {
      const res = (await fetchWithAuth(
        `${API_URL}/preferences/whatsapp/consent`,
        {
          method: "POST",
          body: JSON.stringify({
            agreed: agreedToPolicy,
            policyVersion: pref.policy.version,
          }),
        },
      )) as { data?: WhatsAppPreference };
      if (res.data) setPref(res.data);
    } catch (err) {
      // Nothing was saved (the WhatsApp service refused the number, or a
      // newer policy than the one shown): say why and load the current
      // policy, so the user reads it and answers again.
      setError(
        err instanceof Error ? err.message : t("whatsappConsent.saveFailed"),
      );
      setAgreed(false);
      await load().catch(() => undefined);
    } finally {
      setSaving(false);
    }
  }

  const required = pref?.consentRequired === true;
  const version = pref?.policy.version ?? "";
  const to = pref?.profilePhone;
  const from = pref?.senderNumber;

  /** One whole sentence per case, so a translation never joins parts. */
  function intro(): string {
    if (to && from) return t("whatsappConsent.introToFrom", { to, from });
    if (to) return t("whatsappConsent.introTo", { to });
    if (from) return t("whatsappConsent.introFrom", { from });
    return t("whatsappConsent.intro");
  }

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
                {t("whatsappConsent.policyTitle", { version })}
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
                  {t("whatsappConsent.back")}
                </button>
              </AlertDialogFooter>
            </>
          ) : (
            <>
              <AlertDialogTitle>{t("whatsappConsent.title")}</AlertDialogTitle>
              <AlertDialogDescription id="whatsapp-consent-description">
                {`${intro()} ${t("whatsappConsent.yourChoice")}`}
              </AlertDialogDescription>

              <button
                type="button"
                style={linkStyle}
                onClick={() => setPolicyOpen(true)}
              >
                {t("whatsappConsent.readPolicy")}
              </button>

              <label style={checkboxRowStyle}>
                <input
                  type="checkbox"
                  checked={agreed}
                  disabled={saving}
                  onChange={(e) => setAgreed(e.target.checked)}
                  style={{ marginTop: 3 }}
                />
                <span>{t("whatsappConsent.agree", { version })}</span>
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
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={saving}
                  onClick={() => void answer(false)}
                >
                  {t("whatsappConsent.noThanks")}
                </button>
                <AlertDialogAction
                  disabled={!agreed || saving}
                  onClick={(e) => {
                    // Keep the dialog until the save answers.
                    e.preventDefault();
                    void answer(true);
                  }}
                >
                  {saving
                    ? t("whatsappConsent.saving")
                    : t("whatsappConsent.continue")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
