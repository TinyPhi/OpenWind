import type React from "react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { NextStepDialog } from "./next-step-dialog.js";
import type { FieldInputField } from "./field-input.js";
import { fetchNextSteps, reasonKey, type NextStep } from "../lib/next-steps.js";
import { API_URL, fetchWithAuth } from "../lib/api.js";

export interface BoardStepDialogProps {
  recordId: string;
  /** The transition the card was dropped onto. */
  transitionId: string;
  fieldDefs: FieldInputField[];
  moduleSlug: string;
  /** Fields were saved, whether or not the step is then taken. */
  onSaved: (values: Record<string, unknown>) => void;
  /** The step was taken. */
  onTaken: () => void;
  onClose: () => void;
  /** Something to show on the board, when there is no dialog to show it in. */
  onMessage: (message: string) => void;
}

/**
 * Takes a step that needs a file, from the board (ADR-033, spec R7): it asks the server what the step
 * needs, asks the person with each field's own editor, saves, and takes the step. The server decides
 * what is missing; a file still being scanned keeps the dialog open.
 */
export function BoardStepDialog({
  recordId,
  transitionId,
  fieldDefs,
  moduleSlug,
  onSaved,
  onTaken,
  onClose,
  onMessage,
}: BoardStepDialogProps): React.ReactElement {
  const { t } = useTranslation();
  const [step, setStep] = useState<NextStep | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  async function findStep(): Promise<NextStep | undefined> {
    const answer = await fetchNextSteps(recordId);
    return answer.steps.find((s) => s.transitionId === transitionId);
  }

  async function post(comment: string): Promise<void> {
    await fetchWithAuth(`${API_URL}/entities/${recordId}/transitions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        transitionId,
        ...(comment ? { comment } : {}),
      }),
    });
  }

  function give(message: string): void {
    onMessage(message);
    onClose();
  }

  useEffect(() => {
    // Once: a ready step is taken here, and must not be taken twice.
    if (started.current) return;
    started.current = true;
    void (async () => {
      try {
        const found = await findStep();
        if (found === undefined) {
          give(t("nextSteps.stepFailed"));
        } else if (found.status === "blocked") {
          give(t(reasonKey(found.blockedBy[0]?.code ?? "")));
        } else if (found.status === "ready") {
          await post("");
          onTaken();
        } else {
          setStep(found);
        }
      } catch (err) {
        give(err instanceof Error ? err.message : t("nextSteps.loadFailed"));
      }
    })();
  }, []);

  async function confirm(
    values: Record<string, unknown>,
    comment: string,
  ): Promise<void> {
    setBusy(true);
    setError(null);
    let saved = false;
    try {
      if (Object.keys(values).length > 0) {
        await fetchWithAuth(`${API_URL}/entities/${recordId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fields: values }),
        });
        saved = true;
        onSaved(values);
        const again = await findStep();
        if (
          again?.requirements.some((r) => r.kind === "field" && !r.satisfied)
        ) {
          setStep(again);
          return;
        }
      }
      await post(comment);
      onTaken();
    } catch (err) {
      const reason =
        err instanceof Error ? err.message : t("nextSteps.stepFailed");
      setError(saved ? `${t("nextSteps.savedNotTaken")} ${reason}` : reason);
    } finally {
      setBusy(false);
    }
  }

  return (
    <NextStepDialog
      step={step}
      fieldDefs={fieldDefs}
      moduleSlug={moduleSlug}
      entityId={recordId}
      busy={busy}
      error={error}
      onConfirm={(values, comment) => void confirm(values, comment)}
      onCancel={onClose}
    />
  );
}
