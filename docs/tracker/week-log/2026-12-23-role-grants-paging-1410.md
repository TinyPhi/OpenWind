## 2026-12-23 — read every role grant of a large organisation (#1410)

**Session type:** Bug fix
**PR:** the one that closes #1410
**Branch:** `fix/PLAT-1410-role-grants-paging`

Follow-up G-5 of the #1220 review. Part of #1228 (ADR-025).

### Done

- `listUserRolesByUserId` read one page of 1,000 grants. It now reads every page, up to 100,000 grants.
- Zitadel (checked in the source of v4.20.6, the version `setup.sh` starts) does not sort this search
  and has no option to, so pages can overlap and leave a grant out. The new `readUserRoles` also says
  whether the list is `complete`: with more than one page, as many different grants as Zitadel's
  total, and a total that did not change between pages.
- An incomplete list is not cached. WhatsApp treats it as unknown and retries, as when Zitadel cannot
  be read. The other callers still use what was read, also when a later page fails.
- An empty result after a failed token request stayed in the cache for good, so no retry could succeed.
  It is now dropped, as `listOrgUsers` already did.

### Good to know

- An organisation with up to 1,000 grants still needs one request, as before.
- If one grant is removed and another added between two pages, the total stays the same and the check
  can miss it. The list is read again after 5 minutes.
- If the pages never agreed for a large organisation, WhatsApp would keep retrying and send it nothing.
  That has not been seen; each retry reads the list again, and a warning is logged.
- Zitadel's v2 `ListAuthorizations` can sort. It is not used here because it also removes grants by
  permission after counting them, and every role lookup would move to it without a live Zitadel to
  check against. It is the next step if the warning ever shows up.
- `listOrgUsers` still stops at 10,000 users and logs it. Members past that are not reached by this fix.

### Verification

- The new tests for `@platform/auth` failed on the old code, and all pass now. They use a fake Zitadel
  with more than one page.
- Not run locally: a live Zitadel, and the isolation tests (no database; CI runs them).
