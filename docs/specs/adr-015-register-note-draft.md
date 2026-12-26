# ADR-015 note draft: the outbound personal-data register

> Agent-drafted text for a human to place in `docs/decisions/ADR-015-observability-compliance.md`, if
> the owner accepts [outbound-personal-data-register](outbound-personal-data-register.md) Q-9. Agents
> never edit `docs/decisions/`. Delete this file once the note is placed, or if Q-9 is declined.

status: draft
created: 2026-12-25
issue: #1599 (part of #1505)

---

## Proposed text (a note at the end of the Decision section)

**Note (YYYY-MM-DD): the outbound personal-data register.** ADR-012 Amendment 2 Decision C5 decides
that each tenant has an outbound personal-data register: one entry per flow that sends personal data
to an endpoint the tenant's admin installed (an event subscription or a write-back connector), naming
the recipient, the data categories, the purpose and that the receiver keeps its own copy. For this
ADR:

- The register holds categories, never a data subject's value, so a user erasure leaves its entries
  in place and pseudonymises only the admin ids that made them, as for every other actor column.
- What a recipient already received cannot be recalled by an erasure. The register is how the
  controller finds the recipients it must contact, and the erasure runbook says so.
- A tenant purge deletes the register with the rest of the tenant's rows.
- The register is the platform's input to the controller's Art. 30 record and to an Art. 15(1)(c)
  answer about recipients; it does not replace OpenWind's own Art. 30(2) record
  (`docs/client-onboarding.md` §6.1).

The rules and tests are in `docs/specs/outbound-personal-data-register.md`.
