## 2026-12-26 — The line-items read-site guard checks what an audited file does not read

**Session type:** test only (Refs #1338)
**PR:** the one that says "Refs #1338" and adds the read-site guards
**Branch:** `test/PLAT-1338-line-items-guards`

The read-site guard (`apps/api/src/lib/line-items-read-sites.architecture.test.ts`) lists whole files, so a read of
`fields` added later to a file already marked "audited" passed unseen. It now also checks the files that are safe
because of what they do not read:

- `retention-sweep.ts` and `whatsapp-summary.ts` never read the column.
- `routes/dashboard/overview.ts` reads it in its one title expression only (`subject`, `title`, `name`), each key only
  when the stored value is a JSON string.

A whole-row read that does not name the column (`SELECT *`, `ei.*`, `to_jsonb(ei)`, a Drizzle `.select()`) counts as a
read too. Comments do not count: the check runs on the code without them.

**Not covered:** the other audited files do read the column (one key, the access list, a condition, or shaped before
it is returned), so for them the guard still trusts the review. The check reads the text of each file, so it does not see a read made through a helper in
another file.
