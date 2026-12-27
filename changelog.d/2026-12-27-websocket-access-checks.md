## [Unreleased — live notifications follow the sign-in checks (#1686)]

### Security

- The live notification connection now refuses a suspended or deleted organisation, an expired sandbox trial, an
  address outside the organisation's IP allowlist and a platform operator, and closes when the sign-in token
  expires. A malformed or dropped connection request can no longer stop the API. A burst of ticket subscriptions can no longer pass the per-connection limit.
