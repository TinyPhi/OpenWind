/**
 * Sample records are created through the engine and then dated into the past (docs/specs/demo-packs.md
 * N14, option D), but their event log is append-only and keeps the time they were loaded. So a
 * record whose first recorded step is dated well after the record itself was created is one whose
 * history cannot be trusted to line up with its dates. Real records never look like this: their
 * first event is written in the same transaction as the record.
 */
const TOLERANCE_MS = 60 * 60 * 1000;

export function historyStartsAfterRecord(
  recordCreatedAt: string,
  events: readonly { triggeredAt: string }[],
): boolean {
  const created = new Date(recordCreatedAt).getTime();
  if (Number.isNaN(created) || events.length === 0) return false;
  const earliest = Math.min(
    ...events.map((e) => new Date(e.triggeredAt).getTime()),
  );
  if (Number.isNaN(earliest)) return false;
  return earliest - created > TOLERANCE_MS;
}
