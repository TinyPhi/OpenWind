---
paths: ["apps/admin-ui/**", "packages/ui/**"]
---

# UI Tooling — OpenWind Platform

The admin UI is Refine + shadcn/ui on the `@platform/ui` tokens. That is the design system.

**Do not invoke `/hallmark` or `/astryx` here, and do not add `@astryxdesign/*`.** Both impose their
own component set, themes and tokens, and would fork the UI away from `@platform/ui`. They are
for standalone pages outside this app (a marketing site, a prototype in a scratch directory), and
only if the owner asks.

**Verify UI changes in a real browser, not just with tests.** Use the `playwright-cli` skill
against the running stack (`docker compose up -d`, then `http://localhost:3001`, dev credentials
in `docs/local-setup.md`). Prefer `snapshot` over `screenshot`: it is cheaper in tokens and
what the agent can act on. Close the session when done (`playwright-cli close`).

- Never paste real credentials into a CLI session or commit anything from `.playwright-cli/`
  (gitignored; it can hold cookies and storage state).
- Phone width matters for the agent/admin board: check `playwright-cli resize 390 844` for any
  layout change.
- Text for users and docs: keep it plain. Run `/unslop` on prose you wrote for a doc or PR body
  when it reads formulaic; never on code, ADRs or quoted material.
