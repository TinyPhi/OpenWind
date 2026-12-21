# Your first change

**For:** an engineer who has finished [Developer getting started](developer-getting-started.md).
**Time:** 30 minutes.
**You end with:** one small change made the way this repository wants it: configuration, not code; a test beside it;
the checks green; and a clear idea of how it reaches (and does not reach) a running organisation.

This is a **practice change**. You will add an optional "Channel" field to the Helpdesk ticket. That is not a product
decision, so do it on a scratch branch and throw the branch away at the end. The point is the path, which is the same
for a real field.

## 1. Why this change is "configuration only"

A module is a folder of SQL that installs configuration into an organisation. Open
`modules/helpdesk/seed/001_entity_types.sql` and find the `INSERT INTO entity_fields` for the `ticket` type. Each
row is one field: its record type, name, label, field type, options, then four flags and an order:

```
..., 'department', 'Department', 'select', '{"options": [ ... ]}'::jsonb,  false, true, true, 6)
                                                                           │      │     │     └ sort_order
                                                                           │      │     └ is_system
                                                                           │      └ is_indexed
                                                                           └ is_required
```

Adding a field is one more row. No TypeScript, no migration, no new endpoint: the Entity Engine already validates and
stores any field it finds, and the UI already renders any `select` field generically. If an idea of yours cannot be
done this way, that is useful to know early: it is probably a missing engine feature, and it should be raised before
it is coded.

## 2. Make the change

Start a scratch branch:

```bash
git switch -c chore/practice-ticket-channel
```

In `modules/helpdesk/seed/001_entity_types.sql`, in the ticket's field list, put a comma after the `department` row
(the last one before `ON CONFLICT`) and add the new row:

```sql
  ((SELECT id FROM entity_types WHERE name = 'ticket' AND tenant_id = '{TENANT_ID}'), '{TENANT_ID}', 'channel', 'Channel', 'select', '{"options": ["email", "phone", "chat", "walk-in"]}'::jsonb, false, false, false, 7)
ON CONFLICT (entity_type_id, name) DO NOTHING;
```

- **`is_required` is `false`.** Every custom field except `title` is optional in the seeded modules; a test enforces it
  (step 4).
- **`'{TENANT_ID}'` is a placeholder.** The installer replaces it with the organisation's id when it runs the file.
  Keep the quotes: only the quoted forms are replaced.
- **`is_system` is `false`**, so an organisation's admin may rename or remove the field. The other seeded ticket
  fields are system fields, which are protected.
- **`ON CONFLICT ... DO NOTHING`** makes the file safe to run twice. Keep it on every insert.

## 3. Write the test

The seed files are plain text, so the cheapest useful test reads the file. Create
`apps/api/src/services/module-seed-ticket-channel.test.ts` (the existing
`module-seed-oncall-rules.test.ts` next to it is the pattern):

```ts
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

const SEED = fileURLToPath(
  new URL(
    "../../../../modules/helpdesk/seed/001_entity_types.sql",
    import.meta.url,
  ),
);

describe("helpdesk seed: ticket channel field (practice)", () => {
  const row = readFileSync(SEED, "utf8")
    .split("\n")
    .find((line) => line.includes("'channel'"));

  it("adds a select field named channel with its options", () => {
    expect(row).toBeDefined();
    expect(row).toContain("'select'");
    expect(row).toContain('"options": ["email", "phone", "chat", "walk-in"]');
  });

  it("makes the field optional", () => {
    expect(row).toMatch(/::jsonb, false, (true|false), (true|false), 7\)/);
  });
});
```

## 4. Run the checks

```bash
pnpm --filter @platform/api exec vitest run src/services/module-seed-ticket-channel.test.ts
pnpm --filter @platform/worker exec vitest run src/core-module-mandatory-fields.test.ts
```

The first is your test. The second is an existing guard that reads every core module's seed and fails if a custom field
other than `title` is required, or if a field row cannot be parsed (a missing comma shows up here). Both should pass.
Break the change on purpose (turn `false` into `true` in the first flag) and watch the guard fail, then put it back:
a test you have never seen fail proves little.

Then the rest of the exit condition for a real change:

```bash
pnpm typecheck && pnpm lint && pnpm format:check
pnpm test && pnpm test:isolation     # the latter on a throwaway database, as in "Developer getting started"
```

A seed change adds no table and no route, so it needs no new isolation test.

## 5. See it in the running app

The API and the worker carry their own copy of `modules/`, so rebuild them:

```bash
docker compose up -d --build ow-backend ow-worker
```

Now the catch, and the reason this is worth practising: **an organisation that already installed Helpdesk does not
change.** Installing a module is a no-op once the module is on the organisation's list, so seed changes reach only
organisations that install the module afterwards. A versioned way to carry additive changes to installed organisations
is being built ([the module upgrade spec](../specs/module-upgrade-workflow.md)); it is not finished.

To see your field, make a new organisation that installs Helpdesk from the new seed: create a sandbox with the
standard business modules ticked (see [Prepare a demo machine](demo-machine-setup.md), step 4), sign in as that
sandbox's admin, open the Helpdesk board and choose to create a ticket. The new field is in the **Other** tab, because
only mandatory fields are on the first tab.

## 6. Throw it away

```bash
git switch main
git branch -D chore/practice-ticket-channel
```

If the change had been real, the commit would be `feat(helpdesk): add an optional channel select to the ticket seed`,
with a changelog fragment in `changelog.d/` and a pull request as described in "From a change to a merged pull request".

## What you practised

- Reading a module as data: rows, flags, placeholders.
- Keeping `modules/` free of TypeScript.
- A test that reads the seed, and an existing guard that protects a rule.
- The difference between a new installation and an installed organisation.

Next, pick up an issue labelled `good first issue`, or read [docs/specs/README.md](../specs/README.md) to see how a
larger feature is specified before it is built.
