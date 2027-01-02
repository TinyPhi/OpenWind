import type React from "react";
import {
  Component,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useState,
} from "react";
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

const WhatsAppConsentDialog = lazy(() =>
  import("./whatsapp-consent-dialog.js").then((m) => ({
    default: m.WhatsAppConsentDialog,
  })),
);

interface ConsentErrorBoundaryProps {
  children: React.ReactNode;
}

interface ConsentErrorBoundaryState {
  hasError: boolean;
}

class ConsentErrorBoundary extends Component<
  ConsentErrorBoundaryProps,
  ConsentErrorBoundaryState
> {
  state: ConsentErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ConsentErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(): void {
    // Fail open: never unmount or block {children} if the consent dialog fails.
  }

  render(): React.ReactNode {
    if (this.state.hasError) return null;
    return this.props.children;
  }
}

export function WhatsAppConsentGate({
  children,
}: {
  children: React.ReactNode;
}): React.ReactElement {
  const [pref, setPref] = useState<WhatsAppPreference | null>(null);

  const fetchPref =
    useCallback(async (): Promise<WhatsAppPreference | null> => {
      const res = (await fetchWithAuth(`${API_URL}/preferences/whatsapp`)) as {
        data?: WhatsAppPreference;
      };
      return res.data ?? null;
    }, []);

  const load = useCallback(async (): Promise<void> => {
    setPref(await fetchPref());
  }, [fetchPref]);

  useEffect(() => {
    let cancelled = false;
    fetchPref()
      .then((data) => {
        if (!cancelled) setPref(data);
      })
      .catch(() => {
        if (!cancelled) setPref(null);
      });
    return () => {
      cancelled = true;
    };
  }, [fetchPref]);

  const required = pref?.consentRequired === true;

  return (
    <>
      {children}

      {required ? (
        <ConsentErrorBoundary>
          <Suspense fallback={null}>
            <WhatsAppConsentDialog
              pref={pref}
              onPrefChange={setPref}
              onReload={load}
            />
          </Suspense>
        </ConsentErrorBoundary>
      ) : null}
    </>
  );
}
