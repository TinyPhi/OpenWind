# 2026-12-01 — tracker catch-up after the Superset monitoring, rate-limiting and schedule-floor work

Eight PRs merged between 2026-11-29 and 12-01 that the tracker did not yet reflect.

## Done

- **3D and 3G cells:** the #1182 re-review findings are closed (#1195, via #1198, #1203 and #1204): no erased-subject
  identifier in metrics, the `superset_erasure.breached` marker and sweep indexes (migrations 0168 and 0169), per-tenant
  counts, the stalled-monitor alert. The reporting retention follow-ups are closed (#1190, via #1194 and #1199). Per-caller
  rate limiting on the erasure endpoints merged (#1196, closing #1081; ADR-019 criterion 18).
- **3F cell:** the ADR-017 addendum is accepted and closes #1044 (#1206), and the minimum fire interval for schedule rules
  merged (#1202). Follow-ups are #1205, #1207 and #1208.
- **Open Tickets:** #1044, #1081, #1190 and #1195 left; #1205, #1207 and #1208 joined. 40 open, 40 listed, and the set
  equals `gh issue list --state open`.
- The #728 follow-up row lists the merged PRs and leaves #1075 as the only open one.

## Found

- Two CI failures on `main` the same morning had nothing to do with these PRs: new advisories against `react-router` and
  `cross-spawn` (fix in #1210), and two admin-ui tests that expired when the date reached 2026-12-01 (fix in #1209). Neither
  is in a tracker row; they are PRs, not tracked issues.

## Not done

- Scorecard percentages and `CLAUDE.md`'s Current focus table: no track headline moved.
