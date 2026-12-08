# 2026-12-08 — Admins see a warning when an API key is about to expire (#1254, banner half)

The owner chose both an e-mail and a banner for expiring API keys. This entry is the banner. The e-mail job is a separate PR.

## Done

- **`keysExpiringSoon` (`pages/api-keys/status.ts`):** returns the keys that expire within 14 days, soonest first. Only keys whose derived status is "active" count: revoked and expired keys need no warning, and a "rotating" key already has a live successor.
- **`ApiKeyExpiryBanner`:** shown at the top of the dashboard to tenant admins. It names up to three keys, says how many more there are, and links to the API Keys page. It is not shown while an admin is viewing as another user.
- **Quiet by design:** a non-admin never calls the key list (the endpoint is admin-only, and the role comes from the user's own token via `usePermissions`). A failed load shows nothing, because the API Keys page reports its own errors.
- **Strings:** four keys in the `apiKeys` namespace in all 11 locales, as English text like the other stubs, with the singular and plural forms.
- **Tests:** six unit tests for the helper and six for the banner. With the status filter removed, three of them fail; the file was restored byte-identical. The dashboard test mock gained `usePermissions`.

## Left alone

- The existing amber badge on the keys list still uses 30 days; the banner uses 14, the first e-mail threshold.
- The e-mail to the key's creator at 14 and 3 days is the next PR.
