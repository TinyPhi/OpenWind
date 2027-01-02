# Week log — 2027-01-02 — Access-check lockouts and slow ticket lists

Branch: `perf/PLAT-1834-access-check-and-ticket-list` (Issue #1834)

## Access check

- `apps/api/src/middleware/rate-limit.ts`: `GET /auth/access` counts against the general per-IP limit (500 a minute)
  instead of the auth-route limit (10 a minute, shared with `/api-keys`). Both method (`GET`) and path (`/auth/access`)
  are matched exactly, so non-GET requests and every other `/auth` path keep the limit of 10. The tenant limit in
  `requireAuth()` still applies to the check.
- Tests in `rate-limit.test.ts`: one that failed before the change, and five that hold the limit of 10 for other
  `/auth` paths, trailing slash, and non-GET requests.

Built API on a host with Postgres, PgBouncer and Redis from `docker-compose.yml`, `main` at `b6bc6e4e`. A local
stand-in served the signing keys and test tokens in place of Zitadel. 30 logins behind one address opened the app, one
every 2 seconds, and a refused login tried again every 15 seconds, for 90 seconds.

|                          | Before | After |
| ------------------------ | ------ | ----- |
| Got in on the first try  | 10     | 30    |
| Still locked out at 90 s | 20     | 0     |
| Requests refused (429)   | 78     | 0     |

Refused requests also count in the sliding window, so retries kept the window full and nobody recovered.

## Ticket lists

- `listEntities` sorts by `created_at, id` instead of `date_trunc('milliseconds', created_at), id`, so
  `entity_instances_cursor_idx` (migration 0023) serves each page. The cursor format is unchanged: the exact time is
  read back from the cursor's own row using the same visibility predicates (`tenant_id`, `entity_type_id`, `deleted_at`,
  `scopeToUserId`, `serviceScope`) so a crafted cursor cannot probe inaccessible rows, and `decodeCursor` validates
  UUID format and timestamp bounds so malformed cursors are ignored instead of raising Postgres errors. When a pivot
  row was deleted, `desc` adds 1 ms to the floored fallback so same-millisecond rows are never skipped.
- Lists filtered by a custom field, or limited to one person's records, still filter first and then sort. Postgres cannot
  estimate those jsonb filters, and in index order a search with one match went from about 50 ms to about 230 ms.
- Tests: paging seven rows created within one millisecond, in both orders, for every record and for one person's
  records. Both fail on the old sort.

Median of 15 alternating requests to the built API, before and after, on Postgres 16 behind PgBouncer with RLS and 200,000
tickets of one type. Both versions returned the same rows in the same order in every case.

| Request                                | Before | After |
| -------------------------------------- | ------ | ----- |
| Board: 5 pages of 100, newest first    | 562 ms | 94 ms |
| First page of 50                       | 83 ms  | 17 ms |
| First page, filtered by a common state | 73 ms  | 15 ms |
| A page halfway through the list        | 66 ms  | 14 ms |
| Ticket type with 2,000 tickets         | 16 ms  | 13 ms |
| One person's own list                  | 58 ms  | 59 ms |
| Custom-field filter with one match     | 52 ms  | 51 ms |

## Left as it is

- A signed-in page load made 11 API calls in the same setup (dashboard, `user` role), so the general limit allows about
  45 such page loads a minute from one address.
- The admin dashboard's key-expiry banner still calls `/api-keys`, which keeps the limit of 10. Its failure does not
  block the page.
- Removed the resolved access-check finding from `docs/reviews/pending-review-findings.md` (PR #1815 has merged).
- The smaller lists in `entity-types.ts`, `entity-relations.ts` and `child-relations.ts` keep the truncated sort.
