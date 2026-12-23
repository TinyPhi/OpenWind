## 2026-12-23 — ADR-025 Amendment 1 proposed: SMS through the same NMS project

**Session type:** Docs
**PR:** the one that carries this file
**Branch:** `docs/adr-025-sms`

At the owner's instruction, a Proposed Amendment 1 to ADR-025 was drafted for SMS through NMS, the
direction the owner decided on 2026-12-23. Acceptance stays with the owner.

### Done

- Amendment 1: nine decisions (A1 to A9) covering the switches and consent for a second channel, two new
  nullable columns on the credentials row, an SMS client that shares the WhatsApp transport, a stricter
  content limit, which alerts go by SMS, caps, erasure and purge, and voice left open; four open questions
  with an owner and a trigger.
- The README's waiting row and the owner note in ADR-025 now point at it.

### Good to know

- The whole amendment assumes NMS sends SMS on the same project key. The repository cannot show that, and
  the existing client calls only NMS's WhatsApp endpoints. Q-A1 lists what to confirm with the provider.
- `sender_number` is required today, so an organisation cannot use SMS without a WhatsApp sender unless an
  accepted contract changes (Q-A2).
- SMS crosses the carrier network in the clear, so it never carries the ticket name or the SLA text.
- ADR-016 Decision 6, #570 T29 and the client-onboarding row change only after acceptance.

### Verification

- `prettier --check` and `pnpm check-adr-references`: pass. The credentials table, the SMS channel flags,
  the NMS client's endpoints and the ADR-016 text were checked in `packages/db/src/schema/platform.ts`,
  `packages/notifications/src/` and `docs/decisions/ADR-016-oncall-routing.md`. Docs only, so no typecheck,
  lint or tests.
