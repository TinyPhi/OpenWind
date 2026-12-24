## 2026-12-25 — code comments no longer cite a document that does not exist

**Session type:** Cleanup (#1507, item 1)
**PR:** the one that carries this file
**Branch:** `docs/PLAT-1507-repoint-missing-checklist-citations`

`ui-feature-checklist-and-rules.md` was cited in 14 comments and was never committed. The four that cite its §2.8
(the approaching warning) were already pointed at `docs/specs/due-date.md` R7 by the #1509 fix. This PR handles the
other ten, in six files.

### Done

- Each of the ten comments already stated its rule in a sentence. The section reference is removed and the sentence
  now stands on its own, with no other word of the rule changed beyond what the removal needed:
  - `apps/admin-ui/src/pages/customer/record-detail.test.tsx`: an access request reaches admin, agent and
    workflow-admin viewers live and on page load.
  - `apps/api/tests/isolation/entity-engine.isolation.test.ts`: the access-list scoping block.
  - `apps/worker/src/notification-recipients.ts` (two): `entity.updated` and `workflow.transitioned` notify the
    creator and assignee only, not the full access list. The first now points at the second by event name.
  - `packages/entity-engine/src/engine.ts`: a custom-field edit notifies creator and assignee, and not when only the
    assignee or state changed.
  - `packages/entity-engine/src/entity-relations.ts`: linking and unlinking log a history row on both tickets.
  - `packages/workflow-engine/src/emit-access-event.ts` (four): a rejection notifies only the requester, and the
    access request, file download and file delete each get their own history line.
- Comments only: a diff of the changed lines shows nothing else, and typecheck passes for the five packages.
- `git grep` finds no citation of the file under `apps/` or `packages/`. Two week-log entries and the spec's B5 row
  still name it, as a record of what was wrong.

### Left for the owner on #1507

- Item 2: whether the automation wizard offers the overdue trigger, or the spec says it is API-only for now.
- Item 3: whether due date edits are audited. The spec's §C still says they are not.

### Good to know

- No test was added, since only comments changed. Two of the touched files are test files, so the contribution
  guardrails pass without a skip token (`pnpm pr:preflight` confirms).
- One of my own greps ran against a local `main` that was behind `origin/main` and showed the four §2.8 comments as
  still citing the file. Always search `origin/main` after a fetch.
