## 2026-12-25 — the module-name check ignores comments on a Windows checkout too (#1578)

**Session type:** Bug fix
**PR:** the one that closes #1578
**Branch:** `fix/PLAT-1578-module-names-crlf`

### Done

- `pnpm check-module-names` left the `\r` of a Windows line ending on each line, so it did not remove `//`
  comments and counted the module names in them. It now splits lines on either ending. CI was not affected.

### Verification

- The new test fails on the old code. On a Windows checkout of `main` the check went from 19 violations to 0.
