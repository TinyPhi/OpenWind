## [Unreleased — Third-party calls by a service key are audited as the service (#1473)]

### Changed

- **Service key calls in the audit log:** a third-party API call made with a service key is now stored in `admin_audit_log` with `actor_type = 'service'` and `actor_id = 'service:<registered service id>'`, with no acting person and the key's id in `metadata.apiKeyId`. Before, these rows were stored as `actor_type = 'api_key'` with the key's id, so the Third-Party Access Log showed the key's name and not the service's. This covers every third-party route and the "created" row for a ticket a service creates. Calls made with a person-backed partner key keep their attribution. Rows written before this change keep their `api_key` form; the runbook's query for one service covers both.
- **Third-Party Access Log:** a service row shows the registered service's name and the key's id. Filtering by a key id also finds the rows of the service that key belongs to.
