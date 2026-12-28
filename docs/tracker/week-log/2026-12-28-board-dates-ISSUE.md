# 2026-12-28 — board move dialog and dates (#ISSUE, PR #PULL)

- **Move dialog:** the board kept one dialog mounted, so a comment and values typed for one card were still there for the next and could be sent with it. It is now keyed by card and step.
- It also shows the value the record already has. One its input cannot show (date with time, currency, list, a choice no longer offered) starts empty. Only changed values are sent.
- **Date filter:** the chosen day was read as midnight UTC, so west of UTC the board listed the day before. It is now a local day.
- **Date fields:** `formatDateOnly` in `lib/format.ts` reads `YYYY-MM-DD` as a local day, on the ticket page and the board card. `datetime` fields are unchanged.
- Older and not changed: the dialog sends every value as text, so a number, currency or date with time typed there is refused by the server.
