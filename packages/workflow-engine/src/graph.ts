/**
 * True when at least one terminal state can be reached from `initialState` by following
 * transitions. A workflow where this is false can start records that can never finish (#1249).
 *
 * Pure and small on purpose: it runs only when a switched-off workflow is switched back on, never
 * on a per-edit or per-record path.
 */
export function hasReachableTerminal(
  initialState: string,
  states: ReadonlyArray<{ name: string; isTerminal: boolean }>,
  transitions: ReadonlyArray<{ fromState: string; toState: string }>,
): boolean {
  const terminal = new Set(
    states.filter((s) => s.isTerminal).map((s) => s.name),
  );
  const next = new Map<string, string[]>();
  for (const t of transitions) {
    const list = next.get(t.fromState);
    if (list) list.push(t.toState);
    else next.set(t.fromState, [t.toState]);
  }

  const seen = new Set<string>([initialState]);
  const queue = [initialState];
  for (let head = 0; head < queue.length; head++) {
    const current = queue[head];
    if (current === undefined) break;
    if (terminal.has(current)) return true;
    for (const to of next.get(current) ?? []) {
      if (!seen.has(to)) {
        seen.add(to);
        queue.push(to);
      }
    }
  }
  return false;
}
