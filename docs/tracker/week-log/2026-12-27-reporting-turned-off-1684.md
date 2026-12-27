# 2026-12-27 — the reporting page says when reporting is turned off (#1684)

**Track:** none (bug fix).

## Done

- `guest-token.ts` answers 409 `REPORTING_DISABLED` when the Superset call fails and `SUPERSET_DEPLOYMENT` is
  `off`. It is not a 5xx because the web app shows an error toast for every one of those.
- The setting is read only after a failed call, so a local stack that runs Superset without setting it keeps
  working.
- `reporting.tsx` shows its own sentence for that code and hides the tabs, the staff link and the retry button.

## Not done

- The new sentence is in English in all 11 locale files, like the reporting text next to it.
- The Reporting menu entry is still shown when reporting is off.
