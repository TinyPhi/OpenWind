# 2027-01-01: automated accessibility checks (#1743)

- `apps/admin-ui/tests/accessibility/` builds the admin UI, serves it with mocked API answers and opens it in the Chrome or
  Edge already on the machine (`playwright-core`, no browser download). It runs with `pnpm test`. Without a browser it is
  skipped locally and fails in CI.
- The tests are outside `src` on purpose: they need Node's types, which would change how the app code is type-checked.
- Accepted colour findings, each with its reason, are in `known-findings.ts`: the default accent colour, the danger red, the
  due-soon amber and the workflow state colours. They need a design decision.
- The list names exact pairs of text and background colour, so a listed colour in a new combination still fails. A finding
  of any severity fails the test, not only a serious one.
- The app is built once for all browser test files (`build-app.ts`).
- axe cannot decide some colour contrast, mostly text on gradients and in charts. Those results are not failures and still
  need a person to look at them.
- Still open on the issue: a person going through the ticket flow once with the keyboard only.
- Seen, not changed: after "Start work" the focused button loses the focus, so the next Tab starts at the top of the ticket.
- Not covered: screens other than the nine listed in the test, dialogs and menus that are closed when a screen opens, phone
  sizes, and screen readers. axe finds only part of all problems, so a pass is not a statement of WCAG conformance.
- Seen, not changed: the sign-in page saves its theme as `ow-theme`, the rest of the app as `ow_theme`, so a theme chosen in
  Settings does not reach the sign-in page.
