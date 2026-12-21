# 2026-12-20 — the roster "upcoming windows" test depended on the weekday (#1394)

- **Symptom:** `roster/index.test.tsx` "shows upcoming windows of a running roster lightly and opens them read-only" failed on main on 2026-12-20, after passing in CI the day before.
- **Cause:** the test projects a window starting "tomorrow" and expects it in the visible week. On a Sunday tomorrow is next week, so the page showed no "Upcoming" bar. It failed one day in seven, not on a particular date.
- **Fix:** the test pins `Date` to a Wednesday (`vi.useFakeTimers({ toFake: ["Date"] })`, restored in a `finally`), so the timers the page and Testing Library use are untouched. Test-only; no product code changed.
- **Checked:** on this Sunday the file fails 1 of 28 without the change and passes 28 of 28 with it.
