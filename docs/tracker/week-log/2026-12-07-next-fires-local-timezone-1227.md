# 2026-12-07 — Next-fires `local` in the rule's timezone (#1227)

Found while testing #1207 (PR #1221) across the November daylight-saving change.

## Done

- `getNextFires` (`packages/scheduler/src/cron.ts`) renders `local` through `Intl.DateTimeFormat` in the rule's IANA zone, as an
  ISO-8601 string with the zone's offset, for the stored next fire and the computed ones. `CronDate.toISOString()` was the UTC instant
  whatever zone the parser had, so `local` equalled `utc`. The shape matches the one in `docs/temporal-scheduler-design.md` (§2.3).
- The issue said the admin UI shows `local`. It does not: `detail.tsx` maps `fires` to `fireAt: f.utc` and printed
  `new Date(utc).toLocaleString()`, which is the browser's timezone, followed by `(<rule timezone>)`. The label was wrong for any admin
  outside the rule's zone. The page now passes `timeZone: <rule timezone>`, so each line is in the zone it names.
- Tests: four scheduler cases (New York across the 2026-11-01 DST end, a half-hour offset, UTC with midnight as `00`, the stored fire);
  the detail-page test now asserts the rule's wall-clock time and was run under `TZ=UTC`, `America/New_York` and `Asia/Kolkata`. Both new
  assertions were checked to fail against the old code.

## Checked, left alone

- `describeCronExpr` returns text from the expression and has no timezone assumption.
- The execution history (`scheduledAt`, `firedAt`) and the rules list (`nextFireAt`) use the browser's timezone with no zone label, so
  they are not mislabelled. Showing them in the rule's zone would be a product choice, not this fix.
