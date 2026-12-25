## [Unreleased — re-enabling a disabled registered service asks for confirmation (#1473, G-3)]

### Changed

- **API contract: `PATCH /api-keys/services/:id` with `status: "active"` on a disabled service now needs confirmation when that brings keys back.** Disabling a service stops its keys at auth lookup but does not revoke them, so re-enabling it used to bring every unrevoked, unexpired key back into use silently, a compromised one included. If the service has any such key, the request now returns `409 REACTIVATION_CONFIRMATION_REQUIRED` with `keyCount` and `keys` (each live key's `id`, `name` and `lastUsedAt`, most recently used first, at most 50) and changes nothing. Resend with `confirmReactivateKeys: true` to re-enable.
- A re-enable returns `reactivatedKeyCount` in `data`, and the `registered_service` audit entry records it in `metadata.reactivatedKeyCount`.

### Not changed

- Re-enabling a service that has no live keys, an `active` to `active` request, and renames or contact-email edits need no confirmation.
- No admin-ui screen calls this route today, so no screen changes.
