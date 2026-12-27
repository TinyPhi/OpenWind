import { WorkflowError } from "./errors.js";
import {
  isTransitionDeciding,
  type TransitionOutcome,
} from "./transition-outcome.js";

export interface ServicePermittedCandidate {
  id: string | null;
  fromState: string;
  toState: string;
  label: string | null;
  servicePermitted: boolean;
  outcome?: TransitionOutcome | null | undefined;
}

/**
 * Integration contract D9 / V6 / transition-outcomes Q-7:
 * no transition into a terminal state may be service-permitted (whatever its outcome),
 * and no deciding transition (`approved`, `rejected`, or unlabelled terminal) may be either.
 */
export function findServicePermittedTerminal(
  transitions: ReadonlyArray<ServicePermittedCandidate>,
  terminalStates: ReadonlySet<string>,
): ServicePermittedCandidate[] {
  return transitions.filter(
    (t) => t.servicePermitted && terminalStates.has(t.toState),
  );
}

/**
 * Returns every service-permitted candidate that violates D9/V6/R6: either its target state
 * is terminal (even if labelled `completed` or `cancelled`, Q-7) or it is deciding (R4).
 */
export function findServicePermittedInvalid(
  transitions: ReadonlyArray<ServicePermittedCandidate>,
  terminalStates: ReadonlySet<string>,
): ServicePermittedCandidate[] {
  return transitions.filter(
    (t) =>
      t.servicePermitted &&
      (terminalStates.has(t.toState) ||
        isTransitionDeciding(t.outcome, terminalStates.has(t.toState))),
  );
}

export function throwServicePermittedTerminal(
  offending: ReadonlyArray<ServicePermittedCandidate>,
): never {
  throw new WorkflowError("SERVICE_PERMITTED_TERMINAL", {
    transitions: offending.map((t) => ({
      id: t.id,
      fromState: t.fromState,
      toState: t.toState,
      label: t.label,
    })),
  });
}

export function throwServicePermittedDeciding(
  offending: ReadonlyArray<ServicePermittedCandidate>,
): never {
  throw new WorkflowError("SERVICE_PERMITTED_DECIDING", {
    transitions: offending.map((t) => ({
      id: t.id,
      fromState: t.fromState,
      toState: t.toState,
      label: t.label,
      outcome: t.outcome ?? null,
    })),
  });
}
