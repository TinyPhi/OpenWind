## 2026-12-27 — `setup.sh` stops when it finds a Zitadel volume it has no key for

**Session type:** bug fix
**PR:** to be raised
**Branch:** fix/PLAT-TBD-setup-stale-volume
**Issue:** to be filed

After `.env.local` was deleted, `setup.sh` made new credentials and then failed at the sign-in step, because the old
Zitadel volume was still there. It was meant to remove that volume, but looked for `zitadel_zitadel_db_data`, a name
from before each checkout had its own project, so it never found it.

- It now looks for `<zitadel project>_zitadel_db_data` and, when that exists without a saved key, stops and says how to
  keep the users or start over. It does not delete: the volume holds every Zitadel user, and
  `docs/runbooks/openbao-secrets.md` tells servers to delete `.env.local`, so a missing file does not prove it is stale.
- The message helpers are defined before their first use.
- The script enters its own folder at the start, because it looked for `.env.local` where the caller stood.

The tests read the script as text. Not run: the script itself. `scripts/setup.ps1` still deletes the volume without
asking in the same situation; that is older behaviour and was not changed here.
