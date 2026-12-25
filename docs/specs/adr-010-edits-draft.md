# Draft: two edits to ADR-010 for a human to place

> Agent-drafted text for a human to place in `docs/decisions/ADR-010-inbound-partner-api-integration.md`
> (`docs/decisions/README.md`: agents draft, humans place). ADR files are protected from agent edits, so
> the text lives here until then. Delete this file in the PR that places it.

status: draft
created: 2026-12-25
spec: [event-subscriptions](event-subscriptions.md) (#1597); OQ-5 is #1598

Both edits follow owner decisions of 2026-12-25. Neither changes a word of Context, Decision or
Consequences. Whether each counts as a form-only edit under the index rules (and is listed under "Form-only
edits" in `docs/decisions/README.md`) is the placer's call.

## Edit 1: close OQ-5

In "### OQ-5", replace the status line

```markdown
**Status:** Open (accepted default). Trigger: ADR-013 tier assignment is wired and real per-tenant traffic is observable
```

with

```markdown
**Status:** Closed (owner, 2026-12-25). Monitoring and react, no combined cap for v1, as decided on 2026-12-23. Event subscriptions rely on monitoring plus their own per-subscription limits (`docs/specs/event-subscriptions.md`, #1598).
```

The section's existing "Owner decision (2026-12-23)" paragraph stays as it is.

## Edit 2: the signing note under Decision 3

#1614 (placing ADR-012 Amendment 2) adds its own dated note under Decision 3, after the "Status (2026-12-23)"
note. Place #1614 first, then add this note after #1614's note:

```markdown
> **Note (2026-12-25).** The signature is HMAC-SHA256 over `deliveryId.timestamp.body`, not `timestamp + body`: the delivery id is inside the signed text so a captured delivery cannot be replayed under a new id (`packages/connector-sdk/src/outbound-envelope.ts`, from #364's security review). Event subscriptions sign the same way (`docs/specs/event-subscriptions.md`).
```

## After placing

1. Run `pnpm check-adr-references`.
2. Delete this file and its links: `docs/specs/event-subscriptions.md` (Q-1, the Q-1 section and ES2) and the
   event-subscriptions row of `docs/specs/README.md`.

Seen while drafting, not part of this change: ADR-009 Decision 9 has the same older `timestamp + body`
wording.
