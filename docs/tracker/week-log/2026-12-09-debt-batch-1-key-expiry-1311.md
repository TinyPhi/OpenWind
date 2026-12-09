# 2026-12-09 — Debt batch 1, part 1: key expiry notices and banner (#1311)

First part of batch 1 of the engineering debt screen ([screen](../../reviews/engineering-debt-screen-2026-12-09.md), issue #1311): the four items about API key expiry.

## Done

- **#1286 G1, who is told.** `chooseRecipients`: the key's creator while they are still an admin of the tenant; otherwise the tenant's current admins, sorted, at most ten; the creator when the admin list is empty or cannot be read (no organisation to ask, identity provider down). The admin list is fetched once per tenant per run and only when a notice is actually due. One notification carries all recipients; a live push goes to each. The notice names only the key and its date.
- **#1286 G2, the comments.** The worker header, the 0175 migration comment and the schema doc said `expires_at` never changes. Rotation shortens it. They now say it only ever shortens, so the single marker column only moves towards a tighter threshold, and that a change extending an expiry would have to clear it. Comment-only edits to an applied migration.
- **#1284 G1, the banner.** `GET /api-keys?expiringWithinDays=N` filters on the server (soonest first, same "replacement is live" rule as the notices), so a page of newer keys can no longer hide the ones that expire first. The banner asks for 14 days.
- **#1284 S3.** The banner's inline `hsla(...)` colours are replaced by the existing `alert-warning` class.

## Checked

- Worker: 32 unit and real-database tests (creator still admin, creator gone, list unreadable, list empty, no organisation, asked once per tenant, marker set so admins are not told twice). API: 7 real-database tests with 110 newer keys around the expiring ones, including the proof that the plain list misses them. Banner: 8 tests. Typecheck and lint clean for worker, api, admin-ui and db.
- Can it fail: with the recipient rule reduced to "always the creator" three tests fail; with the successor rule disabled and with the order reversed, the API tests fail. Files restored byte-identical.

## Security review

`security-reviewer` on the diff: no cross-tenant leak (the admin list is read for the organisation of the same tenant row as the keys, `zitadel_org_id` is unique, the cache is keyed by it), no unsafe interpolation in the new SQL fragment, the route still needs admin and introspection and returns the same columns, and the notice names only the key and its date. No defect. Limits recorded, not fixed:

- When the admin list is empty or cannot be read, the notice still goes to the creator, even if they have left (the previous behaviour; it favours delivering the notice).
- The admin list is one page of up to 1,000 grants, cached for up to 5 minutes, so a just-demoted admin can still receive a notice and a very large organisation could mis-route one.
- Recipients are sorted by user id and capped at ten, so a large admin team always notifies the same ten.
- If any code path ever extends an expiry, it must clear `expiry_notice_days`, or the notices for the new date are skipped.
