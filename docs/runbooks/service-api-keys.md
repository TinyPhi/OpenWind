# Service API Keys

- **Owner:** Platform Security / Tenant Admins
- **When to use:** Registering, operating, rotating, disabling, or transferring `source_slug` for an in-tenant service API key (`key_kind = 'service'`).
- **ADR:** ADR-012 Amendment 1 (`#1473`), integration contract D3 (`#1472`, `#1508`).

## `contact_email` Policy (Role or Group Mailbox Only)

`registered_services.contact_email` **must be a role or group mailbox** (for example, `integrations-ops@company.example`), **never an individual person's email address**.

Why this matters (ADR-012 Amendment 1 S7):

- `contact_email` is intentionally **excluded from user data exports** because it is operational contact metadata for the service, not a person's profile record.
- If a personal email address were entered by mistake, update it immediately via `PATCH /api-keys/services/:id` to a shared team/role alias.
- **On user erasure** (G-1, #1473), a `contact_email` equal to the erased member's email (case and surrounding spaces ignored) is replaced with `[REDACTED]`, and the audit log gets a `registered_service` `updated` entry with `reason: "contact_email_erased"` for each such service. These entries have a user actor, so the Third-Party Access Log does not show them: search the admin audit log (`GET /admin/audit?resourceType=registered_service&action=updated`) for that reason and set a role mailbox on each service. Only the member's **current** email is matched: a person with no membership in the organisation has no email on record there, and an earlier address, a `+tag` variant or an alias of the same mailbox is not caught. When an erasure request names other addresses, check every service's contact by hand (`GET /api-keys/services`) and change any that match.
- **After redaction the service has no outside contact.** The key-expiry notice skips a contact that is not an address, so only the key's creator or the tenant's admins are told until an admin sets a new role mailbox.

### Partner key contact (`api_keys.application_contact_email`)

The same policy applies to the contact on a partner key (an action-scoped third-party key, ADR-012): it should be a role or group mailbox. It is left out of user data exports for the same reason, and rotation and Emergency Rotate copy it onto the replacement key.

- **On user erasure** (#1561), an `application_contact_email` equal to the erased member's email (case and surrounding spaces ignored) is replaced with `[REDACTED]` on every key of the organisation, revoked and expired ones included, so a later rotation cannot carry the address forward. The audit log gets an `api_key` `updated` entry with `reason: "contact_email_erased"` for each such key. As for a service, find them in the admin audit log (`GET /admin/audit?resourceType=api_key&action=updated`), not the Third-Party Access Log. Only a live partner key (unrevoked, action-scoped) needs a new contact, and only it accepts one: set a role mailbox with `PATCH /api-keys/:id`. A revoked or legacy key returns 404 there and keeps `[REDACTED]`. The same limits apply as for a service: only the member's current email is matched, so check other addresses an erasure request names by hand (`GET /api-keys`).

## Day-to-Day Operations

All mutating operations require a signed-in tenant admin (`apikey:` callers are refused with `403 FORBIDDEN`).

### Registering a service & minting a key

- Call `POST /api-keys` with `keyKind: "service"`, ticket action scopes (excluding `entity:ticket:delete`), and either:
  - an existing active `serviceId`, or
  - inline `serviceName`, `serviceContactEmail` (role mailbox), and optional `sourceSlug` (`^[a-z0-9-]{1,64}$`).
- `entity:ticket:transition` is allowed on a service key, but the service can make only the workflow transitions an admin has marked "Services may make this transition" (`servicePermitted`, off by default). Any other transition returns `403 TRANSITION_FORBIDDEN`. A transition into a final step can never be marked (`422 SERVICE_PERMITTED_TERMINAL`). If a product reports 403s on a transition it should be allowed to make, check the switch on that transition in the workflow editor, and look for `workflow.transition_service_permitted_updated` in the audit log to see who changed it.
- Service keys have a 365-day lifetime (`API_KEY_SERVICE_TTL_DAYS` in `@platform/auth`).
- The `api-key-expiry-worker` sends expiry notices at 14 days and 3 days before expiration **to the key's creator** (or current tenant admins if the creator is gone), in-app and by e-mail. For a service key it also e-mails `registered_services.contact_email` (Q-A2, `#1473`). The contact is read when the e-mail goes out, gets the e-mail only (no in-app notice), is skipped when it is an address one of those people already receives, and is skipped while the service is `disabled` or when the stored value is not an e-mail address (an erased contact); the creator or admins are still told. The contact's e-mail has its own wording: it names the service and the expiry date, asks the reader to have an OpenWind administrator rotate the key, and has no link, because a role mailbox has no account to open the admin UI with. It is sent separately, after the people's e-mail, and is best-effort: a failed send (for example a temporary error at the mail provider) is logged and **not retried**, because a retry would resend to the people. The 3-day notice is the second chance; if the error log shows `service contact e-mail failed`, tell the contact directly. With outbound e-mail switched off, the contact gets nothing.

### The reserved `service:` client id (#1562)

A service key's records carry `service:<registered service id>` as their origin client id, and the "External · app" tag names any such value from `registered_services`. `POST /api-keys` therefore refuses a partner key whose `oidcClientId` starts with `service:` (any letter case, leading spaces ignored) with `422 VALIDATION_ERROR`. Rotation copies the client id unchanged, so a key minted before this check keeps the prefix. To find one, run this read-only query as a superuser or the migration role:

```sql
SELECT tenant_id, id, name, application_name, oidc_client_id, revoked_at, expires_at
FROM api_keys
WHERE lower(regexp_replace(oidc_client_id, '^[\s\u00a0\ufeff\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+', '')) LIKE 'service:%';
```

The pattern removes the same leading characters as the route's `trim()` (tabs, newlines and Unicode spaces as well as spaces), so it finds every value the route would have refused. The route is the only place a partner key's client id is written, so there is no database constraint behind it (decided 2026-12-25, #1579). If another write path is added, such as a bulk import, give it the same check or add a constraint then.

It should return no rows. A row it returns is a partner key whose records read as one of the tenant's services: revoke it with `DELETE /api-keys/:id` and mint a new key with the application's real client id. Don't rotate it: rotate and emergency rotate copy the client id into the replacement. Revoking stops new records, but the records the key already made keep `service:<id>` as their origin client and still show as the service. To tell them apart from the service's own records: on a record a real service made, `origin_performer_user_id` equals `origin_oidc_client_id`; on one the partner key made, the performer is a person's id.

### Rotating keys

- **Planned rotation:** `POST /api-keys/:id/rotate` — issues a replacement with a new 365-day lifetime and keeps the predecessor valid during the 24-hour overlap window (`API_KEY_ROTATION_OVERLAP_HOURS`).
- **Compromised key:** `POST /api-keys/:id/emergency-rotate` — kills the target (and any live successor) immediately with zero grace period.

### Disabling a compromised or retired service (kill switch)

- Registered services are **disabled, never hard-deleted** (no `DELETE` route exists; see `#1508` and contract D3).
- Disable immediately via `PATCH /api-keys/services/:id` with `{ "status": "disabled" }`.
- Every key linked to the service is rejected with `401` on auth lookup immediately, and its `source_slug` stays reserved.
- **Warning:** re-enabling a disabled service (`status: "active"`) **brings its same existing keys back to life**. For a suspected key compromise, always use `POST /api-keys/:id/emergency-rotate` (zero grace) instead of relying on disable/re-enable.
- Re-enabling asks for confirmation (G-3, #1473). If the service has any unrevoked, unexpired key, `PATCH` with `{ "status": "active" }` returns `409 REACTIVATION_CONFIRMATION_REQUIRED` with `keyCount` and `keys` (each live key's `id`, `name` and `lastUsedAt`, most recently used first, at most 50) and changes nothing. Revoke any key you do not trust first (`DELETE /api-keys/:id`; emergency-rotate refuses a disabled service), then resend with `{ "status": "active", "confirmReactivateKeys": true }`. The response's `reactivatedKeyCount` and the audit entry's `metadata.reactivatedKeyCount` record how many keys came back.

### Transferring a `source_slug` to a successor service

- Call `POST /api-keys/services/:id/transfer-slug` with `{ "targetServiceId": "<uuid>" }`.
- In one atomic transaction, the source service is disabled, its `source_slug` is cleared, the successor receives the slug, and both changes are written to `admin_audit_log`.
- Pre-T3 work items created without a `source_system` stay with their original creating service and are handled manually by an admin (`#1505`).

### Auditing service actions

- Migration `0189_audit_log_actor_type_service.sql` adds `'service'` to `audit_log_actor_type_check` and `AuditActorType` in `@platform/audit`, ready to distinguish machine callers (`actor_type = 'service'`, `actor_id = 'service:<id>'`) from human users and dual-identity partner keys (`actor_type = 'api_key'`).
- **Third-party routes write `service` rows.** A call made with a service key is stored with `actor_type = 'service'`,
  `actor_id = 'service:<id>'`, no `acting_person_id`, and the key that made the call in `metadata.apiKeyId`. This
  covers every third-party route and the "created" row the entity engine writes for a ticket a service creates. A
  person-backed key's rows are unchanged: `actor_type = 'api_key'`, the key's id, and the person in `acting_person_id`.
  The Admin Third-Party Access Log (`GET /admin/third-party-access-logs`) shows the registered service's name, reports
  `metadata.apiKeyId` as `applicationKeyId`, and a filter on a key's id finds that key's rows only, not those of the service's other keys.
- User erasure (`anonymizeAuditLogForTenant`) keys strictly on `actor_type = 'user'`, so `actor_id` on `actor_type = 'service'` rows is never overwritten.
- **All actions by one service in the last 30 days.** Calls made before the routes wrote `service` rows are stored as
  the service's keys' rows (`actor_type = 'api_key'`, `actor_id` = the key's id), so the query covers both forms. It
  also covers keys the service has rotated away, since a rotation adds a key row and keeps the old one:

  ```sql
  SELECT a.created_at, a.action, a.resource_type, a.resource_id, a.actor_type, a.actor_id
  FROM admin_audit_log a
  WHERE a.tenant_id = :tenant_id
    AND a.created_at > now() - interval '30 days'
    AND (
      (a.actor_type = 'api_key' AND a.actor_id IN (
        SELECT k.id::text FROM api_keys k
        WHERE k.tenant_id = :tenant_id AND k.service_id = :service_id))
      OR (a.actor_type = 'service' AND a.actor_id = 'service:' || :service_id)
    )
  ORDER BY a.created_at;
  ```

### Deploying migration 0189

- The migration runner applies every pending migration in **one transaction**. The `ACCESS EXCLUSIVE` lock that
  `DROP CONSTRAINT` and `ADD CONSTRAINT ... NOT VALID` take is held until that transaction commits, so `VALIDATE
CONSTRAINT` scans `admin_audit_log` while the table is still locked: writes to the audit log, and so every audited
  request, wait for the scan. Deploy it at a quiet time, and check the table's size first on a large tenant base.
- The 2-second `lock_timeout` only bounds the wait to _take_ the lock. If it fires, the whole migration run rolls
  back and can be retried; nothing is left half-applied.
- **Rollback:** once any `actor_type = 'service'` row exists, keep the CHECK widened. Narrowing it would fail on those
  rows, and audit rows are never deleted to make it pass.
