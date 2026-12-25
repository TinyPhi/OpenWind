## [Unreleased — Third-party calls by a service key are audited as the service (#1473)]

### Changed

- **Service key calls in the audit log:** a third-party API call made with a service key is now stored in `admin_audit_log` with `actor_type = 'service'` and `actor_id = 'service:<registered service id>'`, with no acting person and the key's id in `metadata.apiKeyId`. Before, these rows were stored as `actor_type = 'api_key'` with the key's id, so the Third-Party Access Log showed the key's name and not the service's. This covers every third-party route and the "created" row for a ticket a service creates. Calls made with a person-backed partner key keep their attribution. Rows written before this change keep their `api_key` form; the runbook's query for one service covers both.
- **Third-Party Access Log:** a service row shows the registered service's name and the key's id. Filtering by a key id finds that key's calls, including a service key's, and not those of the service's other keys. Migration 0190 adds an index on `admin_audit_log (tenant_id, metadata ->> 'apiKeyId')` for this filter; building it briefly holds up writes to the audit log, so run it in a quiet period on a large installation.
- **Tickets, sub-tickets and comments by a service key:** their workflow events now name the service too (`actorType = 'service'`, the key id, no acting person), matching the audit row. Every third-party comment's event, a partner key's as well as a service key's, now has `triggered_by = 'api'`, the canonical value, instead of `api_key`. Comment events written before this change keep `api_key`, so reporting SQL that counts API comments should match both values.

### Not in this change

- **Service-key ticket, sub-ticket and comment creates returning 500** is fixed by #1558 (PR 1560), which tags these records with the service's own identity (`service:<id>`). This change carries the same three route lines so the two merge cleanly.
