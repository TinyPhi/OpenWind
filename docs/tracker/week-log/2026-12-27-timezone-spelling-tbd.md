## 2026-12-27 — the default timezone keeps its official spelling

**Session type:** bug fix
**PR:** to be raised (issue to be filed)
**Branch:** `fix/PLAT-TBD-timezone-spelling`

- `canonicalizeTimezone` put a capital on every word and lower case on the rest, so some zones were stored under a
  name that does not exist: `America/Port-au-prince`, `Africa/Dar_Es_Salaam`, `Antarctica/Mcmurdo` and others. The
  settings screen finds no such option in its list, so the saved choice looked lost.
- It now takes the spelling from `Intl.supportedValuesOf("timeZone")`, looked up by the same name in lower case. The
  runtime's own alias rewriting is not used, so `Asia/Kolkata` stays (#1158 G1). A test runs every listed zone.

**Not done:** a value that is already stored with the wrong spelling is corrected at the next save. Date
calculations are not affected, because the runtime ignores case in zone names.
