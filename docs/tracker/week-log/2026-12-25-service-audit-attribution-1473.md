# GH #1473 — Third-party calls by a service key are audited as the service (follow-up 1)

- **Date:** 2026-12-25
- **Branch:** `feat/PLAT-1473-service-audit-attribution`
- **Scope:** the first follow-up under "Follow-ups after PR 3 (#1525)" on #1473 (abmish).

## Changes

- `apps/api/src/routes/third-party/audit-actor.ts`: `thirdPartyAuditActor` gives the actor columns of a third-party
  audit row. Person-backed key: `api_key`, the key's id, the person as `acting_person_id` (unchanged). Service key:
  `service`, `service:<id>`, no acting person, the key's id in `metadata.apiKeyId`.
- Every `admin_audit_log` write in the third-party routes uses it: `workflows.ts`, `workflow-fields.ts`, `tickets.ts`
  (view, view denied), `list-tickets.ts`, `comments.ts`, `children.ts`, `transitions.ts`, `attachments-download.ts`,
  `attachments-reference.ts` (which now takes `isService`).
- The ticket "created" row comes from the entity engine's audit hook. `CreateEntityInput.actorType` and
  `EntityAuditActorType` accept `"service"`, `workflow_events.triggered_by` maps it to `api` as for `api_key`, and a new
  optional `auditMetadata` reaches the hook as `metadata` (`apps/api/src/app.ts` passes it to `writeAuditEntry`). For a
  service-created ticket the create event's `actor_id` and the assignment event's `assignedBy` are now `service:<id>`,
  as they already were for a service's sub-tickets.
- `admin/third-party-access-logs.ts`: `applicationKeyId` is `metadata.apiKeyId` on a service row, and an `application`
  (key id) filter matches `actor_id` or `metadata.apiKeyId` (new `actorOrApiKeyId` option on `queryAuditLog`), so the
  API key page's panel lists a service key's calls and only that key's.
- Runbook "Auditing service actions" updated; changelog fragment added.

## Tests

- `service-audit-attribution.test.ts`: one test per third-party route asserting the row written for a service caller,
  and three asserting a person-backed key's rows are unchanged. Transitions: the T20 gate still returns 403 for a
  service and writes no `api_key` row; the route already passes the service actor for when T20 lifts the gate.
- `audit-actor.test.ts`, three new cases in `third-party-access-logs.test.ts`.
- Isolation (CI): `third-party-service-audit-attribution.isolation.test.ts` stores a real row through `GET /workflows`
  and reads it back through the Access Log (name, key id, key filter, other tenant sees nothing);
  `third-party-ticket-create.isolation.test.ts` checks the engine's "created" row and `triggered_by = 'api'`.

## Not done here

- `list-tickets.ts` is not mounted in `routes/third-party/index.ts`, so `GET /workflows/:id/tickets` is not served;
  its audit row is wired anyway. Mounting it is a separate change.
- The 3A row in `roadmap-tracker.md` is left for the last of the four parallel #1473 follow-up PRs to merge, to avoid
  four PRs editing the same line.

## CI follow-up: service creates returned 500

- The new service-create isolation test was the first to create a ticket with a service key against a real database.
  It failed on `entity_instances_origin_all_or_nothing`: since #1524, `tickets.ts`, `children.ts` and `comments.ts`
  set `origin_mechanism = 'api'` and a performer for a service but no OIDC client id, and migration 0091 needs all
  three or none. `service-caller.test.ts` mocks the database, so it never saw this.
- First fix (`261d663b`): leave all three origin columns null for a service. **Reversed by the owner on 2026-12-25**
  in favour of #1558 (PR 1560): a service's records are tagged with its own identity, `service:<id>`, as both the
  origin client and the performer. This PR now carries PR 1560's three route lines unchanged, so the two merge in
  either order, and leaves the origin columns' tests to PR 1560.
- The null-origin assertions are gone. The suite is renamed `third-party-service-event-actor.isolation.test.ts` and
  keeps the event-actor checks below; the unit route test now expects `service:<id>` in all three origin fields.

## Review follow-up (PR 1555)

- G-1: the first version widened a key filter to `service:<id>`, which also returned the service's other keys' rows
  (for example the key that replaced it at rotation). `queryAuditLog` now takes `actorOrApiKeyId`, matching `actor_id`
  or `metadata->>'apiKeyId'`, and the Access Log uses it instead of looking up the service. The isolation suite adds a
  second key of the same service and checks a filter on the first key leaves its rows out.
- S-2 was already covered (`audit-actor.test.ts` passes a spoofed `apiKeyId`). S-1: isolation runs in CI only here
  (Windows, no WSL2 stack).

## Second review follow-up (abmish, PR 1555)

- Sub-ticket create event: `children.ts` passes the `thirdPartyAuditActor` fields to `createChildRelation`, which now
  takes `actorType: "service"` (mapped to `triggered_by = 'api'`) and `auditMetadata` (merged under the event's own
  keys). The comment event records `actorType: "service"` and `apiKeyId` for a service. The service event-actor isolation
  suite checks both events against their `admin_audit_log` row.
- Migration 0190: `admin_audit_log_tenant_api_key_idx` on `(tenant_id, metadata ->> 'apiKeyId')`, so the key filter's
  OR can use two indexes. `lock_timeout` and a Locking note as 0188; a planner-only isolation test.
- No change for the OIDC client question: a person-backed key with no client returns 401 before any create in all three
  routes. No change for older service rows: before this PR they were stored with the key id in `actor_id`, which the
  filter still matches, and nothing on `main` wrote `actor_type = 'service'`.

## Third review follow-up (PR 1555, review of 70d02325)

- M-1: this PR and PR 1560 both added a service-key test at the same spot in
  `third-party-ticket-create.isolation.test.ts`, so they conflicted. This PR's test now sits at the end of the
  `describe`, and `git merge-tree` against PR 1560's head is clean, so the two merge in either order, tests included.
- G-1: a top-level ticket's create event names the service (`actorType: "service"`, `apiKeyId`), as the sub-ticket's and
  comment's do; the ticket-create isolation test checks it. G-2: `referenceAttachments` takes `isService` as a required
  argument.
- S-1: the audit hook's `metadata` doc says it must not carry field values. S-2: the comment event's `triggered_by` is
  `api`, not `api_key`. S-3: the Access Log no longer stores a service's name under its bare id. S-4: migration 0190 is
  the next free number; whoever merges a second migration must renumber and update `_journal.json`.

## Approval follow-up (abmish, review of ec26e3ec)

- PR 1567 (#1505, T20) removes the transitions gate and `isService` from the `actingPerson` destructure in
  `transitions.ts`, and this PR's two audit calls used that variable. They now read `c.get("actingPerson")`, so
  `git merge-tree` with PR 1567 leaves no reference to the removed variable.
- Both PRs add migration 0190, so `_journal.json` conflicts. Whichever merges second renumbers its migration (noted on
  #1505).
- After PR 1560 merged (and `main` was merged in): the changelog says partner comment events also move to
  `triggered_by = 'api'` and older rows keep `api_key`, and a test comment no longer splits a sentence.
