## [Unreleased — a preview is no longer logged as a download (#1580)]

### Changed

- **A record's history now says "viewed" when someone previews a file and "downloaded" only when they save it.** Before, opening a preview, or the page fetching a file to show it, wrote a "downloaded" line, so an upload could appear as two downloads by the person who uploaded it. A preview now writes a `file_viewed` event; a download, and a preview of an SVG (which is always served as a download), still write `file_downloaded`. Both stay in the history, which is the access trail for evidence.

### Not in this change

- Old "downloaded" lines are not rewritten, so history from before this change still counts previews as downloads.
- The history still shows one line for each fetch, so opening a preview twice shows two "viewed" lines.
