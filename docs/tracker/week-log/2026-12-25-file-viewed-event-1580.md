# 2026-12-25 — a preview is logged as "viewed", not "downloaded" (#1580)

**Track:** none. **Decision:** owner, 2026-12-25: option B on #1580 (log a preview as viewed).

## Done

- `GET /files/:id` writes `file_viewed` when the file is served inline and `file_downloaded` otherwise. An inline request for an
  SVG is served as an attachment, so it still counts as a download. The two events share one best-effort writer in the workflow
  engine; an unbound file writes nothing, as before.
- The record's history shows "viewed" with an eye icon; the key is added to every locale (English text in the non-English files,
  as for the neighbouring keys).
- Tests: the route (inline, inline SVG, unbound), the engine writer, and the history line in the record page.

## Not done

- The other half of #1580, the missing "attached" line, is not changed. The Attachments upload already writes `file_attached` for
  an `unscanned` file (the status poll treats it as terminal and the route accepts it). A file added to a comment is not an
  attachment record: the comment carries it and shows in the history as a comment. Whether a comment file should also write a
  line is a product question, left on the issue.
- Old "downloaded" lines are not rewritten.
- The bytes are the same for a preview and a download, so a person can copy a file out through the inline option. That fetch is
  logged as "viewed", not "downloaded". The access is still in the history, and nothing outside the record page reads
  `file_downloaded` today, but any future report of who accessed a file must read both event types.
