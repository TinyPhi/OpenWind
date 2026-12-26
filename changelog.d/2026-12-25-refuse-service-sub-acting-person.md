## [Unreleased — changelog entries are files in `changelog.d/`, so pull requests stop conflicting on `CHANGELOG.md`]

### Security

- **A partner's acting-person token can no longer claim a service identity (#1575).** A partner key that runs its own identity provider controls the `sub` claim, so it could name a person `service:<id>`. That person then showed as the service in list views and was dropped from notifications. The API now refuses such a token with the same 401 as every other acting-person failure; the check ignores case and leading whitespace, the same rule as the key route. A real service key keeps its `service:<id>` identity. No partner is known to send such a `sub`.
