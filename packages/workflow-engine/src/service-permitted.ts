import { WorkflowError } from "./errors.js";

export interface ServicePermittedCandidate {
  id: string | null;
  fromState: string;
  toState: string;
  label: string | null;
  servicePermitted: boolean;
}

/**
 * Integration contract D9 / V6: no transition into a terminal state may be service-permitted.
 * Until transition-outcomes lands no transition declares an outcome, so every transition into a
 * terminal state counts as deciding. Pure, so the canvas save can check its own payload.
 */
export function findServicePermittedTerminal(
  transitions: ReadonlyArray<ServicePermittedCandidate>,
  terminalStates: ReadonlySet<string>,
): ServicePermittedCandidate[] {
  return transitions.filter(
    (t) => t.servicePermitted && terminalStates.has(t.toState),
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
