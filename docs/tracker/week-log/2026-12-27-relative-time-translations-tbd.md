## 2026-12-27 — "5m ago" and the New Service button read their text from the translations

**Session type:** Bug fix
**PR:** to be raised
**Issue:** to be filed
**Branch:** `fix/PLAT-TBD-relative-time-translations`

### Done

- `relativeTime` in `lib/format.ts` (notifications, dashboard, records, logs, org chart) had its English texts in the
  code. It now reads the four short texts the platform-admin pages already use, so there is one set to translate.
- The "New Service" button at the top of the Services page uses `services.newService`, like the dialog it opens.

### Good to know

- Nothing changes on screen today: these keys still hold the English text in all 11 languages. They can now be
  translated without a code change. That is why there is no changelog entry.
- `format.minutesAgo` and its neighbours ("5 minutes ago") exist in every locale file and are used nowhere. They were
  not used here because they would make every one of these labels longer.

### Not done

- `lib/use-export.ts` also has English error texts, but no page uses that hook, so nobody can see them.
- The org chart's "Last synced …" sentences are still English in the code (`pages/org-directory.tsx`).
