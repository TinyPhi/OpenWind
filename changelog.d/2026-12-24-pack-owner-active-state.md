## [Unreleased — a solution pack refuses an owner whose Zitadel account is not active (#1529)]

### Fixed

- **A deactivated or locked admin can no longer own a solution pack.** `--owner` already had to hold the tenant
  `admin` role. A Zitadel grant outlives a deactivated or locked account, so the apply now also reads the owner's
  Zitadel state and refuses anything but `USER_STATE_ACTIVE`, including a user Zitadel no longer knows. If the
  state cannot be read, the apply is refused and can be retried.

### Added

- **`readUserState(userId)` in `@platform/auth`.** It reads one user's Zitadel state live, without a cache, and
  tells "no such user" apart from "Zitadel could not answer" (`complete: false`), so a caller can fail closed.
  `readUserRoles` and its other callers are unchanged.
