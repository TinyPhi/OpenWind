import type React from "react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DIALOG_CONTENT_RESET,
} from "@platform/ui";
import { FieldInput, type FieldInputField } from "./field-input.js";
import { unsatisfied, type NextStep } from "../lib/next-steps.js";

export interface NextStepDialogProps {
  /** The step to complete; null keeps the dialog closed. */
  step: NextStep | null;
  /** The entity type's field definitions, for each field's own editor and options. */
  fieldDefs: FieldInputField[];
  /** The upload API's namespacing parameter, needed by file fields. */
  moduleSlug: string;
  entityId: string;
  busy: boolean;
  /** A failure from the last confirm, shown inside the dialog. */
  error: string | null;
  /** `values` holds only the fields the person supplied; the caller saves them, then takes the step. */
  onConfirm: (values: Record<string, unknown>, comment: string) => void;
  onCancel: () => void;
}

function hasValue(v: unknown): boolean {
  if (typeof v === "string") return v.trim() !== "";
  if (Array.isArray(v)) return v.length > 0;
  return v !== null && v !== undefined;
}

/**
 * Asks for what a step still needs, each field with its own editor (a file picker for a file field),
 * and the comment, then completes the step on one confirm (spec R7, ADR-033 Decision 4). It does not
 * decide anything: which requirements exist comes from the server's answer.
 */
export function NextStepDialog({
  step,
  fieldDefs,
  moduleSlug,
  entityId,
  busy,
  error,
  onConfirm,
  onCancel,
}: NextStepDialogProps): React.ReactElement {
  const { t } = useTranslation();
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [comment, setComment] = useState("");

  const missing = step ? unsatisfied(step) : [];
  const fieldReqs = missing.filter((r) => r.kind === "field" && r.name);
  const needsComment = missing.some((r) => r.kind === "comment");
  const scanning = fieldReqs.some((r) => r.waitingForScan === true);

  const ready =
    !scanning &&
    fieldReqs.every((r) => hasValue(values[r.name ?? ""])) &&
    (!needsComment || comment.trim() !== "");

  function reset(): void {
    setValues({});
    setComment("");
  }

  // A different step starts empty: a previous step's file or comment must not carry over. The same step
  // coming back (a file still being scanned) keeps what was typed.
  const stepId = step?.transitionId ?? null;
  useEffect(() => {
    reset();
  }, [stepId]);

  function submit(): void {
    const supplied: Record<string, unknown> = {};
    for (const r of fieldReqs) {
      const name = r.name ?? "";
      if (hasValue(values[name])) supplied[name] = values[name];
    }
    onConfirm(supplied, comment.trim());
  }

  const name =
    step === null
      ? ""
      : step.label !== null && step.label !== ""
        ? step.label
        : step.toState;

  return (
    <Dialog
      open={step !== null}
      onOpenChange={(next) => {
        if (!next) {
          reset();
          onCancel();
        }
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="modal"
        style={DIALOG_CONTENT_RESET}
      >
        <div className="modal-header">
          <DialogTitle asChild>
            <h3 className="modal-title">
              {t("nextSteps.dialogTitle", { name })}
            </h3>
          </DialogTitle>
          <DialogClose asChild>
            <button
              type="button"
              className="modal-close"
              aria-label={t("nextSteps.close")}
            >
              ×
            </button>
          </DialogClose>
        </div>
        <div className="modal-body">
          {fieldReqs.map((r) => {
            const fieldName = r.name ?? "";
            const def: FieldInputField = fieldDefs.find(
              (f) => f.name === fieldName,
            ) ?? {
              id: fieldName,
              name: fieldName,
              label: r.label ?? fieldName,
              fieldType: r.fieldType ?? "text",
              isSystem: false,
              isRequired: true,
              config: {},
            };
            return (
              <div className="form-group" key={fieldName}>
                <label className="form-label">{def.label}</label>
                {r.waitingForScan === true ? (
                  <p className="rcd-ns-text rcd-muted">
                    {t("nextSteps.waitingForScan")}
                  </p>
                ) : (
                  <FieldInput
                    field={def}
                    value={values[fieldName]}
                    onChange={(v) =>
                      setValues((prev) => ({ ...prev, [fieldName]: v }))
                    }
                    classPrefix="portal"
                    required
                    moduleSlug={moduleSlug}
                    entityId={entityId}
                  />
                )}
              </div>
            );
          })}
          {needsComment && (
            <div className="form-group">
              <label className="form-label">
                {t("nextSteps.commentRequired")}
              </label>
              <textarea
                className="form-input portal-textarea"
                rows={3}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
              />
            </div>
          )}
          {error !== null && (
            <p className="rcd-ns-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="modal-footer">
          <Button
            variant="secondary"
            onClick={() => {
              reset();
              onCancel();
            }}
          >
            {t("nextSteps.cancel")}
          </Button>
          <Button variant="primary" disabled={!ready || busy} onClick={submit}>
            {busy ? t("nextSteps.working") : t("nextSteps.confirm", { name })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
