# 2026-12-09 — ADR-012 OQ-1 resolved: the three key-expiry pieces are built

ADR-012 OQ-1 asked how and when to tell an application owner that a key is near its expiry. The owner decided on 2026-12-09 that the response header was to be built and OQ-1 closed once it was. It now is:

- the admin banner (#1284);
- the creator's notice, in-app and by e-mail at 14 and 3 days (#1286);
- the `X-API-Key-Expires-At` header on every successful API-key response (#1295).

The ADR row now says Resolved, names the three, and no longer calls the e-mail "genuinely deferred" (it did not need a separate notification source). The decisions table in `docs/decisions/README.md` points at the same outcome.

No code changed. `pnpm check-adr-references` passes.
