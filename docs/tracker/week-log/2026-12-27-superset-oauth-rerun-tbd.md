## 2026-12-27 — `setup:superset-oauth` can be run twice

**Session type:** bug fix
**PR:** to be raised
**Branch:** fix/PLAT-TBD-superset-oauth-rerun
**Issue:** to be filed

The script says it is safe to run again, but Zitadel answers an update that changes nothing with an error ("No
changes"), and the script stopped there without printing the client id. `bootstrap.ts` already treats that answer as
success.

- `updateIfChanged` in `scripts/lib/zitadel-config.ts` wraps the existing `isNoChangeError`; the script uses it and says
  "already up to date". Any other error still stops it.

Three unit tests for the helper. Not run: the script itself, which would change the live Zitadel.
