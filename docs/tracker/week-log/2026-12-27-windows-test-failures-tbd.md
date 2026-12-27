## 2026-12-27 — tests that failed only on Windows

**Session type:** test fix
**PR:** to be raised
**Branch:** test/PLAT-TBD-windows-test-failures
**Issue:** to be filed

- `line-items-field-builder.test.tsx`: a Windows checkout gives `index.css` CRLF line endings, and one selector spans two
  lines. The test now compares with LF.
- `commitlint-config.test.ts`: `pnpm` is a `.cmd` file on Windows, which only a shell can start. A shell is used there.
- `demo-instance-standup-run.test.ts`: three tests are skipped on Windows, which has no Unix file modes and no
  `O_NOFOLLOW`. A fourth skips only its file-mode check.

Nothing changes on Linux: each condition is `process.platform === "win32"`, and the CSS change has no effect there.
