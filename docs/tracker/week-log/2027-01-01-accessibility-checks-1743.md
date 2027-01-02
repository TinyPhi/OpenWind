# 2027-01-01: automated accessibility checks (#1743)

- `apps/admin-ui/tests/accessibility/` builds the admin UI, serves it with mocked API answers and opens it in the Chrome or
  Edge already on the machine (`playwright-core`, no browser download). It runs with `pnpm test`. Without a browser it is
  skipped locally and fails in CI.
- The tests are outside `src` on purpose: they need Node's types, which would change how the app code is type-checked.
- A finding of any severity fails the test. There is no list of accepted findings: everything axe found is fixed.
- The accent colour now has a readable shade for each theme, calculated in `src/lib/theme.ts` from the colour the user picked,
  custom colours included. The default teal is almost the same in the dark theme and darker in the light theme.
- `--on-accent` is the text colour for the accent and the danger colour: dark in the dark theme, white in the light theme. Use
  it instead of white.
- `--danger` and `--warning` have a shade for each theme. Labels in a colour an admin picked (workflow states) use the normal
  text colour; the dot and the tint show the colour.
- The app is built once for all browser test files (`build-app.ts`).
- axe cannot decide some colour contrast, mostly text on gradients and in charts. Those results are not failures and still
  need a person to look at them.
- Still open on the issue: a person going through the ticket flow once with the keyboard only.
- Seen, not changed: after "Start work" the focused button loses the focus, so the next Tab starts at the top of the ticket.
- Not covered: screens other than the nine listed in the test, dialogs and menus that are closed when a screen opens, phone
  sizes, and screen readers. axe finds only part of all problems, so a pass is not a statement of WCAG conformance.
- Seen, not changed: the sign-in page saves its theme as `ow-theme`, the rest of the app as `ow_theme`, so a theme chosen in
  Settings does not reach the sign-in page.
