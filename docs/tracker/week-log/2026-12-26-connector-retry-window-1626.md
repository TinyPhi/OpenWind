# 2026-12-26 — connector outbound retries last 25.6 hours (#1626)

**Track:** 3A (connector runtime, ADR-009).

## Done

- `connectorOutboundQueue` makes 12 attempts instead of 11. N attempts have N - 1 waits, so the total wait is `45 s × (2^11 − 1) = 92,115 s ≈ 25.6 h`;
  before it was `45 s × (2^10 − 1) ≈ 12.8 h`, half of what ADR-009's research asks for. The comment above the queue now shows the right arithmetic.
- `connector-outbound-queue.test.ts` computes the total wait from the queue's own options, so the figure cannot drift from the comment. It failed (12.79 h)
  before the change.

## Not done

- `docs/specs/event-subscriptions.md` (#1618, not merged) repeats the 25.6 h figure; it needs the correction in that PR, which is Vijit's.
- The issue said "the owner picks the fix". I took `attempts: 12`, the option that matches the stated sizing; the PR is where it can be changed.
