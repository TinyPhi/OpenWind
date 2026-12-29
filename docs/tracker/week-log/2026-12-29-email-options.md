# 2026-12-29: notification e-mail through Novu (#1790, part of #1764)

- **What:** `NOTIFICATION_PROVIDER=service|novu` chooses who delivers notification e-mail. The Novu sender is in
  `packages/notifications`, where ADR-016 Decision 6 puts Novu, and both sending paths use it: the worker's outbound
  queue and `sendDirectNotification` (platform admin sign-in codes, key expiry digest).
- **Also:** `NOVU_API_KEY` is required only for `novu`, and `.env.example` no longer points at an outside service.
- **Docs:** `docs/email-options.md`.
