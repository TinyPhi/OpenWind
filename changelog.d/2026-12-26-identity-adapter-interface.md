## [Unreleased — changelog entries are files in `changelog.d/`, so pull requests stop conflicting on `CHANGELOG.md`]

### Added

- **A provider-neutral identity interface, with Zitadel as the first adapter (#1638, ADR-032 Stage 1, slice S0).** `packages/auth` now exposes one interface for verifying tokens, roles, users, organisations and service keys, a neutral identity shape, a declaration of what each adapter can do, and contract tests that any adapter must pass (an expired, mis-issued, mis-addressed, unsigned, wrongly signed, or revoked token is rejected). Nothing calls it yet and nothing changes: the callers move over in the next slices. A new setting `IDENTITY_PROVIDER` selects the adapter; it defaults to `zitadel` and any other value stops startup, so no existing deployment needs a change.
