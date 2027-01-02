import type React from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@platform/ui";
import {
  reasonKey,
  unsatisfied,
  type NextStep,
  type NextStepsAnswer,
} from "../lib/next-steps.js";

export interface NextStepsProps {
  /** Null until the first answer arrives. */
  answer: NextStepsAnswer | null;
  loading: boolean;
  /** True when the request failed; the retry control replaces the actions (R8). */
  error: boolean;
  /** True while a step is being taken, so a second click cannot start another. */
  busy?: boolean;
  /** What changed since the person last looked, after a refused step (R12). */
  notice?: string | null;
  /** State names that represent a terminal/done state so available steps targeting them render as one-tap completion actions. */
  terminalStates?: ReadonlySet<string>;
  onRetry: () => void;
  onChoose: (step: NextStep) => void;
}

function stepName(step: NextStep): string {
  return step.label !== null && step.label !== "" ? step.label : step.toState;
}

/**
 * What the person can do next on a record (ADR-033, spec R7 and R8). Ready steps are buttons, a step that
 * needs input says what it needs, a blocked step is disabled with its reason. Every line comes from a
 * translation key; the server sends codes only.
 */
export function NextSteps({
  answer,
  loading,
  error,
  busy = false,
  notice = null,
  terminalStates,
  onRetry,
  onChoose,
}: NextStepsProps): React.ReactElement {
  const { t } = useTranslation();

  if (error) {
    return (
      <div className="rcd-ns" role="alert">
        <span className="rcd-ns-text">{t("nextSteps.loadFailed")}</span>
        <Button variant="secondary" size="sm" onClick={onRetry}>
          {t("nextSteps.retry")}
        </Button>
      </div>
    );
  }

  if (answer === null || loading) {
    return (
      <div className="rcd-ns" aria-busy="true">
        <span className="rcd-ns-text rcd-muted">{t("nextSteps.loading")}</span>
      </div>
    );
  }

  const { steps, waitingOn, state } = answer;

  return (
    <div className="rcd-ns" data-testid="next-steps">
      {notice !== null && (
        <p className="rcd-ns-notice" role="status">
          {notice}
        </p>
      )}
      {steps.length > 0 ? (
        <ul className="rcd-ns-list">
          {steps.map((step) => {
            const missing = unsatisfied(step);
            const waiting = missing.some((r) => r.waitingForScan === true);
            const isTerminalDone =
              terminalStates?.has(step.toState) === true &&
              step.status !== "blocked";
            return (
              <li key={step.transitionId} className="rcd-ns-item">
                <Button
                  variant={
                    step.status === "ready" || isTerminalDone
                      ? "primary"
                      : "secondary"
                  }
                  size="sm"
                  className={isTerminalDone ? "ns-mark-done-btn" : undefined}
                  disabled={step.status === "blocked" || busy}
                  onClick={() => onChoose(step)}
                >
                  {isTerminalDone && (
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  )}
                  {stepName(step)}
                </Button>
                {step.status === "needs_input" && (
                  <span className="rcd-ns-text">
                    {waiting
                      ? t("nextSteps.waitingForScan")
                      : t("nextSteps.needs", {
                          what: missing
                            .map((r) =>
                              r.kind === "comment"
                                ? t("nextSteps.comment")
                                : (r.label ?? r.name ?? ""),
                            )
                            .join(", "),
                        })}
                  </span>
                )}
                {step.status === "blocked" && (
                  <span className="rcd-ns-text rcd-muted">
                    {step.blockedBy.length > 0
                      ? t(reasonKey(step.blockedBy[0]?.code ?? ""))
                      : t("nextSteps.reason.UNKNOWN")}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="rcd-ns-text rcd-muted">
          {state.isFinal ? t("nextSteps.complete") : t("nextSteps.nothingYou")}
        </p>
      )}
      {waitingOn !== null &&
        (waitingOn.someoneElse || steps.length === 0) &&
        !state.isFinal && (
          <p className="rcd-ns-text rcd-muted">
            {waitingOn.roles !== null && waitingOn.roles.length > 0
              ? t("nextSteps.waitingOnRoles", {
                  roles: waitingOn.roles.join(", "),
                })
              : t("nextSteps.waitingOnSomeone")}
          </p>
        )}
    </div>
  );
}
