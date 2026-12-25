## [Unreleased — Third-party calls by a service key are audited as the service (#1473)]

### Changed

- **Service key calls in the audit log:** a third-party API call made with a service key is now stored in `admin_audit_log` with `actor_type = 'service'` and `actor_id = 'service:<registered service id>'`, with no acting person and the key's id in `metadata.apiKeyId`. Before, these rows were stored as `actor_type = 'api_key'` with the key's id, so the Third-Party Access Log showed the key's name and not the service's. This covers every third-party route and the "created" row for a ticket a service creates. Calls made with a person-backed partner key keep their attribution. Rows written before this change keep their `api_key` form; the runbook's query for one service covers both.
- **Third-Party Access Log:** a service row shows the registered service's name and the key's id. Filtering by a key id finds that key's calls, including a service key's, and not those of the service's other keys. Migration 0190 adds an index on `admin_audit_log (tenant_id, metadata ->> 'apiKeyId')` for this filter; building it briefly holds up writes to the audit log, so run it in a quiet period on a large installation.
- **Sub-tickets and comments by a service key:** their workflow events now name the service too (`actorType = 'service'`, the key id, no acting person), matching the audit row.

### Fixed

- **A service key can create tickets, sub-tickets and comments:** since #1524 turned minting on, these calls returned 500 on `main`, because the routes tagged the record with `origin_mechanism = 'api'` and a performer but no OIDC client id, and the `*_origin_all_or_nothing` checks (migration 0091) need all three or none. A service key has no OIDC client, so a service-created record now carries no origin tag. Partner keys' records are tagged as before.
