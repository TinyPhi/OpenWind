## [Unreleased — a partner key can no longer pose as a registered service (#1562)]

### Security

- **`POST /api-keys` refuses an `oidcClientId` that starts with `service:`.** A service key's records store `service:<registered service id>` as their origin client, and the "External · app" tag names the registered service from it. A tenant admin could mint a partner key with that prefix, so every ticket, sub-ticket and comment it created would read as one of the tenant's services. The create call now returns `422 VALIDATION_ERROR`, whatever the letter case, with leading spaces ignored. No other tenant was reachable.

### Changed

- **API contract:** a client id that starts with `service:` was accepted before and is now refused. A client id that only contains `service:` later on (for example `acme-service:sync`) is still accepted.

### Not in this change

- Rotation carries the client id forward unchanged, so a key minted with the prefix before this change keeps it. The service keys runbook has a read-only query that lists any such key.
