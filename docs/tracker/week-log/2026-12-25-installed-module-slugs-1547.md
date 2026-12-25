## 2026-12-25 — only module slugs count in `installed_modules`, in the worker too (#1547)

**Session type:** Bug fix
**PR:** the one that closes #1547
**Branch:** `fix/PLAT-1547-installed-module-slugs`

### Done

- Follow-up to #1470. The sandbox reset, `demo:apply --wipe` and the packs' required-modules check now read
  the list through `installedModuleSlugs` (`apps/worker/src/installed-modules.ts`). Before, an entry such as
  `5` made a pack reset or a wipe refuse with "standard modules installed", and a nested `["crm"]` counted
  as `crm`.
- The API also leaves out text that is not a slug, such as `""`. It warns only when an install or uninstall
  writes the list back without the dropped entries. A plain read logs at `debug`.

### Verification

- New tests fail on the old code: 4 API cases against a real Postgres 16, 5 worker unit cases.
- `apps/worker` unit suite: 1,015 of 1,020 pass; the 5 failures are the known Windows ones.

### Good to know

- The slug rule is written in both `apps/api` and `apps/worker`, with a comment in each naming the other.
