# 2026-12-09 — Record detail readability and phone touch targets (from the demo-pack work)

These are the admin-UI fixes the demo-pack work turned up while the packs were looked at in the real UI and on phone-sized screens. They are useful on their own, so they ship separately from the demo-pack engine.

## Done

- **`EntityRefValue`** (`components/entity-ref-value.tsx`): an `entity_ref` field shows the referenced record's `title` rather than its UUID. One lookup per id per page session; a failed lookup (not found, no access) is cached too so a record with several dead references does not retry on every render, and falls back to the id.
- **`record-detail.tsx` `FieldValue`:** `longtext` keeps its line breaks (`white-space: pre-wrap`, so one item per line stays one item per line); `currency` uses `Intl.NumberFormat` with the stored currency code, and an unknown code (which makes `Intl` throw) falls back to "CODE amount".
- **`historyStartsAfterRecord`** (`lib/history-consistency.ts`) and a notice in the History tab: sample records are created through the engine and then dated into the past, but the event log is append-only and keeps the load time, so a record whose first step is more than an hour after the record would show a history that does not line up with its dates. Real records write their first event in the same transaction as the record, so they never trigger it. One new string, `recordDetail.sampleHistoryNotice`, in all 11 locales (English text in the non-English files, like the other stubs).
- **Touch targets:** one stylesheet block scoped to `(max-width: 640px) and (pointer: coarse)` gives the request-path controls a 44px minimum. The phone audit measured 7 to 20 undersized targets per screen (the smallest 24px) before and 1 to 3 after, all of them small avatar and refresh icons, whose hit area is enlarged invisibly with a pseudo-element.

## Tests

- 3 tests for `EntityRefValue` (name shown, id as tooltip, fallback), 5 for the history rule (boundaries around the one-hour tolerance, empty and unparseable input), and new cases in the record-detail test (reference name, line breaks, currency formatting, the notice).
- admin-ui: 120 test files, 1334 tests; typecheck and lint clean; the locale-completeness test passes.

## Not covered

- No real-phone test yet (the owner's to do); the audit was Chrome at 390 by 844 and 360 by 800 with touch emulation.
- `index.css` was already not prettier-formatted on main and is not in the format check, so the block follows the file's own style.
