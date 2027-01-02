import type React from "react";
import {
  Component,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useState,
} from "react";
import i18next from "i18next";

/**
 * Replaces native alert()/confirm() (#201) with the shared AlertDialog
 * primitive (#199), mounted once at the app root — mirrors
 * global-error-banner.tsx's window-CustomEvent pattern so any file, including
 * hooks that have no JSX render scope of their own (e.g. use-file-upload.ts),
 * can trigger a dialog without needing React context plumbing.
 *
 * Use showAlert()/showConfirm() below rather than dispatching the event
 * directly.
 */

const GlobalAlertDialogView = lazy(() =>
  import("./global-alert-dialog-view.js").then((m) => ({
    default: m.GlobalAlertDialogView,
  })),
);

export type AlertDialogEventDetail = {
  kind: "alert" | "confirm";
  title: string;
  message: string;
  resolve: (confirmed: boolean) => void;
};

export interface AlertRequest extends AlertDialogEventDetail {
  id: number;
}

let _nextId = 0;

export function showAlert(message: string, title?: string): void {
  window.dispatchEvent(
    new CustomEvent<AlertDialogEventDetail>("ui:alert-dialog", {
      detail: {
        kind: "alert",
        title: title ?? i18next.t("globalAlert.alertTitle"),
        message,
        resolve: () => undefined,
      },
    }),
  );
}

export function showConfirm(message: string, title?: string): Promise<boolean> {
  return new Promise((resolve) => {
    window.dispatchEvent(
      new CustomEvent<AlertDialogEventDetail>("ui:alert-dialog", {
        detail: {
          kind: "confirm",
          title: title ?? i18next.t("globalAlert.confirmTitle"),
          message,
          resolve,
        },
      }),
    );
  });
}

interface AlertErrorBoundaryProps {
  onError: () => void;
  children: React.ReactNode;
}

interface AlertErrorBoundaryState {
  hasError: boolean;
}

class AlertErrorBoundary extends Component<
  AlertErrorBoundaryProps,
  AlertErrorBoundaryState
> {
  state: AlertErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): AlertErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(): void {
    this.props.onError();
  }

  render(): React.ReactNode {
    if (this.state.hasError) return null;
    return this.props.children;
  }
}

export function GlobalAlertDialog(): React.ReactElement | null {
  const [queue, setQueue] = useState<AlertRequest[]>([]);

  useEffect(() => {
    const handler = (e: Event): void => {
      const detail = (e as CustomEvent<AlertDialogEventDetail>).detail;
      const id = ++_nextId;
      setQueue((prev) => [...prev, { id, ...detail }]);
    };
    window.addEventListener("ui:alert-dialog", handler);
    return () => window.removeEventListener("ui:alert-dialog", handler);
  }, []);

  const dismiss = useCallback((id: number, confirmed: boolean) => {
    setQueue((prev) => {
      const req = prev.find((r) => r.id === id);
      req?.resolve(confirmed);
      return prev.filter((r) => r.id !== id);
    });
  }, []);

  const handleChunkError = useCallback(
    (req: AlertRequest) => {
      let confirmed = false;
      try {
        const text = req.title ? `${req.title}\n\n${req.message}` : req.message;
        if (req.kind === "confirm") {
          confirmed =
            typeof window.confirm === "function"
              ? Boolean(window.confirm(text))
              : false;
        } else {
          if (typeof window.alert === "function") window.alert(text);
          confirmed = true;
        }
      } catch {
        confirmed = false;
      }
      dismiss(req.id, confirmed);
    },
    [dismiss],
  );

  const current = queue[0];
  if (!current) return null;

  return (
    <AlertErrorBoundary
      key={current.id}
      onError={() => handleChunkError(current)}
    >
      <Suspense fallback={null}>
        <GlobalAlertDialogView current={current} onDismiss={dismiss} />
      </Suspense>
    </AlertErrorBoundary>
  );
}
