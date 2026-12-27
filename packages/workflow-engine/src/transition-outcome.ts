/**
 * Single shared definition of transition outcomes and deciding transitions
 * (docs/specs/transition-outcomes.md §G, R1, R4, R5, V1, V2; #1592).
 *
 * Every rule that depends on whether a transition is deciding (D9 save check,
 * R6 version check, R7 post-decision flag, API read `deciding` field) reads
 * `isTransitionDeciding` — never state names and never a duplicate outcome list.
 */

export const TRANSITION_OUTCOMES = [
  "approved",
  "returned",
  "rejected",
  "cancelled",
  "completed",
] as const;

export type TransitionOutcome = (typeof TRANSITION_OUTCOMES)[number];

const TRANSITION_OUTCOME_SET: ReadonlySet<string> = new Set(
  TRANSITION_OUTCOMES,
);

const DECIDING_OUTCOMES: ReadonlySet<TransitionOutcome> = new Set([
  "approved",
  "rejected",
]);

export function isTransitionOutcome(value: string): value is TransitionOutcome {
  return TRANSITION_OUTCOME_SET.has(value);
}

/**
 * R4 / Q-1: A transition is deciding when its outcome is `approved` or `rejected`,
 * OR when it goes into a terminal state and declares no outcome (`null`).
 * A terminal transition labelled `completed` or `cancelled`, and a non-terminal
 * transition with no outcome, return `false`.
 */
export function isTransitionDeciding(
  outcome: TransitionOutcome | null | undefined,
  targetIsTerminal: boolean,
): boolean {
  if (outcome !== null && outcome !== undefined) {
    return DECIDING_OUTCOMES.has(outcome);
  }
  return targetIsTerminal;
}

/**
 * R5 / Q-2: Classifies a state change that does not name a transition (bulk state
 * change or admin state override) using the workflow's declared transitions between
 * the same two states.
 *
 * - Deciding if ANY transition joining fromState -> toState is deciding.
 * - Records the outcome when EXACTLY ONE deciding outcome joins them.
 * - If both `approved` and `rejected` join them, records `null` and stays deciding.
 * - If no transition or only non-deciding transitions join them: `{ deciding: false, outcome: null }`.
 */
export function classifyStateChangeByTransitions(
  transitionsBetween: ReadonlyArray<{
    outcome: TransitionOutcome | null | undefined;
  }>,
  targetIsTerminal: boolean,
): { deciding: boolean; outcome: TransitionOutcome | null } {
  if (transitionsBetween.length === 0) {
    return { deciding: false, outcome: null };
  }

  const decidingTransitions = transitionsBetween.filter((t) =>
    isTransitionDeciding(t.outcome, targetIsTerminal),
  );
  if (decidingTransitions.length === 0) {
    return { deciding: false, outcome: null };
  }

  const uniqueDecidingOutcomes = new Set<TransitionOutcome>();
  for (const t of decidingTransitions) {
    if (t.outcome !== null && t.outcome !== undefined) {
      uniqueDecidingOutcomes.add(t.outcome);
    }
  }

  const singleOutcome =
    uniqueDecidingOutcomes.size === 1
      ? ([...uniqueDecidingOutcomes][0] ?? null)
      : null;

  return { deciding: true, outcome: singleOutcome };
}
