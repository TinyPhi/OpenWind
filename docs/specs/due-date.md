# Due Date

> Every ticket carries a `due_date`, independent of workflow state and SLA, with its own
> "approaching" and "overdue" signals — separate from SLA breach notifications.

status: implemented (#347); the gaps in §B1 to §B3 are fixed (#1501, #1502, #1503)
created: 2026-08-06
updated: 2026-12-24

Restored 2026-12-24. The original spec (added in #347, deleted in the #619 docs restructure while code still cited it) is
recovered from git and brought up to date with the code as of `main` on that day. What changed since August: the
"approaching" signal (the original left it out of scope), the validation and mandatory rules from
[mandatory-ticket-fields](mandatory-ticket-fields.md), and the dashboards. Gaps found while checking the code against
the original are in §B; the three in code are fixed, and a `✗` in §R would mark any that is open.

---

## §G Goal

`entity_instances` has a system-level `due_date` (nullable `timestamptz`) on every ticket, whatever the module or admin
field config, at the same tier as `assigned_to` and not an `entity_fields` row. The people who may edit a ticket can set
and change it at any time, independent of workflow state (unlike SLA, it does not reset on a transition). Two
automatic signals hang off it, both separate from the SLA outbox and scheduler:

- **approaching**: two days before the due date, the ticket's stakeholders are notified;
- **overdue**: when the due date passes, an `entity.due_date_overdue` event drives `automation_rules`.

## §C Constraints

| constraint    | value                                                                                                                                                                                                                               |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| stack         | Hono API, Drizzle/Postgres, BullMQ, apps/admin-ui                                                                                                                                                                                   |
| durability    | own outbox rows, poller and queues, modelled on `sla-scheduler.ts` and `alert-scheduler.ts`; `sla-scheduler.ts` and `sla-breacher.ts` are never touched                                                                             |
| RLS           | no new table (the column lives on `entity_instances`); outbox rows use the existing `outbox_events` policy                                                                                                                          |
| timezone      | the browser reads and writes local time; the API takes and stores UTC (ISO 8601)                                                                                                                                                    |
| poll interval | `due-date-scheduler.ts` polls every 10 s, 50 rows at a time                                                                                                                                                                         |
| constants     | `STALE_DUE_DATE_THRESHOLD_MS` = 48 h; `DUE_DATE_APPROACHING_LEAD_MS` = 2 days. Neither is a setting                                                                                                                                 |
| out of scope  | per-ticket reminder offsets; recurrence; merging with the SLA or ticket-alert code paths; an overdue notification. (Audit entries for due date edits were out of scope until the owner decided on 2026-12-25 that they are in: R9.) |
| related specs | [mandatory-ticket-fields](mandatory-ticket-fields.md) decides whether a due date must exist and which values are accepted; this spec covers what a due date does once it is set                                                     |

## §I Interfaces

**Column.** `entity_instances.due_date timestamptz NULL` (migration 0052, no default). Schema: `dueDate` in
`packages/db/src/schema/entity-engine.ts`. Rows from before the migration were backfilled by
`0154_backfill_mandatory_ticket_fields.sql` (created_at + 7 days).

**Outbox events** (all in `outbox_events`):

| event                         | written by                                              | payload                                           |
| ----------------------------- | ------------------------------------------------------- | ------------------------------------------------- |
| `entity.due_date_scheduled`   | the entity engine, in the same transaction as the write | `{ tenantId, instanceId, entityTypeId, dueDate }` |
| `entity.due_date_overdue`     | `due-date-worker.ts` at fire time                       | scheduled payload plus `overdueAt`                |
| `entity.due_date_approaching` | `due-date-approaching-worker.ts` at fire time           | `{ tenantId, instanceId, entityTypeId, dueDate }` |

**Queues** (`apps/worker/src/queues.ts`): `due-date` and `due-date-approaching`, same job defaults as `slaQueue`.
Job ids are `duedate-{outboxEventId}` and `duedate-approaching-{outboxEventId}` (a dash: BullMQ refuses a colon).

**Entity engine** (`packages/entity-engine/src/engine.ts`): `createEntity`, `updateEntity`, `bulkCreateEntities` and
`bulkUpdateEntities` set `dueDate` as a system column, and call `rescheduleDueDate` in the same transaction: it marks any
undelivered `entity.due_date_scheduled` row for the instance delivered, then writes a fresh one if the new value is not
null. It does nothing when the value did not change. Reads return `dueDate` at the top level.

**API.**

| route                                       | `dueDate`                                                                                                                           |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `POST /entities`                            | required on create (ISO datetime)                                                                                                   |
| third-party ticket create, and child create | required                                                                                                                            |
| `POST /entities/bulk`                       | optional in the schema; the engine's mandatory-fields mode (`MANDATORY_FIELDS_MODE`, default `enforce`) rejects an item without one |
| `PATCH /entities/:id`, bulk PATCH           | optional; a datetime, never `null`                                                                                                  |

The PATCH gate is in `apps/api/src/routes/entities/update.ts`: admin or agent, the record's creator, or an admin of the
record's workflow. Anyone else gets 404, not 403.

**Automation.** The trigger `entity.due_date_overdue` is in the trigger union (`packages/automation-engine/src/types.ts`),
its payload schema is in `event-schemas.ts`, and rules are scoped by `entityTypeId` (`trigger-scope.ts`). The outbox poller
delivers it to the rule executor like any other event.

**Notifications.** `entity.due_date_approaching` is a notification type. Recipients are the creator, the assignee and
every user in `__accessUsers` (`notification-recipients.ts`), and it maps to the WhatsApp `ticket.sla` alert
(`whatsapp-alert-events.ts`, ADR-025). There is no overdue notification.

**Admin UI.** `record-detail.tsx`: an editable due date control, shown to the same people the API lets in
(`canChangeDueDate`), with a child ticket list that marks past-due, due-today and due-soon rows.

**Dashboards.** `view-builder.ts`: the personal view's `dueDates` section lists tickets with a due date, soonest first,
at most 20, each with `isOverdue` (due before now). `overview.ts` counts a ticket as overdue when it is not in a terminal
state and its due date is before now.

## §R Requirements

✓ means the code does this today, read from it on 2026-12-24. It is not a claim that a test covers it. ✗ marks a gap.

R1: Every ticket has a due date column that does not depend on module or admin field config.
✓ the column is nullable `timestamptz` on `entity_instances`; the value is never stored in `fields` or validated against `entity_fields`
✓ `dueDate` is accepted by create and update for every entity type

R2: The due date is independent of workflow state and of SLA.
✓ a transition leaves `due_date` as it was
✓ setting, changing or clearing `due_date` does not touch `workflow_states.sla_hours` or any SLA outbox row, and an SLA breach does not touch `due_date`

R3: Only people with edit rights on the ticket change the due date, and a ticket always keeps one.
✓ admin, agent, the record's creator and a workflow admin can change it; a user who is only the assignee gets 404 on the PATCH
✓ create requires a due date; PATCH and bulk PATCH reject `null`, so a due date can be moved but never removed (mandatory-ticket-fields R5)
✓ a changed value must be after the ticket's creation and not in the past; an untouched past value is kept, so an overdue ticket can still be edited (mandatory-ticket-fields R3)

R4: Passing the due date fires an overdue event, separate from SLA.
✓ writing a non-null `due_date` writes an `entity.due_date_scheduled` row in the same transaction, never one without the other
✓ at the due time the worker writes `entity.due_date_overdue` only if the ticket still exists, is not archived, and its `due_date` still equals the scheduled value
✓ rules configured on that trigger run through the outbox poller; with no rule, nothing visible happens
✓ a scheduled event the scheduler first sees more than 48 h after the later of its due date and the time it was written is marked delivered and never fires; one less than 48 h late by that measure fires at once (no dead-letter row, unlike SLA). A row written after its due date, such as a restore of a ticket already past due, fires at once however long ago the date was (§B2, #1509)
✓ a sub-ticket created through the child ticket path (UI, API, automation `create_child`, third-party children) writes its `entity.due_date_scheduled` row in the same transaction, like any ticket, unless its due date is already more than 48 h in the past: that path alone accepts a past date (create, bulk create and edit refuse one), and such a date is not scheduled (§B1, §B6, #1501, #1530)
✓ the worker writes one `entity.due_date_overdue` event per ticket and due date; a replayed or duplicate job writes no second one (§B3, #1503)

R5: Editing a due date replaces the pending events; none is stale or doubled.
✓ changing `due_date` supersedes the pending scheduled row and writes a new one, so the overdue event fires at the new time only
✓ a job already queued for an old value is a no-op at fire time (the worker compares the current value with the scheduled one)
✓ an unchanged value (same instant) writes nothing

R6: Archiving cancels the pending events.
✓ archiving a ticket marks the pending `entity.due_date_scheduled` row of the ticket and each archived descendant delivered, so nothing is scheduled afterwards
✓ a job already queued is not removed from Redis; the fire-time check finds the ticket archived and does nothing
✓ restoring an archived ticket writes a fresh `entity.due_date_scheduled` row for it and for each restored descendant that has a due date; one already past due fires its overdue event at once, unless that due date's event was written before the archive. The overdue job does not look at workflow state, so a restored closed ticket fires too (§B2, #1502, #1509)

R7: An approaching warning goes out two days before the due date.
✓ when the scheduler queues the overdue job for a future due date it also queues an approaching job for due date minus 2 days; if the ticket is already less than 2 days from due, it goes out at once
✓ at fire time the worker skips if the ticket is gone or archived, the value changed, or the due date has already passed
✓ the notification reaches the creator, the assignee and everyone with access to the ticket, in app and, where the tenant has it, as a WhatsApp `ticket.sla` alert
✓ no approaching warning is queued for a due date already in the past
✓ the worker writes one `entity.due_date_approaching` event per ticket and due date; a replayed or duplicate job, such as the one a restore re-arms while the first is still queued, writes no second one (§B3, #1503)

R8: The due date is visible where people work.
✓ the ticket page shows an editable due date to the people who may edit it, and does not offer an empty value
✓ the personal dashboard lists the soonest due dates (20 at most) and marks overdue ones
✓ the overview counts tickets overdue only while they are not in a terminal state

R9: Every due date edit is audited.
✓ an edit that changes a ticket's due date writes one `updated` audit entry in the same transaction, naming the person who made it, the old date and the new date (`dueDate` in the before and after snapshots) and the time
✓ this holds for a single edit with fields, a single edit of only the due date, and both bulk shapes (#1507)
✓ an edit that leaves the due date alone, or writes the same value, adds no due date to its entry, and a same-value write adds no entry
✓ an assignee or state change on its own writes no new audit entry; that is unchanged

R10: An admin can build a rule on the overdue event without the API.
✓ the automation wizard lists the overdue trigger, and its text says the rule fires once, at the due time, and never for a ticket whose due date is edited before then

## §V Invariants

- (2026-08-06) The single PATCH gate in `update.ts` governs `assignedTo`, `dueDate`, `fields` and `currentState` (child tickets) the same way: admin or agent, the creator, or a workflow admin. The plain assignee is excluded from all four. Workflow transitions are not affected; each transition's `allowedRoles` still decides those.
- `due_date` is a system column, never an `entity_fields` or module-seeded field.
- `due_date` changes never touch `workflow_states.sla_hours` or SLA outbox rows, and SLA transitions never touch `due_date`.
- Every write that sets a non-null `due_date` through the entity engine writes its `entity.due_date_scheduled` row in the same transaction, and every change or clear marks the old one delivered in that transaction (the #126 bug class). That holds for the child ticket path and for restore too (§B1, §B2).
- `due-date-scheduler.ts`, `due-date-worker.ts` and `due-date-approaching-worker.ts` stay separate from the SLA and ticket-alert files, queues and code.
- A job id never contains a colon.
- The fire-time re-check (ticket exists, not archived, value unchanged) is the only guard against a stale job. The worker does not record that an overdue event was written; see §B3.

## §T Tasks

Phases 1 to 3 below shipped with #347. T14 to T16 were gaps found on 2026-12-24 and are closed by the fixes for #1501 to #1503.

| id  | task                                                                                     | phase | status | depends |
| --- | ---------------------------------------------------------------------------------------- | ----- | ------ | ------- |
| T1  | Migration 0052: `due_date timestamptz NULL` on `entity_instances`                        | 1     | done   | —       |
| T2  | Drizzle schema: `dueDate` on `entityInstances`                                           | 1     | done   | T1      |
| T3  | Entity engine: create, update and bulk paths set `dueDate` as a system column            | 1     | done   | T2      |
| T4  | Entity engine: write and supersede `entity.due_date_scheduled` in the same transaction   | 1     | done   | T3      |
| T5  | Entity engine: read and serialise `dueDate` at the top level                             | 1     | done   | T2      |
| T6  | API: `dueDate` on create, update and bulk schemas; the write gate                        | 2     | done   | T3      |
| T7  | Automation engine: the `entity.due_date_overdue` trigger                                 | 2     | done   | —       |
| T8  | Worker: the `due-date` queue                                                             | 2     | done   | —       |
| T9  | Worker: `due-date-scheduler.ts`, polling `entity.due_date_scheduled`                     | 2     | done   | T4, T8  |
| T10 | Worker: `due-date-worker.ts`, fire-time check, emits `entity.due_date_overdue`           | 2     | done   | T7, T8  |
| T11 | Archive cancels the pending scheduled row                                                | 2     | done   | T4, T9  |
| T12 | Admin UI: the due date control on the ticket page                                        | 3     | done   | T6      |
| T13 | Tests for R1 to R6                                                                       | 1-3   | done   | T1-T12  |
| T14 | Child ticket path writes `entity.due_date_scheduled` on create (R4, #1501)               | —     | done   | T4      |
| T15 | `restoreEntity` schedules again for every restored ticket with a due date (R6, #1509)    | —     | done   | T4      |
| T16 | Record that an overdue event was written, so a replayed job writes no second one (#1503) | —     | done   | T10     |
| T17 | Child ticket path skips a due date over 48 hours past on create (R4, #1530)              | —     | done   | T14     |
| T18 | Audit every due date edit with who, the old and the new date (R9, #1507)                 | —     | done   | T3      |
| T19 | Admin UI: the automation wizard offers the overdue trigger (R10, #1507)                  | —     | done   | T7      |

phase gate: unit and integration tests pass before advancing a phase.

## §B Bugs / Backprop Log

Found 2026-12-24 by reading the code against the original spec. None is reported by a user. B1, B2 and B3 were filed as #1501, #1502 and #1503 and are fixed; B4 and B5 have no issue (#1507 tracks B5).

| id  | what is wrong                                                                                                                                                                                                                                                                                                                                                  | root cause                                                                                                                                                                                                                | promoted to §V?        |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| B1  | Fixed. Sub-tickets never fired overdue or approaching events (#1501). Every ticket must have a due date, including sub-tickets, but only the entity engine writes the scheduled row.                                                                                                                                                                           | `createChildRelation` in `child-relations.ts` inserts `dueDate` directly and does not call `rescheduleDueDate` (private to `engine.ts`). No test covers it. Changing the date later through `updateEntity` does schedule. | yes (§V, third bullet) |
| B2  | Fixed. A restored ticket fired nothing until its due date was edited (#1502), and one already past due was not re-armed. Both are now armed, and the scheduler counts lateness from when the row was written, so a ticket restored past due fires its overdue event at once (#1509). One already fired for that due date before the archive fires no second.   | `restoreEntity` in `archive.ts` does not touch outbox rows.                                                                                                                                                               | no                     |
| B3  | Fixed. The original spec said replaying an already-fired job is a no-op (#1503). It is not: the overdue and approaching workers write their event whenever their checks pass, and records nothing. A job is run once in normal operation (the job id is unique and the write is in one transaction), so this shows only on a manual replay or a Redis restore. | no per-ticket record of "overdue already fired"                                                                                                                                                                           | no                     |
| B4  | Fixed (#1507). The overdue trigger had no entry in the admin UI's automation wizard, and the API refused it as a rule trigger, so no admin could build a rule on it; no seeded module used it.                                                                                                                                                                 | the trigger was added to the engine only, never to the API's trigger list or the wizard                                                                                                                                   | no                     |
| B5  | Code comments cite `ui-feature-checklist-and-rules.md §2.8` for the approaching rule; that file is not in the repository. The rule is now written down in R7 above, and the four comments on the approaching rule cite it.                                                                                                                                     | the file was removed or never committed                                                                                                                                                                                   | no                     |
| B6  | Fixed. A sub-ticket created with a due date over 48 hours in the past fired overdue at once after #1530. Create, bulk create and edit refuse a past date, so only this path could write one (#1530 G-1). Such a date is no longer scheduled.                                                                                                                   | the child ticket path had no past-date check, and the scheduler's stale rule (48 hours) was only applied to rows already written                                                                                          | no                     |

---

_spec is source of truth — update as decisions are made_
