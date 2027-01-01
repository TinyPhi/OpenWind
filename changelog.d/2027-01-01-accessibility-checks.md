## [Unreleased — automated accessibility checks for the admin UI (#1743)]

### Added

- **Accessibility checks run with the tests.** `axe-core` checks nine main screens in a real browser, in the light and the
  dark theme, against the WCAG 2.2 A and AA rules it can test. Any new finding fails the build. A second test goes
  through the main ticket flow with the keyboard only.

### Fixed

- **The ticket flow works without a mouse.** Ticket cards on the board, tickets on the dashboard, and the user and team
  lists on the new ticket form could not be reached with the keyboard.
- **Open lists no longer cover the form for keyboard users.** The person, team, severity and state lists on the new ticket
  form and the ticket page now close on Escape and when Tab moves past them.
- **The focused button is visible.** Most buttons showed nothing when reached with the Tab key.
- **Form fields have names for screen readers**, on the new ticket form and wherever record fields are edited.
- **Muted text is easier to read** in both themes, and the "Access" badge on a ticket is readable in the dark theme.
- **Coloured text and buttons are readable in both themes.** The accent colour, also a custom one, gets a readable shade for
  each theme, and so do the red and amber. In the light theme the default teal is darker. Workflow state labels use the
  normal text colour next to their coloured dot.
