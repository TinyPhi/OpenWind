## 2026-12-26 — test the module-name check on a `//` in a string with Windows line endings (#1619)

**Session type:** Test
**PR:** the one that closes #1619
**Branch:** `fix/PLAT-1619-module-name-crlf-string`

### Done

- A module name after the `//` of a URL string is still counted on a line with a Windows line ending. Until now
  only the `\n` case was tested.
