# 2026-12-28: narrower authorization lookup (#1339)

- `ensureSandboxUserRoles` now filters `ListAuthorizations` by user, project and organisation. The field names come from the Zitadel v4.20.6 protos; not run against a live server.
