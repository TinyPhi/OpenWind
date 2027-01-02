import type React from "react";
import { useTranslation } from "react-i18next";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel,
} from "@platform/ui";
import type { AlertRequest } from "./global-alert-dialog.js";

export interface GlobalAlertDialogViewProps {
  current: AlertRequest;
  onDismiss: (id: number, confirmed: boolean) => void;
}

export function GlobalAlertDialogView({
  current,
  onDismiss,
}: GlobalAlertDialogViewProps): React.ReactElement {
  const { t } = useTranslation();

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) onDismiss(current.id, false);
      }}
    >
      <AlertDialogContent>
        <AlertDialogTitle>{current.title}</AlertDialogTitle>
        <AlertDialogDescription>{current.message}</AlertDialogDescription>
        <AlertDialogFooter>
          {/* No onClick here: Cancel already triggers onOpenChange(false)
              via Radix, which calls dismiss(...) above - an explicit
              handler here would double-fire it (dismiss is idempotent-safe
              since resolve() and the queue filter are both no-ops on a
              second call, but there's no reason to rely on that). */}
          {current.kind === "confirm" && (
            <AlertDialogCancel>{t("globalAlert.cancel")}</AlertDialogCancel>
          )}
          <AlertDialogAction onClick={() => onDismiss(current.id, true)}>
            {current.kind === "confirm"
              ? t("globalAlert.confirm")
              : t("globalAlert.ok")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
