# @platform/teams

Teams, services and on-call primitives, and the cross-tenant foreign-key check that the on-call
routing (3E) and scheduler (3F) tracks share. Design: ADR-016 and `docs/specs/oncall-routing.md`.

## It depends on `zod`, on purpose

`config-fields.ts` holds the field schemas for a team, a service and an on-call label
(`TeamFieldsSchema`, `ServiceFieldsSchema`, `OnCallLabelSchema`). Both `apps/api` (the admin routes)
and `apps/worker` (the demo-pack apply) validate against them. The worker cannot import from
`apps/api`, so the schemas live here, and they are Zod schemas, so this package needs `zod` itself.
That is not a layering slip, and `zod` is not to be removed or moved to a peer dependency.

Keep the range the same as the apps' (`^4.6.7` at the time of writing). A Zod schema built by one
copy of `zod` and parsed through another is the case to avoid, and the same range keeps pnpm to one copy.

Everything else here uses `@platform/db`, `@platform/config` and `@platform/logger` only.
