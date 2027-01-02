# 2027-01-02: Admin UI entry bundle reduction and page-load API deduplication

Branch: `perf/PLAT-1847-admin-ui-bundle-and-network` (Issue #1847)

## Changes

- **Entry bundle splitting (`App.tsx`, `lazy-routes.ts`, `global-alert-dialog.tsx`, `global-alert-dialog-view.tsx`, `whatsapp-consent-gate.tsx`, `whatsapp-consent-dialog.tsx`):**
  - Moved `AccessDenied` to `lazy-routes.ts` (updated `lazy-routes.test.ts` manifest to 37 routes).
  - Split Radix `AlertDialog` rendering into lazy chunks loaded only when `GlobalAlertDialog` has a queued alert or `WhatsAppConsentGate` requires consent, keeping event listeners and child rendering eager.
  - Entry bundle dropped from `624.43 kB` raw / `192.7 kB` gzip (`72` chunks) to `556.09 kB` raw / `171.0 kB` gzip (`80` chunks) — `-68.34 kB` raw / `-21.7 kB` gzip (`-11.3%`).
- **Page-load & navigation API deduplication (`notifications-client.ts`, `dashboard.tsx`, `use-member-details.ts`, `layout.tsx`, `use-users.ts`, 7 picker/lookup screens):**
  - Added 15s TTL caching (invalidated on mutations, logout, and WebSocket `notification`/`read` events) for initial `listNotifications()`, and derived `Dashboard` unread count from page 1 when `nextCursor === null`.
  - Added `{ enabled?: boolean }` to `useMemberDetailsVisible` and gated `Layout`'s call on `isCustomer`.
  - Added `loginName?: string | null` to `TenantUser`, routed 7 picker/lookup screens through `fetchUsersShared()`, and invalidated the cache on user erasure in `pages/users.tsx`.
  - Real Chrome `/dashboard` initial load dropped from `13` to `10` API calls (`0` duplicates), and 3-screen SPA navigation `/api/users` calls dropped from `3` to `1` (`-67%`).
