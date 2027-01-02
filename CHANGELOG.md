# Changelog

All notable changes to OpenWind are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

## [0.1.0] - 2027-01-02

### complete, encrypted backups at a second location (#1736)

#### Added

- **`scripts/backup-offsite.sh`** takes a backup, encrypts it, copies it to a second location (S3, SFTP or a mounted disk),
  removes old copies and can restore one. See "Encrypted copy at a second location" in `docs/local-setup.md`.
- **A backup now includes Zitadel's database** and, with `OPENBAO_SNAPSHOT_FILE`, the matching OpenBao snapshot. A manifest
  records what belongs together.

#### Changed

- **Check your scheduled backup after upgrading.** `scripts/backup.sh` now fails when it finds no `zitadel-db` container. Set
  `ZITADEL_DB_CONTAINER` if yours has another name, or `ZITADEL_BACKUP=external` if someone else backs Zitadel up.
- A backup that fails part-way is left in a directory ending in `.partial`. Backups are readable by their owner only.

### full restore rehearsal (#1736)

#### Added

- **Steps for rebuilding a lost server from a backup**, covering OpenBao, Zitadel, the database and uploaded files, rehearsed
  together on throwaway data: `docs/runbooks/upgrade-and-rollback.md`.

#### Fixed

- **SLA, due-date and reminder timers were lost after a restore.** The runbook now queues them again. It also clears only
  the job queues instead of all of Redis. **If you restored a backup with the earlier steps, run the new step 8
  with the current time**, so that timers which already fired do not fire twice.
- **The documented Zitadel restore ended with errors**, so nobody could tell whether it was complete. It is replaced
  with one that was tested.

### upgrade and rollback runbook (#1737)

#### Added

- **A runbook for upgrading a server, going back to the previous version and restoring a backup**, rehearsed on throwaway
  data: `docs/runbooks/upgrade-and-rollback.md`.

#### Fixed

- **The documented restore command produced a database the application cannot use**, because its flags drop all
  permissions. The guide now says the command only checks a backup, and the runbook has the full restore. **If you wrote
  your own restore steps from the old text, replace them.**

### automated accessibility checks for the admin UI (#1743)

#### Added

- **Accessibility checks run with the tests.** `axe-core` checks nine main screens in a real browser, in the light and the
  dark theme, against the WCAG 2.2 A and AA rules it can test. Any new finding fails the build. A second test goes
  through the main ticket flow with the keyboard only.

#### Fixed

- **The ticket flow works without a mouse.** Ticket cards on the board, tickets on the dashboard, and the user and team
  lists on the new ticket form could not be reached with the keyboard.
- **Open lists no longer cover the form for keyboard users.** The person, team, severity and state lists on the new ticket
  form and the ticket page now close on Escape and when Tab moves past them.
- **The focused button is visible.** Most buttons showed nothing when reached with the Tab key.
- **Form fields have names for screen readers**, on the new ticket form and wherever record fields are edited.
- **Muted text is easier to read** in both themes, and the "Access" badge on a ticket is readable in the dark theme.
- **Coloured text and buttons are readable in both themes.** The accent colour, also a custom one, gets a readable shade for
  each theme, and so do the red and amber. In the light theme the default teal is darker. Workflow state labels use the
  normal text colour next to their coloured dot.

### event subscription approval cannot be bypassed (#1817)

#### Security

- **A changed event subscription needs a new approval, with no way round it.** When a service changed its URL, disabling and then enabling the subscription made the new URL live without approval. The old approval is now cleared.
- **Adding an event type with personal data always needs approval.** A subscription approved for `work_item.created` could add `work_item.assigned`, which sends the assignee's email, without one.
- **Changes made at the same moment are no longer approved or overwritten.** This includes a service update that could undo an admin's disable.

#### Changed

- **`POST /event-subscriptions/:id/approve` now requires `expectedUpdatedAt`**, the `updatedAt` the admin saw. It returns 409 `SUBSCRIPTION_APPROVAL_STALE` if the subscription has changed since.

### release versions (#1737)

#### Added

- **Production images carry a version.** Run `source scripts/release-env.sh` before building or starting production.
  Images are then named after the release, such as `openwind-api:v0.1.0`, and earlier versions stay on the server.
  Platform admins see the running version on their dashboard, and the API and worker log it when they start.
- **`pnpm release:prepare <version>`** starts a release by putting everything unreleased under one version heading.

#### Changed

- **Existing production servers:** the first start after this change rebuilds the images under their new names. Without
  the script they are named `unversioned`, and the API logs a warning.

### failed database calls no longer send query values to the tracing backend (#1812)

#### Fixed

- **Trace errors carry the database's own message only.** With tracing on, a failed database call during on-call
  routing could send the SQL and its values to the tracing backend.
- **Notification failures in the audit log are masked.** The error summary on `notification.channel_failed` now hides
  email addresses, phone numbers and tokens, as the trace already did.

### outgoing webhooks follow Standard Webhooks (#1740)

#### Changed

- **Event subscription and connector deliveries are now signed the [Standard Webhooks](https://www.standardwebhooks.com/) way**, so receivers can verify them with a published library. They carry `webhook-id`, `webhook-timestamp` and `webhook-signature` instead of `X-OpenWind-Delivery-Id` and `X-OpenWind-Signature`. See `docs/verifying-webhooks.md`.
- **New signing secrets start with `whsec_`.** A connector signing secret must now be base64 of 24 to 64 bytes, with or without that prefix.

Webhooks sent to OpenWind are not affected.

### setup on Windows no longer deletes the Zitadel users (#1794)

#### Fixed

- **`setup.bat` could delete every Zitadel user without asking.** When `.env.local` had lost its Zitadel keys, it removed the Zitadel database volume. It now stops, keeps the volume and says how to restore the file or start over, as `setup.sh` does.
- **A first Windows setup that failed while Zitadel started could not be repeated safely.** The new keys are now saved before Zitadel starts, so you can simply run setup again.

### event subscriptions infrastructure (#1237)

#### Added

- **Event subscriptions infrastructure (#1237).** Tenant admins can register webhook subscriptions
  (`/event-subscriptions`) and registered services can register their own single subscription
  (`/api/v1/event-subscription`, subject to admin approval) with OpenBao-encrypted HMAC signing
  secrets, 24-hour dual-`v1` secret rotation, non-destructive disable/enable kill switches,
  per-subscription rate limiting, 7-day held-event buffering, and outbound personal-data register
  tracking.
- **ADR-010 OQ-5 monitoring.** Added the `outbound_delivery_attempts_total` counter across
  `automation_webhook`, `connector_outbound`, and `event_subscription` delivery paths.

#### Changed

- **`assertEgressAllowed` now honors `SSRF_BLOCK_CIDRS`.** Both event subscriptions and the
  existing connector outbound delivery worker pass operator-configured blocked CIDRs into
  `@platform/connector-sdk`'s egress guard.

### js-yaml patch update

#### Security

- **`js-yaml` is now 4.3.3.** Closes GHSA-2xrw-5p2q-h55j (high), uncontrolled resource consumption when parsing
  YAML. The dependency audit in CI fails on it, so `main` could not pass `CI complete`.

### verified-email matching (#1606) and outbound register for webhook free text (#1805)

#### Added

- **Verified-email matching and unmatched-people resolution (#1606).** External integrations creating work items or reporting `performedBy` match only against verified org-directory emails; unmatched addresses are listed for tenant admins under `/unmatched-people` so an admin can resolve them and assign waiting work items.
- **Outbound personal-data register for automation webhooks (#1805).** Automation `webhook` actions and non-write-back connector actions carrying mapped free-text fields (`text`, `longtext`, comments, or notes) are recorded under `automation_rule` in the tenant's outbound personal-data register; rules saved by non-admins withhold free-text values until a tenant admin includes them.

### transition outcomes follow-ups (#1749)

#### Added

- Workflow editor and canvas save (`PUT /workflows/:id/canvas`) now display and edit transition `outcome` (`approved`, `returned`, `rejected`, `cancelled`, `completed`, or none) across all 11 locales, enforce R6 combined-save (`422 SERVICE_PERMITTED_DECIDING`) and auto-clear rules, and audit outcome changes.
- `POST /entities/bulk/state` (`bulkSetState`) now classifies state changes via `classifyStateChangeByTransitions` (R5), recording `outcome` and `deciding` on `workflow_events.metadata` and `outcome` on `workflow.transitioned` outbox events.
- Clearing `servicePermitted` on a deciding outcome (via transition update or canvas save) now notifies active service keys in the tenant holding `entity:ticket:transition`: the key's creator if still an admin, or the tenant's current admins when the creator is no longer an admin (`Q-8`) or when `created_by` is null (`Q-9`).

### notification e-mail can go through Novu (#1791)

#### Added

- **Send notification e-mail through Novu.** With `NOTIFICATION_PROVIDER=novu`, OpenWind sends ticket notifications,
  platform admin sign-in codes and key expiry notices through Novu Cloud or a Novu you host, without a delivery service
  of your own. The default is `service`, which works as before. `pnpm setup:novu` creates the e-mail template. Steps:
  `docs/email-options.md`.

#### Changed

- **`NOVU_API_KEY` is required only for `NOTIFICATION_PROVIDER=novu`.** OpenWind did not use it before, but did not start
  without it.
- **`.env.example` no longer sets a delivery service address.** A copied file used to send notification data to an outside
  address. An existing `.env.local` keeps its value: remove `NOTIFICATION_SERVICE_URL` there if you do not use that
  service.

### pnpm 11.13.1

#### Changed

- **The repository now uses `pnpm` 11.13.1.** 11.13.0 is marked broken by its publisher and newer installers refuse
  it. With `corepack enable`, the right version is used automatically.

### database driver patch update

#### Security

- **The `postgres` driver is now 3.4.12.** A plain object with a `raw` property is no longer treated as SQL text.
  Also fixes a failed query build breaking its connection and two ways a server reply could stall or crash the
  process.

### admin screens show failures and keep the right week (#1777)

#### Fixed

- **A refused save on the workflow settings page shows the reason.** The sub-task limits, workflow admins, active switch and auto-grant-on-mention switch gave no message before.
- **Clicking a notification opens its ticket even when it cannot be marked as read.** If marking one or all as read fails, they show as unread again.
- **The on-call roster keeps Monday to Sunday across a clock change.** Paging forward past an autumn change moved the view to Sunday to Saturday until the page was reloaded.
- **An automation rule that cannot be loaded shows an error.** An empty edit form opened before, and saving it would have replaced the real rule.

### API fixes for list filters, timezones, record ids and default views (#1785)

#### Fixed

- **`includeRevoked=false` on `GET /api-keys` and `includeDeleted=false` on `GET /admin/schedule-rules` leave those rows out.** The word "false" was read as true. A value other than `true` or `false`, such as `1`, used to count as true and is now refused with a 400.
- **Every timezone in the settings list can be kept as the organization's default.** Zones such as Port-au-Prince, Dar es Salaam and McMurdo were saved misspelled, so the settings page did not show the choice. If this happened to you, choose the timezone again and save.
- **A malformed id in an `/entities/…` address answers 400 and names the wrong part.** It used to answer 500, as if the server had failed.
- **Making a saved view the default through the API keeps your default for other record types.** It also no longer removes a default when the view does not exist.

### the audit log names who changed a ticket, and workflow admins see all its parts (#1772)

#### Fixed

- **The audit log names the person behind a bulk update or a direct state change.** These entries said "system". Assigning tickets in bulk also told the new assignee that the ticket's creator had assigned them, or sent no notice when the creator was the new assignee.
- **The audit log says who archived or restored a ticket.** One entry is written for the ticket and for each sub-ticket archived or restored with it (`deleted` and `restored`). Before, only a delete was recorded.
- **A workflow admin can see a ticket's sub-tickets and alerts, and set an alert.** Without the agent or admin role they could open the ticket, but these parts answered "not found".

### the board's move dialog and dates show the right values (#1778)

#### Fixed

- **Moving a card on the board no longer offers the previous card's comment and values.** The dialog starts with an empty comment, and shows the value the record already has where its input can show it.
- **Filtering the board by date shows the records of that day in every timezone.** In the Americas it listed the day before.
- **A date field shows the day you entered, in every timezone.** On the ticket page and the board it could show the day before (in the Americas), and the ticket page could add a time such as 5:30 AM (in India).

### emptied fields on admin forms are saved (#1784)

#### Fixed

- **Removing the backup or the escalation manager from an on-call schedule works.** The save looked successful, but the person stayed on call and kept being alerted.
- **Emptying an optional field on an existing service, team, notification policy or schedule rule is saved.** The old value used to stay: a service kept its team, a policy stayed limited to one team or workflow, and a schedule rule kept its workflow.
- `PATCH` on `/admin/on-call-schedules`, `/admin/services`, `/admin/teams`, `/admin/notification-policies` and `/admin/schedule-rules` accepts `null` for these fields. Leaving a field out still keeps it.
- **A partial change to a notification policy through the API keeps its two notify flags.** A `PATCH` without `notifyBackup` and `notifyEscalationManager` used to turn the first on and the second off. The admin screen always sends both.

### the production check refuses demo packs without --demo

#### Fixed

- **The plain production check now refuses demo packs.** `check:prod-compose` fails on `DEMO_PACKS_DIR` or a
  mount at `/app/demo-packs` unless `--demo` is given, and `--demo` fails when that mount is writable.

### a hosted demo server can use demo packs

#### Added

- **A compose file for a demo server.** `docker-compose.demo.yml` mounts the demo packs on top of the production
  setup, and `check:prod-compose --demo` checks the result. Plain production still leaves the packs out.

#### Fixed

- **`demo:apply --wipe` no longer takes resets off the queue.** While it ran, it could pick up a reset started from
  the dashboard and exit before finishing it.

### dependency security updates

#### Security

- Updated vulnerable dependencies: fast-uri, qs, protobufjs 7, fast-copy, Vitest and the OpenTelemetry packages.

### setup can use a Zitadel you already run (#1776)

#### Added

- **Setup can use your own Zitadel, including Zitadel Cloud.** With `ZITADEL_DEPLOYMENT=external`, setup starts no
  Zitadel and configures the one at `ZITADEL_URL` (https only). It does not change the organisation's sign-in policy or
  make anyone an admin, only people with an OpenWind role can sign in, and it stops if the organisation already has an
  OpenWind project that it did not create or whose role check is off. The default is `local`, which works as before. Setup in this mode has not been verified against
  Zitadel Cloud yet. Steps: `docs/identity-options.md`.
- **You can choose whether setup creates the demo users.** `BOOTSTRAP_DEMO_USERS` is on by default for a local Zitadel
  and off for an external one.

#### Changed

- **A production bootstrap no longer creates the demo users**, because their password is public. Set
  `BOOTSTRAP_DEMO_USERS=true` if you do want them. Demo users that already exist stay: remove them in the Zitadel console.

### lists show every row once (#1771)

#### Fixed

- **Schedule rules, teams, services, notification policies and labels are listed in full.** The admin pages showed only the oldest 20 rules or 50 rows of the others, so a newer one was saved but missing from its page and from the team and label pickers.
- **"Load more" no longer skips notifications or system log entries** that were created in the same millisecond as the last one shown.
- **The API no longer repeats the last row of a page on the next page** for these admin lists, sub-tasks, linked records and record types.

### Readiness check

#### Added

- A readiness check, `GET /ready`, that answers 503 when the database or Redis cannot be reached. `GET /health` is unchanged.

### setup, reset and backup scripts keep the right data (#1788)

#### Fixed

- **The scheduled backup could miss the uploaded files.** `scripts/backup.sh` ignored `FILES_STORAGE_PATH_HOST` from `.env`, so under cron or systemd it failed or copied the default folder. It now reads the shell first and then `.env`, as Docker Compose does. **If you run backups on a schedule, check that an existing backup contains your files.**
- **`pnpm dev:reset` could wipe only one of the two databases and still say "Reset complete".** It now targets the two projects setup created for this checkout, names them before it asks, and refuses when it cannot tell that both belong to this checkout.
- **`setup.sh` failed late when `.env.local` was gone but the Zitadel volume was not.** It now stops at the start, keeps the volume and says how to restore the file or start over. It also works when it is started from another folder.
- **A second run of `pnpm setup:superset-oauth` stopped with an error when nothing had changed.** It now says the app is already up to date and prints the client id.
- **Bootstrap printed commands that do not exist.** It now names the real setup commands and the one that applies new credentials.

### integration contract follow-ups (#1705 review G-1, G-2)

#### Fixed

- `POST /entities` and `POST /entities/bulk` no longer return `externalRef` and `sourceUrl` to non-admins, matching every other internal route.
  The sub-ticket routes strip them too, as a precaution.
- Claiming a source slug (inline service registration, `PATCH /api-keys/services/:id`, `transfer-slug`) now waits for any
  work item of that slug that is closing at the same time, so an item closed before the claim stays read-only to the new
  service (`403 SOURCE_TRANSFERRED_READ_ONLY`).

### the ticket page keeps edits apart, explains refusals and lists every sub-task (#1767)

#### Fixed

- **Opening another ticket while editing no longer moves your edits to it.** Before, following the parent, a linked ticket or a sub-task kept the edit form open with the first ticket's values, and Save wrote them to the second ticket. A due date typed just before the switch could also be saved to the wrong ticket.
- **The ticket page now tells you when an action is refused.** Assigning, changing severity, due date or access, removing a tag or link, detaching from the parent, and asking for or reviewing access used to fail without a message.
- **A ticket with more than 50 sub-tasks or linked tickets now shows all of them.** The closed/total progress counted only the first 50 sub-tasks.

### worker fixes for SLA breaches, reminders, rule notifications and old events (#1769)

#### Fixed

- **An archived ticket does not raise an SLA breach any more.** People were notified, and automation rules ran, for a ticket nobody works on. A ticket restored before its SLA runs out is not affected; one restored later raises no breach until it next enters a step with an SLA.
- **A ticket reminder is not lost when you edit it.** In rare cases an edited reminder stayed pending and never went off, because its new schedule was dropped at the moment the old one was removed. While Redis is down, an edit now fails after 2 seconds with a 503 and changes nothing.
- **Two `notify` actions to the same person in one automation rule both arrive.** Only the first one was delivered.
- **Old internal event rows are deleted after the retention window.** Rows for comments, access changes, severity changes, errors and new records stayed in `outbox_events` forever, although retention gives delivered rows 90 days (`RETENTION_DEFAULT_DAYS`). The first daily sweep after the upgrade removes the backlog in batches, so expect it to delete more rows than usual once.

### choice fields from the workflow page

#### Fixed

- A choice (select) detail added from a workflow's page now saves its options. Before, the form had nowhere to type them, so the field had no choices.

### erasure follow-ups (#1722, #1723)

#### Fixed

- Erasing a user no longer deadlocks with a pack being applied to the same tenant: erasure now takes the pack locks before its first write.
- The backfill for earlier erasures no longer writes the erased user's id into the audit log's details on every run.
- First pack applies and demo pack applies now take the same lock as erasure, so they cannot interleave with it (#1729).

### user erasure covers who applied a solution pack (#1710)

#### Security

- Erasing a user now redacts their id on the record of which solution pack version was applied.

### erasure covers the assignee of scheduled work (#1713)

#### Security

- Erasing a user now replaces their id inside schedule rule templates, as assignee or as a field value. A rule that
  named them as assignee logs failed runs until an admin picks another. The user data export includes those rules.

### check the identity provider's token answer (#1693)

#### Security

- A token introspection answer is now accepted only when `active` is a boolean; any other shape counts as inactive.

### hide members' details from plain users (#1687)

#### Added

- An administrator can hide other members' e-mail, login, roles, title and department from plain users (Settings, Organization). It is on by default, so nothing changes until turned off. Names stay, for mentions and assignees.

### notification text follows the member details setting (#1701)

#### Security

- With members' details turned off, notification text no longer shows a member's e-mail address where their stored
  name is one.

### rule notifications are sent after they are saved (#1695)

#### Fixed

- A notification made by an automation rule is now queued for sending only after it is saved. A rule that ran longer
  than a few seconds could leave the notification saved but never sent. Sending now starts with the next outbox poll,
  about two seconds later.

### the OpenBao secret ID can be delivered as a file (#1275)

#### Security

- **`OPENBAO_SECRET_ID_FILE` keeps the AppRole secret ID out of the environment**, so `docker inspect`
  does not show it. Optional: add `docker-compose.secret-files.yml` to the production compose command
  (`docs/runbooks/openbao-secrets.md`). Existing deployments are unchanged.

### re-apply past user erasures (#1715)

#### Security

- A one-off script runs the current per-user erasure again for people erased before it learned to remove more
  references. See `docs/runbooks/reapply-user-erasure.md`.

### the reporting page says when reporting is turned off (#1685)

#### Fixed

- **An install without Superset no longer shows a broken Reporting page (#1684).** With `SUPERSET_DEPLOYMENT=off` and no Superset reachable, `GET /superset/guest-token` answers 409 `REPORTING_DISABLED` instead of 502, and the page says that reporting is turned off, with no error toast and no "Try again" button. When Superset should be running but cannot be reached, nothing changes.

### require kind=write_back mark on write-back deliveries (#1708)

#### Security

- **Outbound write-back deliveries now fail closed unless the target connector action is marked `kind: "write_back"` (R4, ADR-012 Amendment 2 C8, #1708).** Added `assertWriteBackAction()` in `@platform/connector-sdk`, an optional `deliveryKind?: "write_back"` discriminator on `ConnectorOutboundJobData`, and `enqueueWriteBackDelivery()` (which stamps `deliveryKind: "write_back"` and validates `WriteBackPayloadSchema` before enqueueing). Unmarked targets are rejected before DB redaction lookup, SSRF checks, or credential decryption, and exhausted attempts dead-letter a safe `{ withheld: true, reason: "missing_write_back_mark" }` stub instead of raw fields.

### severity notifications (#1725, #1726)

#### Fixed

- One recipient's failed insert no longer stops the other recipients and channels of a severity notification, or fails the whole rule.
- Notifications sent by an automation rule can again be traced back to the rule run that caused them.

### deleting a workflow step names the steps still in use (#1694)

#### Fixed

- **A refused step delete now says which steps still hold work items, and how many.** An item that is
  being moved or created into a step can also no longer end up in a step deleted at the same moment.

### transition outcomes and service-permitted review list (#1592, #1607)

#### Added

- Transitions may now declare one of five fixed outcomes (`approved`, `returned`, `rejected`, `cancelled`, `completed`, migration `0196`) via `POST/PATCH /workflows/:id/transitions`, returning a computed `deciding` boolean from one shared helper (`isTransitionDeciding`).
- Added `GET /workflows/service-permitted-transitions` (admin-only, tenant-scoped) listing every transition currently flagged `servicePermitted` and every transition whose flag was cleared when a deciding outcome was saved (with when and by whom).
- Saving a deciding outcome on an already-flagged transition automatically clears `servicePermitted` in the same save and audits both changes (`workflow.transition_outcome_updated` and `workflow.transition_service_permitted_updated`). Combined saves setting both a deciding outcome and `servicePermitted: true` are refused with `422 SERVICE_PERMITTED_DECIDING`.

#### Upgrade notes

- Migration `0196` adds nullable `outcome`, `service_permitted_cleared_at`, and `service_permitted_cleared_by` to `workflow_transitions` and widens `admin_audit_log`'s `audit_log_action_check` (preserving `pack.owner_reassigned`, `data_register.entry_written`, `data_register.entry_retired`, and adding `workflow.transition_outcome_updated`; `SET LOCAL lock_timeout = '5s'`). Deploy at a quiet time.

### live notifications follow the sign-in checks (#1686)

#### Security

- The live notification connection now refuses a suspended or deleted organisation, an expired sandbox trial, an
  address outside the organisation's IP allowlist and a platform operator, and closes when the sign-in token
  expires. A malformed or dropped connection request can no longer stop the API. A burst of ticket subscriptions can no longer pass the per-connection limit.

### a step that needs a file can be taken from the board (#1582)

#### Changed

- **Dropping a card onto a step that needs a file now asks for it there.** The board opens the same dialog the record page uses, with a file picker, instead of telling you to open the record. A step that needs a table still opens on the record.

### canvas save refuses deleting an occupied step (#1661)

#### Fixed

- **Canvas save refuses deleting a step that still has work items.** Removing a step permanently while any work item (open, closed, or soft-deleted) is still in it now returns `409 WORKFLOW_STATE_IN_USE` with no changes written, matching the standalone state-delete route. Deleting and re-adding the same step name in one save continues to work, keeping migration 0192's `closed_at` trigger behavior intact.

### a comment attachment cannot fill a required field (#1655)

#### Fixed

- **A file attached to a comment no longer fills a required file field (#1655).** A step that needs a file now counts only files that are not comment attachments. A file that a record field already names can no longer also be attached to a comment on that record (`409 FILE_IS_A_FIELD_VALUE`), because removing the attachment would delete the field's file.

### connector deliveries are retried for the intended time (#1626)

#### Fixed

- **A failed connector delivery is retried for about 25.6 hours, not 12.8.** The queue made 11 attempts where the intended schedule needs 12. Nothing in OpenWind queues connector deliveries yet, so this matters only if your own code calls `enqueueConnectorDelivery`.

#### Upgrade note

- **The new schedule applies to deliveries queued after the upgrade.** A delivery already queued keeps the old one: it is still dead-lettered after 11 attempts, about 12.8 hours. Seeing that in the first 13 hours or so after the upgrade does not mean the fix failed.

### connector write-back contract guard (#1610)

#### Added

- **`@platform/connector-sdk` enforces the integration contract write-back field allowlist (T19, R4, ADR-012 Amendment 2 C8).** Actions marked `kind: "write_back"` must declare a strict `z.object()` output schema containing only `state`, `note`, `link`, and `sequence`, or `registerConnector()` refuses registration. `validateActionOutput()` also checks raw write-back payloads against `WriteBackPayloadSchema` before delivery so disallowed keys, notes over 4000 characters, non-https/credentialed links, or non-positive sequences are rejected fail-closed.

### integration contract Phase 1, Slices B–E (#1600, #1601, #1602, #1603)

#### Added

- `POST /api/v1/tickets` now supports `contractVersion: 1` and the `source` block for registered service callers, enforcing `422 SOURCE_NOT_REGISTERED`, `422 CONTRACT_VERSION_UNSUPPORTED`, and caller-scoped `409 SOURCE_REF_OPEN`.
- Option C role visibility: `externalRef` and `sourceUrl` are returned only to tenant `admin` and the owning `service:<id>` caller (omitted for `agent`, `customer`, and non-owning partner keys).
- `PATCH /api-keys/services/:id` can assign a `sourceSlug` when unset (`409 SOURCE_SLUG_TAKEN` on collision), and `POST /api-keys/services/:id/release-slug` releases a slug when no open work items exist.
- Unified D3 slug-precedence access check across all third-party routes, `hasEntityAccess`, `hasTransitionAccess`, and `actor_is_creator`/`actor_not_creator` guards, with fail-closed `403 SOURCE_TRANSFERRED_READ_ONLY` on pre-transfer closed items.
- Workflow `copied_fields` configuration (migration `0198`), `summary` allowlist and size caps (4000 chars per value / 16 KB total), and read-only enforcement in `updateEntity` (covering internal API/UI and automation `set_field`).
- `PUT /api/v1/tickets/:id/source`, `POST /api/v1/workflows/:workflowId/source-updates` (by key with `externalRef` in body), atomic ignored/conflict counters (migration `0199`), timeline attribution to `service:<id>`, and human-admin `POST /entities/:id/reset-source-revision`.

#### Upgrade notes

- Migrations `0197`, `0198`, and `0199` add nullable/defaulted metadata columns on `registered_services` and `workflows` and extend `admin_audit_log`'s `audit_log_action_check` with `workflow.copied_fields_updated`, `source.updated`, and `source.revision_reset`.

### work items can carry a source reference (#1600, integration contract T3)

#### Added

- Every work item has columns for a reference back to the record it came from in another product: the source system, the record's id there, a link, and its version and revision. They are empty today and stay empty until a product creates work items through the integration contract, which comes in a later change.
- Each work item now records when it closed (`closed_at`). It is set when the work item reaches a final step and cleared if it leaves one, however the step changed, and it follows a step that is made final or no longer final.

#### Changed

- A workflow holds at most one open work item for the same source record. A transition, a step edit or a state change that would reopen a second one returns `409 SOURCE_REF_OPEN` and changes nothing. Work items with no source reference are not affected.

#### Upgrade notes

- Migration `0192` adds the columns, two triggers and a unique index on `entity_instances`. It backfills `closed_at` from `updated_at` for work items already in a final step. It takes strong locks on `entity_instances` until the run commits, so deploy at a quiet time.

### changelog entries are files in `changelog.d/`, so pull requests stop conflicting on `CHANGELOG.md`

#### Added

- **A provider-neutral identity interface, with Zitadel as the first adapter (#1638, ADR-032 Stage 1, slice S0).** `packages/auth` now exposes one interface for verifying tokens, roles, users, organisations and service keys, a neutral identity shape, a declaration of what each adapter can do, and contract tests that any adapter must pass (an expired, mis-issued, mis-addressed, unsigned, wrongly signed, or revoked token is rejected). Nothing calls it yet and nothing changes: the callers move over in the next slices. A new setting `IDENTITY_PROVIDER` selects the adapter; it defaults to `zitadel` and any other value stops startup, so no existing deployment needs a change.

### the label panel matches what a plain user can do (#1679)

#### Fixed

- **A user without the agent or admin role now sees a ticket's labels, without add or remove controls.** Before, the page made a refused request on every view and offered an empty "Add label" list.

### line-item totals and computed cells show every digit (#1338)

#### Fixed

- **A very large line-items total equals the sum of its lines.** The row editor and the read-only table showed computed cells and totals rounded to about 15 digits; they now show every digit, and the "differs from the items total" hint compares two text amounts to the last digit. This applies to tenants with the line-items capability, once a record page uses these two components: none does yet.

#### Not in this change

- The API, list summaries, audit entries and events still carry computed cells and totals as JSON numbers, as documented, so a total of more than about 15 digits is rounded there.

### changelog entries are files in `changelog.d/`, so pull requests stop conflicting on `CHANGELOG.md`

#### Added

- **A record now says what must happen next (#1582, ADR-033).** `GET /entities/:id/next-steps` lists the steps the caller's role can take from the record's current state, each marked `ready`, `needs_input` (with the fields or comment still needed) or `blocked` (with a stable reason code such as `CREATOR_RULE`). A caller who can take no step sees only the state and a generic "waiting on someone else" line, never step labels or role names. A step refused by the transition route now carries the same code in `meta.reason`.

#### Changed

- **A required file or line-items field now counts as filled only when it really is (ADR-033 Decision 4).** A file field needs a clean file attached to this record (an unscanned file counts only on a stack that skips virus scanning); a line-items field needs at least one row. Before, any value passed the transition check, so a record could move on with a file that was still being scanned or later found infected. The vendor-approval demo script on a stack with scanning on now stops at the first step that needs a file until the scan finishes.
- **A file written into a field by an update now binds to the record (#1582, ADR-033 Decision 4).** `PATCH /entities/:id`, the bulk update and the bulk create bind the caller's own unbound uploads named in the record's file and files fields to the record, in the same transaction as the write (create does the same now), so a file uploaded without a record id can still fill a required file field. A step that needs a file will now refuse a record whose file is pending, quarantined, scan-failed, deleted or attached to another record; admins may see in-flight records refuse a step they could take before.
- **A required field with no field definition is now logged** (`a required field has no field definition; any value counts as filled`), because it nearly always means a typo in a workflow seed.
- **`skipAvScan` is now a required part of a transition request and of the next-steps caller**, so every caller of the engine says whether the stack skips scanning, and the type checker finds one that does not. The automation engine, the worker seeders and the demo script now pass it.

### changelog entries are files in `changelog.d/`, so pull requests stop conflicting on `CHANGELOG.md`

#### Changed

- **A record now shows what you can do next, and asks for what a step needs (#1582, ADR-033).** On a workflow record the state menu is replaced by buttons: a ready step is a button, a step that needs a file or a comment says what it needs and opens a dialog with each field's own editor (a file picker for a file field), and a step you cannot take is disabled with its reason in plain words. Before, a step that needed a file was started without it and refused with "Required fields are missing" and no field to correct. A file still being scanned shows "Waiting for the file scan to finish". If the page fails to load the actions it says so and offers a retry, and a refused step refetches the actions and says the record changed. Child tickets keep their own actions. The board's move dialog still collects every field as text; that is a follow-up.
- **A step that needs a file or a table is no longer asked for on the board (#1582, ADR-033).** Dropping a card onto a state whose step needs a file, several files or a line-items table now says to open the record and use the action there, instead of showing a text box that cannot attach a file to the record. Other steps still use the move dialog.
- **A step that fails after its fields were saved says so (#1582).** The message begins "Your changes were saved, but the step was not taken.", so the person does not enter the same values again.

### per-tenant outbound personal-data register (contract T21, #1599)

#### Added

- **Per-tenant outbound personal-data register (`outbound_data_register_entries`, `outbound_data_register_notices`, migration `0195`):** Forced RLS, composite FKs with `ON DELETE SET NULL (column)`, partial unique index `outbound_data_register_one_active`, `REVOKE ALL` + column-scoped `app_user` grants, `tenant_purge_role` DELETE grants, allow-list identity/retired-row immutability trigger (`0147` pattern), and `-- analytics: excluded (...)`.
- **Code-owned category catalog & register services:** Single source of truth in `@platform/db` (`work_contact_email`, `evidence_link_url`, `evidence_reference`, `free_text_note`), atomic write/version/retire operations with `409 REGISTER_CONFLICT`, send-time coverage check (null-and-record + deduplicated notices), and RFC 4180 formula-neutralising CSV/JSON export with `X-Content-Type-Options: nosniff` and `Cache-Control: no-store`.
- **Human-admin-only API routes & Settings → Data Register UI:** Mounted at `/outbound-data-register`; rejects non-admins, API keys (even `admin` scope), and service keys with `403`. Added all 11 locale key sets, `docs/client-onboarding.md` §6.1/§6.4 updates, and `docs/runbooks/user-erasure.md`. Unblocks contract T7 (#1604) and T10 (#1606).

### changelog entries are files in `changelog.d/`, so pull requests stop conflicting on `CHANGELOG.md`

#### Added

- **Solution pack owner reassignment (#1540).** Added `demo:stale-owners` and `demo:reassign-owner` CLI commands (plus `--dry-run`) to inspect and reassign live pack-managed `schedule_rules` (including matching `template.assignedTo` with atomic `row_hashes` updates for unmodified rows) when a pack owner is deactivated, locked, or erased. Records `pack.owner_reassigned` in both `admin_audit_log` and `platform_admin_audit_log` while keeping `tenant_pack_versions.applied_by` as history.

#### Fixed

- **Solution pack platform audit metadata (#1540).** Added `ownerUserId` to normal `pack.applied` entries in `platform_admin_audit_log` for parity with backfilled entries and `admin_audit_log`.

### notifications from automation rules open the record and are retried (#1666)

#### Fixed

- **The link in severity and on-call notifications opens the record (#1664).** It pointed to `/tickets/<id>`, a page that does not exist; it is now `/records/<type>/<id>`. Notifications saved before the upgrade keep the old link.
- **Notifications from automation rules are tried again when the worker is faster than the database commit (#1664).** The worker treated a notification it could not find yet as already sent. It now fails the job so it is tried again, and jobs from `notify`, `dispatch_severity_notification` and `resolve_oncall` get the documented 3 attempts (before, they ran once). A rule that takes longer than about 3 seconds to commit can still lose its notification (#1695).

### system entity types are closed to tenant writes (#1678)

#### Fixed

- **A tenant's update or delete of a system entity type now answers not found in the engine itself (#1678).** Row-level security already blocked the change; the engine no longer relies on it alone.

### adding or removing a ticket label works again (#1665)

#### Fixed

- **Adding or removing a label on a ticket no longer fails with a 500 (#1663).** The audit entry used `<ticket id>:<label id>` as its resource id, which the `uuid` column refuses, so the whole change was rolled back. The entry now carries the ticket id; the label id is still in its snapshot.

### a warning when a new WhatsApp key may stop alerts (#1407)

#### Added

- **Saving a new NMS project key now warns the admin if people have WhatsApp alerts on.** Their numbers are opted in at the NMS project of the earlier key only. If the new key belongs to a different project, NMS can refuse their alerts while Settings still shows "On". The form now says how many people that may affect, and that each of them has to turn WhatsApp alerts off and on again once WhatsApp is on for the organisation. The warning also shows when the credentials were removed and are added again. Nobody's consent is changed.
- `PUT /admin/whatsapp-settings/credentials` also returns `consentsBeforeKey`: how many users had WhatsApp on before the key was saved, and 0 when no key was sent.

### a workflow transition can be limited to the person the record is assigned to (#1516)

#### Added

- **A new transition condition, `actor_is_assignee`.** A transition guarded by it can be taken only by the user the record is assigned to. Anyone else, an unassigned record and an unidentified actor are refused (`CONDITION_NOT_MET`), and the transition is not offered to them in the available list. It works like `actor_is_creator`: it fails closed, and the workflow save refuses it under `not`.

#### Not in this change

- No admin shortcut. The role list and the conditions are both required, so an admin who is not the assignee gets in through a second transition between the same states with role `admin` and no assignee rule.
- Scoping the `agent` role to assigned records is a separate change (#1514, deferred).

### filter the audit log by service (#1576)

#### Fixed

- **`GET /admin/audit?actorType=service` works.** It was refused with a 400, so the log could not be filtered to service entries by actor type. The OpenAPI spec lists `service` too.

### due date edits are audited, and the automation wizard offers the overdue trigger (#1507)

#### Added

- **Every change to a ticket's due date is now in the audit log.** Each entry names who made the change, the old date, the new date and the time. It covers a single edit with other fields, an edit of only the due date, and both bulk edits. Before this, an edit of only the due date wrote no audit entry at all, and the other edits left the date out of theirs.
- **The automation wizard offers an "Overdue" trigger.** A rule on it runs once, when a ticket passes its due date. If the due date is changed first, it runs at the new date instead. You pick the entity type, as for "Record created".

#### Fixed

- **The automation API accepts `entity.due_date_overdue` as a trigger type.** It was refused, so no rule could be built on the overdue event from the UI or the API.

#### Not in this change

- An assignee or state change on its own still writes no audit entry. Only due date edits were added.
- The "Overdue" trigger has not been checked in a browser on a running stack; it is covered by component and API tests.

### a preview is no longer logged as a download (#1580)

#### Changed

- **A record's history now says "viewed" when someone previews a file and "downloaded" only when they save it.** Before, opening a preview, or the page fetching a file to show it, wrote a "downloaded" line, so an upload could appear as two downloads by the person who uploaded it. A preview now writes a `file_viewed` event; a download, and a preview of an SVG (which is always served as a download), still write `file_downloaded`. Both stay in the history, which is the access trail for evidence.

#### Not in this change

- Old "downloaded" lines are not rewritten, so history from before this change still counts previews as downloads.
- The history still shows one line for each fetch, so opening a preview twice shows two "viewed" lines.

### two concurrent applies of one solution pack version write one platform audit entry (#1526)

#### Fixed

- **A solution pack version is recorded once in the platform audit log, even when two applies of it run at the same time.** The applying run wrote its `pack.applied` entry after its transaction committed, and a second run waiting on the same pack could run its missing-entry repair in that gap, so both wrote one. The check and the write now share one transaction behind a lock on the tenant, pack and version, so whichever run gets there first writes the only entry. If the repair wins, the entry says so (`backfilled: true`) and names the stored owner.

### erasing a person also removes their address from a partner key's contact (#1561)

#### Fixed

- **A partner key's contact email no longer survives a user erasure.** An admin can enter a person's own address as the contact on a partner key, and erasure never reached it, so the address stayed on the key and was copied onto every rotated replacement. Erasing that person now replaces a matching contact (case and surrounding spaces ignored) with `[REDACTED]` on every key of the organisation, revoked and expired ones included, and the audit log gets one entry per key with `reason: "contact_email_erased"`, so an admin can set a role mailbox. This matches what #1554 did for a registered service's contact.

### changelog entries are files in `changelog.d/`, so pull requests stop conflicting on `CHANGELOG.md`

#### Security

- **A partner's acting-person token can no longer claim a service identity (#1575).** A partner key that runs its own identity provider controls the `sub` claim, so it could name a person `service:<id>`. That person then showed as the service in list views and was dropped from notifications. The API now refuses such a token with the same 401 as every other acting-person failure; the check ignores case and leading whitespace, the same rule as the key route. A real service key keeps its `service:<id>` identity. No partner is known to send such a `sub`.

### re-enabling a disabled registered service asks for confirmation (#1473, G-3)

#### Changed

- **API contract: `PATCH /api-keys/services/:id` with `status: "active"` on a disabled service now needs confirmation when that brings keys back.** Disabling a service stops its keys at auth lookup but does not revoke them, so re-enabling it used to bring every unrevoked, unexpired key back into use silently, a compromised one included. If the service has any such key, the request now returns `409 REACTIVATION_CONFIRMATION_REQUIRED` with `keyCount` and `keys` (each live key's `id`, `name` and `lastUsedAt`, most recently used first, at most 50) and changes nothing. Resend with `confirmReactivateKeys: true` to re-enable.
- A re-enable returns `reactivatedKeyCount` in `data`, and the `registered_service` audit entry records it in `metadata.reactivatedKeyCount`.

#### Not changed

- Re-enabling a service that has no live keys, an `active` to `active` request, and renames or contact-email edits need no confirmation.
- No admin-ui screen calls this route today, so no screen changes.

### a partner key can no longer pose as a registered service (#1562)

#### Security

- **`POST /api-keys` refuses an `oidcClientId` that starts with `service:`.** A service key's records store `service:<registered service id>` as their origin client, and the "External · app" tag names the registered service from it. A tenant admin could mint a partner key with that prefix, so every ticket, sub-ticket and comment it created would read as one of the tenant's services. The create call now returns `422 VALIDATION_ERROR`, whatever the letter case, with leading spaces ignored. No other tenant was reachable.

#### Changed

- **API contract:** a client id that starts with `service:` was accepted before and is now refused. A client id that only contains `service:` later on (for example `acme-service:sync`) is still accepted.

#### Not in this change

- Rotation carries the client id forward unchanged, so a key minted with the prefix before this change keeps it. The service keys runbook has a read-only query that lists any such key.

### erasing a user redacts their address as a service contact (#1473)

#### Fixed

- **A person's own address as a service contact is erased with them.** When a user is erased, any registered
  service in the organisation whose contact email is that user's address now has it replaced by `[REDACTED]`,
  and the audit log gets an entry per service (`contact_email_erased`) so an admin can set a role or group
  mailbox instead.

### Third-party calls by a service key are audited as the service (#1473)

#### Changed

- **Service key calls in the audit log:** a third-party API call made with a service key is now stored in `admin_audit_log` with `actor_type = 'service'` and `actor_id = 'service:<registered service id>'`, with no acting person and the key's id in `metadata.apiKeyId`. Before, these rows were stored as `actor_type = 'api_key'` with the key's id, so the Third-Party Access Log showed the key's name and not the service's. This covers every third-party route and the "created" row for a ticket a service creates. Calls made with a person-backed partner key keep their attribution. Rows written before this change keep their `api_key` form; the runbook's query for one service covers both.
- **Third-Party Access Log:** a service row shows the registered service's name and the key's id. Filtering by a key id finds that key's calls, including a service key's, and not those of the service's other keys. Migration 0190 adds an index on `admin_audit_log (tenant_id, metadata ->> 'apiKeyId')` for this filter; building it briefly holds up writes to the audit log, so run it in a quiet period on a large installation.
- **Tickets, sub-tickets and comments by a service key:** their workflow events now name the service too (`actorType = 'service'`, the key id, no acting person), matching the audit row. Every third-party comment's event, a partner key's as well as a service key's, now has `triggered_by = 'api'`, the canonical value, instead of `api_key`. Comment events written before this change keep `api_key`, so reporting SQL that counts API comments should match both values.

#### Not in this change

- **Service-key ticket, sub-ticket and comment creates returning 500** is fixed by #1558 (PR 1560), which tags these records with the service's own identity (`service:<id>`). This change carries the same three route lines so the two merge cleanly.

### a service key's expiry notice also reaches the service's contact (#1473)

#### Changed

- **A service key's expiry e-mail also goes to the service's contact address.** At 14 and 3 days before a service
  key expires, the e-mail now goes to the registered service's contact as well as to the person who created the key
  (or the tenant's admins when that person is no longer an admin). The contact gets its own short e-mail, naming the
  service and the expiry date and asking for an administrator to rotate the key, with no link and no in-app notice, and gets nothing while the service is disabled or when it is already one of the people's addresses. Person
  keys are notified exactly as before.

### service keys can create tickets, sub-tickets and comments (#1558)

#### Fixed

- **A service API key can create a ticket, a sub-ticket or a comment through the third-party API.** Before this fix each of these calls returned a 500. A service key has no OIDC client, so the routes left the record's origin client empty while setting the other two origin columns, and the database refuses that. The service's own identity (`service:<id>`) is now stored as the origin client and the performer.
- **The "External · app · performer" tag on these records names the registered service.** It reads the service's current name for the record's own tenant, and shows "Unknown application" for a service it cannot find.

#### Not in this change

- Records a service made before this fix do not exist: every such call failed, so there is nothing to backfill.

### a workflow says which transitions a service may make (#1505, integration contract T20)

#### Added

- **"Services may make this transition".** Each workflow transition has a new switch, off by default. A registered service (a service API key) can move a work item only along transitions that have it on; any other transition returns `403 TRANSITION_FORBIDDEN`. People, including people acting through a partner key, are not affected.
- The switch is in the transition add and edit dialogs of the workflow editor, and in the API as `servicePermitted` on transition create, transition update and the canvas save. Turning it on or off is recorded in the audit log as `workflow.transition_service_permitted_updated`, and it shows in the workflow's audit history.
- A transition into a final step can never be marked: the save returns `422 SERVICE_PERMITTED_TERMINAL` and names the transitions. The same check runs when a step is made final, or added as a final step, while a marked transition leads into it. A service is also refused at run time on any transition into a final step, however the workflow was edited.

#### Changed

- Service keys may now hold `entity:ticket:transition`. Minting, rotating and emergency rotating such a key no longer return `422 SERVICE_VERB_NOT_YET_AVAILABLE`, and the third-party transitions route no longer refuses every service caller.
- Module packs cannot set the switch: the pack lint refuses any pack SQL that names `service_permitted`, so every pack transition starts off.

#### Upgrade notes

- Migration `0191` adds `workflow_transitions.service_permitted` (false for every existing transition) and widens the audit action check.

### tender no longer has two fields that nothing filled in (#1455, #1515)

#### Changed

- **The tender module no longer has "Submitted At" and "Submitted By" fields.** The module said the workflow engine wrote them when a tender was submitted, but nothing did, so the list column and the two detail fields stayed empty. When a tender was submitted, and by whom, is in its transition history, which the server writes and a client cannot change. The tender list has no "Submitted At" column any more.
- A new test shows a client cannot set the submit time or name another user in a transition request, and the history keeps the real user and the server's time.

#### Not in this change

- Tenants that installed the module before this change keep the two empty fields; nothing removes them (#673). Any value in them was typed in by a client, since nothing wrote them.
- The history is swept after the tenant's evidence window (default 2555 days), so a submit time is not available after that.
- Showing "submitted" and "started" times on a record's page is separate work.

### the api-keys routes refuse a malformed key id with 400 (#1538)

#### Fixed

- **A malformed `:id` on `PATCH /api-keys/:id`, `DELETE /api-keys/:id`, `POST /api-keys/:id/rotate` or
  `POST /api-keys/:id/emergency-rotate` gets `400 VALIDATION_ERROR`.** It used to reach Postgres as a uuid cast and
  fail with a `500`. The id is now checked before any database query. Nothing leaked either way.

### due dates fire for sub-tickets and restored tickets, and an overdue job runs once (#1501, #1502, #1503)

#### Fixed

- **A sub-ticket's due date now schedules its overdue and approaching signals.** A sub-ticket created through the child ticket path (the ticket page, the API, the `create_child` automation action, third-party children) stored its due date but never wrote the scheduled row, so nothing fired for it until its due date was next edited. It now writes the row in the same transaction as the sub-ticket.
- **Restoring an archived ticket schedules its due date again.** Archiving cancels the pending signals; restoring now writes a fresh one for the ticket and for each restored sub-ticket whose due date is still ahead. A due date that has already passed is not re-armed.
- **Restoring an archived ticket works.** `restoreEntity` bound a raw timestamp into a SQL template that the database driver cannot take, so the restore call failed with a driver error against a real database. No test ran it against one. It now matches the archive batch through the column, and a test restores for real.
- **The overdue and approaching jobs write one event per ticket and due date.** A stalled-job retry, a re-add after a Redis flush, or a restore that left two jobs for the same date could write `entity.due_date_overdue` twice, so a rule on that trigger ran twice, or `entity.due_date_approaching` twice, so the people on the ticket got two warnings. Each job now skips when its event already exists for that ticket and date, and two jobs for the same ticket take turns.

### a fresh setup starts again (#1482)

#### Fixed

- **A fresh `./setup.sh` no longer ends with a backend that will not start.** `.env.example` ships `NOTIFY_BASE_URL=` empty, and the config read the empty string as a bad URL, so `ow-backend` restarted in a loop. An empty `NOTIFY_BASE_URL` now means "not set". A value that is not an `https://` URL is still refused, and switching WhatsApp alerts on still needs the URL.

### an index for the due-date and SLA "already written" checks (#1509, #1510)

#### Changed

- **Migration `0188` adds `outbox_events_instance_idx`** on `outbox_events (tenant_id, event_type, payload ->> 'instanceId')`. The overdue and approaching due-date jobs and the SLA breach job each check the outbox for an event they may already have written, and until now each check read the tenant's whole outbox. They now read only the rows for one instance and one event type. Clearing a pending due-date row on a reschedule uses the same index.
- **Operators:** building the index holds a write lock on `outbox_events` for the length of one scan of the table, so event writes pause for that time. The migration fails after 5 seconds if it cannot get the lock, and can be re-run. Apply it in a quiet period on a large installation.

#### Not in this change

- No behaviour change: the same events are written and the same jobs run.

### a solution pack refuses an owner whose Zitadel account is not active (#1529)

#### Fixed

- **A deactivated or locked admin can no longer own a solution pack.** `--owner` already had to hold the tenant
  `admin` role. A Zitadel grant outlives a deactivated or locked account, so the apply now also reads the owner's
  Zitadel state and refuses anything but `USER_STATE_ACTIVE`, including a user Zitadel no longer knows. If the
  state cannot be read, the apply is refused and can be retried.

#### Added

- **`readUserState(userId)` in `@platform/auth`.** It reads one user's Zitadel state live, without a cache, and
  tells "no such user" apart from "Zitadel could not answer" (`complete: false`), so a caller can fail closed.
  `readUserRoles` and its other callers are unchanged.

### the registered-services routes refuse a malformed id with 400 (#1532)

#### Fixed

- **A malformed `:id` on `PATCH /api-keys/services/:id` or `POST /api-keys/services/:id/transfer-slug` gets `400
VALIDATION_ERROR`.** It used to reach Postgres as a uuid cast and fail with a `500`. The id is now checked before
  any database query. Nothing leaked either way.

### a restored ticket that is past due fires its overdue event at once (#1509 S-1)

#### Changed

- **Restoring an archived ticket now schedules its due date even when the date has passed.** Until now only a due date still ahead was re-armed, so a ticket restored after its due date never got an overdue event and no rule on that trigger ran. It is armed like any other, and the overdue event is written at once. This covers the restored ticket and each restored sub-ticket.
- **The due-date scheduler counts how late an event is from when it was written, not only from the due date.** An event written after its due date, which is what a restore of a past-due ticket produces, is no longer dropped as stale. An event the scheduler itself left unseen for more than 48 hours is still dropped.
- **A ticket whose overdue event for that due date was already written before it was archived gets no second one.** The overdue job's existing check handles this.

#### Heads-up

- The overdue job does not look at the ticket's workflow state. A ticket that was already closed when it was archived fires its overdue event too when it is restored with a past due date, and so would any rule on that trigger. The overview's overdue count already leaves closed tickets out; the event does not.

### a workflow that names a role nobody can hold is refused, and admins can see which roles a workflow uses and who holds them (#1476, ADR-030)

#### Added

- **A workflow save refuses a role the project does not define.** Saving a workflow canvas that adds a transition role name the identity provider's project does not define now fails with a `422` and `UNKNOWN_PROJECT_ROLE`, naming the role, and writes nothing. Before, the save succeeded and the stage could never be taken by anyone. Only names the save adds are checked, so a workflow that already carries one can still be saved for an unrelated edit.
- **A defined role that nobody in your organisation holds yet saves with a warning.** The save response carries `meta.roleCheck`, and the workflow page shows "Saved. No one holds these roles yet: …". When the project's roles cannot be read, the save goes through and says the roles could not be checked, so an outage never blocks an edit.
- **Installing a module lists the roles it cannot use yet.** The install response carries `roles` (`notDefined`, `heldByNobody`, `verified`) and the Templates page shows them. An install is never blocked by roles.
- **A "Roles in use" table on the Templates page, for admins.** For each workflow it lists the role names its transitions use, how many people in your organisation hold each, and whether the project defines it. `GET /admin/workflow-roles` is admin-only and counts only the caller's own organisation, taken from the token.
- Strings in all 11 locale files (English values in the non-English stubs, as for the other recent additions).

#### Not in this change

- The standalone transition routes (`POST`, `PUT` and `DELETE` under `/workflows/:id/transitions`) and the platform user routes still accept any role name. ADR-030 Decision 3 names the canvas save, so the check is there only.
- No module manifest. ADR-030 leaves it out until a trigger.

### Service API keys schema and foundation (#1473 PR 1)

#### Added

- **Service API keys foundation (#1473 PR 1):** Added `registered_services` table with forced tenant RLS (migration `0187_registered_services.sql`), nullable `source_slug` column with format CHECK and per-tenant unique index (not filtered by status, so disabled services keep their slug reserved for the integration contract #1472), and `api_keys.key_kind` (`'partner' | 'service'`) / `service_id`. `requireActingPerson` rejects `X-Acting-Person-Token` on service keys, still requires it on partner keys, rejects disabled services, and resolves caller identity `service:<id>`. Per-`(key, person)` rate limiting is skipped for service keys while per-tenant and per-key limits remain active.
- **Rotation support for service keys:** `POST /api-keys/:id/rotate` preserves `keyKind = 'service'` and `serviceId`, rejects disabled or missing registered services before hashing, and uses a 365-day (`TWELVE_MONTHS_MS`) expiry instead of the 90-day partner key expiry.

#### Changed

- **Signed-in person required to mint or rotate API keys:** `POST /api-keys` and `POST /api-keys/:id/rotate` now reject callers whose `auth.userId` starts with `apikey:` with `403 FORBIDDEN` before hashing or writing to the database.
- **Service key minting gated in PR 1:** Valid `POST /api-keys` requests with `keyKind: "service"` still run full input validation (`422` for `oidcClientId`, `externalIssuer`, `externalOrgId`, delete scope, or invalid `serviceId`/inline fields), then return `501 SERVICE_KEYS_NOT_YET_AVAILABLE` before inserting any `registered_services` or `api_keys` row.

#### Not in this change

- Enabling service key minting (gated until caller identity in PR 2 and audit `actor_type='service'` in PR 3 land).
- Disable-service route (kill switch), inline `registered_services` audit entry, `contactEmail` erasure/processing-record handling, and per-service rate limiting (planned for PR 2/3).

### Service API keys minting, transition gate, and source slug routes (#1473 PR 2)

#### Added

- **Service key minting enabled (without `entity:ticket:transition`):** `POST /api-keys` now mints `keyKind: "service"` keys with a 365-day (`TWELVE_MONTHS_MS`) expiry for an existing active `serviceId` or inline registration (`serviceName`, `serviceContactEmail`, optional `sourceSlug`). Inline registrations write a `registered_service` `created` audit entry.
- **Registered services admin routes (disable-only):** Added `GET /api-keys/services`, `PATCH /api-keys/services/:id` (rename, contact email, disable; no `DELETE` route per `#1508` / D3), and `POST /api-keys/services/:id/transfer-slug` (atomic transfer locked in deterministic `id` order that disables the source service, clears its `source_slug`, and assigns it to the active successor; maps `40P01` deadlocks to `409 TRANSFER_CONFLICT`). All mutations refuse `apikey:` callers with `403`. Note: `source_slug` is set **inline at mint plus transfer only** — a service registered without a slug cannot be assigned one later until contract T3 adds assign/release, because transfer requires a source that holds one.

#### Changed

- **`entity:ticket:transition` gated for service keys (`#1508`):** `POST /api-keys`, `POST /api-keys/:id/rotate`, and `POST /api-keys/:id/emergency-rotate` reject service keys requesting `entity:ticket:transition` with `422 SERVICE_VERB_NOT_YET_AVAILABLE`; `POST /api/v1/tickets/:id/transitions` rejects `service:<id>` callers with `403 TRANSITION_FORBIDDEN` until contract T20 adds `servicePermitted`.
- **Third-party caller identity for services:** `POST /api/v1/tickets` requires `Idempotency-Key` for service callers (ADR-012 S8); `POST /api/v1/tickets`, `children`, and `comments` allow service keys with `originOidcClientId = null`; `comments` skips mention resolution/auto-grant for service callers (S6); `notification-recipients.ts` excludes `service:*` from notifications.

#### Not in this change

- Audit `actor_type = 'service'` schema/writer updates, expiry notices, and runbook documenting `contact_email` as a role/group mailbox (PR 3).
- Lifting the `entity:ticket:transition` gate (contract T20).

### Service API keys audit actor type and runbook (#1473 PR 3)

#### Added

- **`actor_type = 'service'` in `admin_audit_log`:** Added migration `0189_audit_log_actor_type_service.sql` (`NOT VALID` + `VALIDATE CONSTRAINT`; the run holds the table lock through the validation, see the runbook's "Deploying migration 0189") widening `audit_log_actor_type_check` to `('user', 'api_key', 'service', 'system')`, and added `'service'` to `AuditActorType` in `@platform/audit`.
- **Service API keys runbook:** Added `docs/runbooks/service-api-keys.md` (linked from `docs/runbooks/README.md`) documenting that `registered_services.contact_email` must be a role or group mailbox (ADR-012 Amendment 1 S7), disable-only lifecycle, atomic `source_slug` transfer, rotation/emergency-rotation, expiry notices, and `actor_type = 'service'` audit rows.

#### Fixed

- **A service is never a ticket assignee:** on a tenant with no Zitadel org mapping, a third-party ticket or sub-ticket create stored `assignedTo` as sent, so `service:<id>` or `apikey:<id>` could become the assignee. Such a value now leaves the ticket unassigned, as it already did on tenants with an org mapping.

### SLA breaches can fire again (#1485)

#### Fixed

- **A workflow state's SLA now raises a breach.** The SLA scheduler named each breach job `sla:{id}`, and BullMQ refuses a job id with a colon, so every scheduler pass failed and no breach job was ever queued, for any workflow. The id is now `sla-{id}`.

#### Upgrade note

- **Breaches were missed while this was broken.** No SLA breach was raised for any workflow in that time. Events still waiting when you upgrade are picked up on the next pass: those less than 48 hours overdue fire at once, so expect a burst of breach notifications on the first pass after deploy. Events more than 48 hours overdue are not raised late; they are written to `dead_letter_events` with the error "SLA event exceeded stale threshold". To list them, and decide whether to tell customers, follow [SLA breaches missed while the scheduler was broken](../docs/runbooks/sla-missed-breaches.md).

### an old SLA job no longer raises a breach for a later stay in the same state (#1494)

#### Fixed

- **An SLA job left over from an earlier stay in a state no longer raises a breach for a later stay.** When an instance entered an SLA state, left it and came back, the first stay's job could already be queued, because leaving the state only cancels timers the scheduler has not queued yet. That old job fired at the first stay's deadline, found the instance in the state again, and raised a breach before the new stay's own SLA had passed; the new stay's job then raised a second one. The breach check now skips a job when a newer scheduled row exists for the same instance and state, and the newer stay's job raises its own breach.

### solution-pack backfilled audit entries are marked, and the SQL lint skips quoted text and comments (#1499)

#### Changed

- **A backfilled `pack.applied` platform audit entry carries `backfilled: true`.** When a re-apply finds the pack already applied but its platform audit entry missing, it writes the entry with this flag, so a reader can tell it from the entry a normal apply writes.
- **The solution-pack SQL lint no longer loses track inside quoted text or comments.** The check for undeclared outbound actions in `jsonb_build_object(...)` now skips dollar-quoted strings (`$$...$$`, `$tag$...$tag$`), line comments and nested block comments when it counts parentheses. A parenthesis in one of them no longer ends the call early and hides an outbound `'type'` after it.

### a solution-pack dry run previews its config SQL (#1497)

#### Changed

- **`demo:apply --dry-run` on a solution pack now runs `config/*.sql` and shows what it would change.** Each file runs exactly as a real apply runs it, with the sandbox and tenant guards, inside the apply transaction, which is then rolled back. The output lists, per file, the rows inserted, updated and deleted in each table, read from Postgres's own per-transaction counts. A file that fails is reported and nothing is written, not even `last_error`. The old "config/\*.sql changes are not previewed" note is gone. This is the preview ADR-022 Amendment 2 asks for before the first production apply.
- **The dry run refuses when the server's `track_counts` setting is off,** because Postgres then counts no row changes and the preview would wrongly show none. A dry run with refused edits now says the real apply would not run. See `docs/runbooks/solution-pack-dry-run.md`.

### solution-pack re-applies no longer need Zitadel, and the pack SQL lint understands more quoting (#1526)

#### Changed

- **Re-applying the version a tenant already has no longer checks the owner in Zitadel.** It changes nothing, so the check now runs only when an apply would write. A re-apply that repairs a missing platform audit entry works while Zitadel is unreachable or after the owner lost the `admin` role. A new version still requires the role, and still refuses when the roles cannot be read.
- **The solution-pack SQL lint skips `E'...'` strings and double-quoted identifiers** when it counts parentheses inside `jsonb_build_object(...)`, so a backslash-escaped quote or a `)` in an identifier no longer hides an outbound `'type'` after it.
- **Pack config SQL may not take a session-level advisory lock or call `pg_sleep`.** A session lock outlives the apply's rollback on a pooled connection and can hang a later apply; `pg_advisory_xact_lock` is still allowed. The lint also catches `'type', E'webhook'` and no longer misreads an identifier ending in `e` before a quote.
- **A backfilled `pack.applied` platform audit entry names the owner who applied the version and who repaired it** (`ownerUserId`, read from the stored version row, not the re-run's `--owner`; `backfilledBy`).

### solution-pack upgrades respect rules the tenant removed, and --owner must be an admin (#1498)

#### Changed

- **A pack upgrade no longer recreates a rule the tenant archived or deleted.** A schedule rule the tenant archived, or an automation rule it deleted, is reported as skipped and left as the tenant left it. The rest of the upgrade still applies, and the rule stays managed under its previous hash.
- **A rule a later pack version drops is reported, not left silently.** The row is left unchanged and listed as "orphaned" in the dry run, the result and the audit entry, and the pack keeps managing it. A bad rule is still backed out by a version that switches it off.
- **`--owner` must hold the tenant `admin` role.** Membership of the tenant was the only check. The role is read from Zitadel, and the apply is refused when the tenant has no Zitadel organisation or the role list cannot be read in full.

### solution packs apply validated configuration to real tenants (#1474, ADR-022 Amendment 2)

#### Added

- **Solution pack mode (`mode: "solution"`).** Applies validated configuration packs (config SQL, schedule rules, and automation rules) to real tenants while keeping demo packs restricted to sandboxes.
- **Per-tenant version tracking and content-hash upgrade safety.** Tracks applied versions and deterministic SHA-256 `row_hashes` in `tenant_pack_versions` (migration `0186`), rejects downgrades, treats re-applying the same version as a no-op, and refuses to overwrite tenant-edited or unmanaged rows.
- **Dry-run preview and dual audit trail.** `--dry-run` reports planned changes, refused edits, and declared outbound actions without writing to the database (noting that `config/*.sql` changes are not previewed). Completed applies record entries in both `admin_audit_log` (with `operatorActorSub`) and `platform_admin_audit_log`.
- **Static outbound-action lint for solution pack SQL.** Flags undeclared URLs and outbound action types (including `jsonb_build_object` patterns as a review aid) in solution pack config files.

#### Changed

- **Pack CLI (`demo:apply`).** Requires explicit `--owner <userId>` and `--actor <sub/email>` in solution mode, supports `--dry-run`, and refuses `--wipe` and `--grant-roles` for solution packs.
- **Atomic guarded apply.** Executes solution pack config SQL inside the same serialized `withTenantContext` transaction after the advisory lock, version check, `NOT is_sandbox` check, schedule-rule type validation, and row-hash edit guard.

#### Not in this change

- Previewing arbitrary `config/*.sql` changes during `--dry-run`.
- A UI for applying or inspecting solution packs; the CLI is the interface for now.

### a sub-ticket created with a long-past due date no longer fires overdue (#1530 G-1)

#### Fixed

- **A sub-ticket created with a due date more than 48 hours in the past is not scheduled.** Since #1530 the scheduler fires any row written after its due date at once, so such a sub-ticket would have raised an overdue event, and run every rule on that trigger, the moment it was created. A date less than 48 hours past, or ahead, is scheduled as before.
- **The 48-hour limit is one value, shared by the create path and the scheduler,** so the two cannot drift apart.

#### Heads-up

- Only the sub-ticket path accepts a past due date. Creating a ticket, bulk create and editing a due date already refuse one, so an import through those paths cannot fire a burst of overdue events.
- Restoring an archived ticket still fires overdue at once for a past-due date, and so for each restored descendant. Restoring an old archive with many past-due sub-tickets fires them all together.

### the line-items field type is switched on per tenant, and only by platform staff (#1477, ADR-030 Decision 7)

#### Added

- **A per-tenant capability setting, off by default.** `tenant_settings` has a new typed column `line_items_enabled` (migration `0185`). A tenant that has no settings row reads as off. Nothing changes for any tenant until platform staff turn it on.
- **Platform staff switch it on or off for a tenant.** `PATCH /admin/tenants/:id/capabilities` with `{"lineItems": true}` is for the platform operator's superadmins only: a caller from any other tenant gets `404`, a caller without the role gets `403`, an unknown tenant gets `404`, and a change writes an audit entry for the target tenant. A tenant admin can read the capability on `GET /admin/tenant-settings` (`capabilities.lineItems`) but cannot change it, and `PATCH /admin/tenant-settings` still takes only the default timezone.
- **Adding a line-items field checks the tenant's capability.** The engine refuses the type with `NOT_AVAILABLE` for a tenant that has not been given it. Only creating the field reads the setting, so no read path of a record gains a query. Turning the capability off later stops new fields; it does not hide tables that already exist.

#### Changed

- **The entity-type page offers the line-items type and its builder only for a tenant that has the capability.** It reads the setting from `GET /admin/tenant-settings`, and offers nothing while that loads or when it fails.
- **The read-site architecture test fails whenever any site is unreviewed.** It used to fail only if the global flag was on; with a per-tenant switch there is no flag to read, so it holds always.

#### Removed

- The two compile-time flags that had to be flipped together (`LINE_ITEMS_FIELD_ENABLED` in the engine and `LINE_ITEMS_BUILDER_ENABLED` in the admin UI) and the test that checked they agreed.

#### Not in this change

- A screen for platform staff to toggle a capability. The route is the interface for now.
- Moving any existing setting out of `tenants.config`.

### organisations with more than 1,000 role grants (#1410)

#### Fixed

- **Members past an organisation's first 1,000 role grants are now seen with their roles.** Only the first 1,000 role grants were read from Zitadel, so WhatsApp alerts and summaries for anyone past them were dropped as "no longer in the organisation". Other places that use the same list, such as the Users page and @mentions, are fixed too.
- **A failed Zitadel sign-in no longer leaves an organisation without roles until a restart.** If the service account token could not be fetched once, the empty result stayed cached. It is now read again on the next request.

### WhatsApp consent in the user data export (#1411)

#### Fixed

- **A user's data export now includes their WhatsApp entries.** The export left out the number the user agreed to, their consent and their summary schedule, and did not say so. It now has them as `whatsappConsent` and `whatsappSummary`. Only the user's own entries are read.

### the Overview lists up to 200 workflows and shows one bar per state of the chosen workflow (#1341)

#### Changed

- **The workflow filter on the Overview lists up to 200 workflows, up from 50.** The per-workflow table already stopped at 200; the two now share one limit.
- **With one workflow chosen, the "records by state" chart shows one bar per state of that workflow,** even when two states have the same label. With none chosen it still groups by label and colour across workflows, so the same name in two colours is two bars.

### WhatsApp alerts survive a longer outage (#1409)

#### Fixed

- **Collected WhatsApp alerts are no longer lost after about 75 seconds of outage.** If NMS or Zitadel cannot be reached, sending is retried for about 36 minutes. When NMS limits the rate and says how long to wait (`Retry-After`), the next try waits that long, up to 15 minutes. In-app and email alerts were never affected.

### a late WhatsApp summary is still sent (#1408)

#### Fixed

- **A WhatsApp ticket summary is no longer lost when the worker is down or busy at its time.** The next sweep sends it, once, up to 6 hours late. Before, a deploy at Monday 10:00 could lose the week's summary for everyone on the default schedule. If a user's time passed more than once meanwhile, only the latest summary is sent.

### changelog entries are files in `changelog.d/`, so pull requests stop conflicting on `CHANGELOG.md`

#### Changed

- **A pull request adds one file to `changelog.d/` instead of editing `CHANGELOG.md`.** Every PR used to add a section at the top of the same file, so each merge conflicted every other open PR and each push dismissed an approval. The fragment holds exactly the section the PR would have added. `pnpm changelog:check` validates fragments (a test runs it in CI) and `pnpm changelog:build` puts them into `CHANGELOG.md`, newest first, and deletes them. See `changelog.d/README.md`.
- **The contribution guardrails warn when a PR edits `CHANGELOG.md` directly.** It is a warning, not a failure, while open PRs move over.

### the Overview loads in a few seconds on a large tenant instead of ten, and a repeat view is instant (#1341)

#### Changed

- **The Overview's figures are computed in one pass instead of eight.** On a tenant with 200,000 records and 740,000 workflow events, a page view took about 11 seconds; it now takes about 5 on a cold view. The numbers are identical (every field of six full results was compared against the old code). The records past their SLA, the slowest part, are found with one pass over the transitions instead of a lookup per record.
- **A view is kept for 60 seconds per tenant, period and workflow, and per viewer for anyone who is not an admin.** A second view in that minute takes a couple of milliseconds, and people opening the page at the same moment share one computation. The figures can therefore be up to a minute old. If the cache is unavailable the page is computed as before.

### the Overview shows workload by person to admins only (#1341)

#### Changed

- **An agent no longer sees how many open records each colleague holds.** The "workload" chart on Overview now shows an agent their own count and the unassigned count; an admin still sees the top eight assignees. The restriction is applied in the database query, so an agent who is not among the top eight still sees their own number. Every other figure on the page is unchanged for both roles. This was an owner decision on the review of the Overview dashboard.

### the dashboard can create a sandbox with a demo pack, shows it, and its Reset says what it will do (#1261, UI)

#### Added

- **A demo pack picker in the New sandbox dialog.** When the server has packs, a "Demo pack" list appears (None first, then each pack with its version). Choosing a pack sets and locks the "Include the standard business modules" box to what the pack needs (a pack that brings its own configuration unticks it; one that lists required modules ticks it and names them), so the admin cannot build a request the API refuses, and sends the pack id. A server with no packs (production has no packs mount), or a failed lookup, shows no picker and the form is exactly as before.
- **The pack on the list and in the detail panel**, with its version, for a sandbox that has one.
- **Reset says what it will do.** For a sandbox with a pack, the confirmation says the pack will be loaded again and offers "Forget the demo pack instead of putting it back", which sends `{"pack": null}` (the way out when the pack is no longer installed on the server). Other sandboxes see the same dialog and the same request as before. The choice survives the one-time-code prompt that a reset can ask for (a dialog closing used to clear it before the retry).
- **A failed reset on a pack sandbox says what to do.** The reset can fail after the wipe, which leaves the sandbox empty, so the alert adds "The sandbox may now be empty. Run the reset again, and check that the pack is still installed on the server." (not for "already in progress", where nothing was wiped).
- Strings in all 11 locale files (English values in the non-English stubs, as for the other recent additions).

#### Not in this change

- The **handover persona label** (T10): the one-time credentials list still shows the `admin` and `user` role of each seeded account. Showing the pack's persona names there needs the worker to write them to the handover store after the pack applies, which is a backend change of its own.
- **Not checked in a browser.** I could not sign in as the operator to see the screens; the behaviour is covered by component tests only.

### WhatsApp ticket alerts (#1228)

#### Added

- WhatsApp ticket alerts sent through NMS: a ticket assigned to you, reopened, its due date approaching, or a mention of you. Off unless `NOTIFY_WHATSAPP_ENABLED=true`; `NOTIFY_BASE_URL` (https) is then required at startup, and production also requires `SECRETS_PROVIDER=openbao`.
- Each organisation's admin saves its own NMS project key, sender number and template mapping in Settings → Notifications (`/admin/whatsapp-settings/credentials`, ADR-025). The key is encrypted with OpenBao Transit (tenant as context), stored in the new `tenant_messaging_credentials` table (forced RLS), never returned or logged, and audited without its value. Without saved credentials WhatsApp is unavailable for that organisation; an alert with no template in its mapping is not sent.
- Flood control: at most one alert per ticket per cooldown, alerts to one person collected for a short window and sent as one bundled message above a threshold, and a gap between two messages to the same phone (all configurable, safe defaults).
- A scheduled WhatsApp ticket summary (`NOTIFY_WHATSAPP_SUMMARY_CRON` in `NOTIFY_WHATSAPP_SUMMARY_TIMEZONE`, default Monday 10:00 UTC).
- Settings: every user now sees the Notifications tab, where they give consent, choose which alerts they get and see recent WhatsApp activity; WhatsApp is off for an organisation until its admin turns it on (`/admin/whatsapp-settings`), and can only be turned on once credentials are saved. A consent pop-up asks once per policy version, only when the user has a phone number; "No thanks" is recorded and not asked again until the policy changes.
- Consent can be withdrawn at any time (Settings → Notifications → Turn off), also while WhatsApp is off for the organisation or its credentials are removed, and after the policy changed, with or without a number on the profile. Withdrawing, saying "No thanks" to a new policy version, moving to a new number or being erased opts the number out at NMS while the organisation's key is saved (best effort, logged when skipped); a new policy version stops messages until the user agrees again. Audit entries carry the masked number only.
- The ticket name in alerts is a per-organisation option, off by default (`/admin/whatsapp-settings/ticket-name`); a template that needs it is skipped while it is off.
- Queues hold user ids only; the send job re-reads consent, the organisation switch and the tenant's status when it sends. If the outbound kill switch cannot be read at that moment, the alert and summary jobs are retried and nothing collected is lost.
- Alerts and summaries go only to people still in the organisation (active in its Zitadel org, with a role). Someone removed gets nothing until they are added back; their consent is kept for then. If Zitadel cannot be read, nothing is sent and the job is retried.
- Erasing a user removes their WhatsApp consent and summary entries; the tenant purge strips them from the tombstone's `tenants.config`. Migration 0183 adds `tenant_messaging_credentials`; migration 0184 lets `tenant_lifecycle_role` update `tenants.config` for that.
- A ticket link from a WhatsApp alert now opens that ticket after login, not the dashboard (same-origin paths only).

#### Fixed

- Installing or removing a module, and the sandbox's core-module install, now change only `installed_modules` in the tenant config. Before, they wrote back the whole config read earlier, which could undo a WhatsApp withdrawal or erasure made meanwhile.

### bootstrap sends its Zitadel PUT calls as PUT, and no longer overwrites what an operator set (#1389)

#### Fixed

- **`scripts/bootstrap.ts` no longer sends every non-GET request to Zitadel as a POST.** Its PUT calls (project role assertion, the OIDC app update, the introspection service account's secret, the domain policy) all answered 405 and were swallowed by a `try/catch`, so a stack built by `setup.sh` kept an empty `ZITADEL_INTROSPECTION_CLIENT_SECRET`, and re-running bootstrap never updated an existing project or app. The request method now reaches Zitadel (`scripts/lib/zitadel-http.ts`, with tests of the same `zCall` bootstrap uses that fail if the method is dropped), and a failed step prints Zitadel's answer instead of nothing.
- **The OIDC app update called a path Zitadel does not have.** It used `.../apps/{id}/oidc` (404); the route is `.../apps/{id}/oidc_config`.
- **Re-running bootstrap changes only what it needs.** Now that these updates really run, they read the current project and app first: redirect and post-logout addresses are merged (a second domain or a LAN address added in the console is kept), settings bootstrap does not manage stay as they are, a project role or grant check an operator turned on stays on, and nothing is sent when nothing differs. Each change is logged. An empty `APP_URL` no longer shadows `CORS_ORIGIN`.
- The domain-policy call still answers 405 (its path is wrong, not its method) and stays a warning that points at #1391; it is an owner call because it would change a login policy.

### a tenant now records which version of each module it has (#1253)

#### Added

- **`tenant_module_versions` table (migration 0182).** One row per tenant and module: the last module version fully applied (`applied_version`, default `0.0.1`), when (`applied_at`), and room for a failed-attempt record (`last_error`, `next_attempt_at`) that a later upgrade runner will use. It is tenant-scoped with row-level security, the version must look like `1.2.3`, and it is deleted with the tenant and in the tenant purge. Nothing reads it yet: this is the groundwork for carrying new module configuration to tenants that already have the module (docs/specs/module-upgrade-workflow.md), laid before the first customer's data exists so that no baseline has to be guessed later.
- **Installing a module records its version.** `ModuleService.installModule` and the sandbox's core-module install write the row (`0.0.1`, the version of every module today) in the same transaction as the `installed_modules` update. Installing a module again resets the row; uninstalling leaves it, because the row is not evidence that a module is installed.

### developer and user tutorials, an accounts guide, and a corrected quick start (#1387)

#### Added

- **Four new guides under `docs/tutorials/`.** [Using OpenWind](docs/tutorials/using-openwind.md) (raise and work a request), [OpenWind for administrators](docs/tutorials/openwind-for-admins.md) (people and roles, workflows, automations, on-call, settings), [Developer getting started](docs/tutorials/developer-getting-started.md) and [Your first change](docs/tutorials/developer-first-change.md) (a guided, tested practice change to a module seed).
- **[Accounts and sign-ins](docs/tutorials/accounts-and-sign-ins.md).** One page that says which login is which (the identity-provider admin, the platform-admin operator, the provisioning service account, the setup users, a sandbox's people), where each signs in, where its password comes from, and how to recover it without e-mail.

#### Fixed

- **README and CONTRIBUTING no longer send a new developer down a path that fails.** The quick start was `pnpm install && pnpm bootstrap`, which needs a Zitadel key a fresh clone does not have; it is now `./setup.sh` (`setup.bat` on Windows), as `docs/local-setup.md` already said. The credentials table listed an `owAgent` user that does not exist and a Zitadel console login that setup does not create; the API address and a `/docs` page that are not there are gone; the reset instructions now use `pnpm dev:reset`. CONTRIBUTING's dependency rule says `entity-engine` depends on `db` and `line-items`, matching `CLAUDE.md`.

### admins are no longer signed out right after login: introspection uses an API application (#1391)

#### Fixed

- **Admin logins (such as `owAdmin`, and every sandbox's admin) are no longer signed out within a second of signing in on a stack built by `setup.sh`.** Admin-only API routes ask Zitadel whether a token is still active, using a client id and secret that bootstrap stored from a machine user. Zitadel 4.x refuses a machine user's secret on that endpoint (`unauthorized_client`), so the route answered 401 and the UI signed the admin out. Bootstrap (and `pnpm setup-auth`) now keep an **API application** named `openwind-introspection` in the OpenWind project and store its client id and secret in the same two variables, `ZITADEL_INTROSPECTION_CLIENT_ID` and `ZITADEL_INTROSPECTION_CLIENT_SECRET`. A stack that still holds the machine user's pair is detected (the stored client id is not the application's) and gets a new secret on the next bootstrap run; the machine user is no longer created.
- **A refused optional request no longer ends the session.** The admin UI's API-key expiry banner is a courtesy request; a 401 on it used to try a token refresh and then sign the user out. `fetchWithAuth` takes an `optional` flag, and the banner sets it.

#### Changed

- **Production, one time:** the first bootstrap run after this change creates the application and writes a new introspection client id **and** secret to the secrets file. Patch both into OpenBao and restart the API and worker (see the runbook). Until then admin-only routes keep answering 401 there, as before.

### a sandbox reset that adds a first pack can be retried, and says why it refuses (#1261)

#### Fixed

- **A reset that adds a first pack to a sandbox no longer gets stuck if it fails part-way.** The pack's id was only recorded after the pack applied and its people got their roles, so a failure in between (a short Zitadel outage was enough) left the pack's teams in place and no recorded pack, and the next reset was refused as "sandbox not empty". The id is now recorded before the pack is applied and the version after it succeeds, so the same reset can simply be run again.
- **A reset reads the sandbox's recorded pack, installed modules and teams under the lifecycle lock**, not before it, so two resets close together cannot act on state the other has just changed.
- **The tenant's stored files are deleted before the pack is applied**, not after, so a pack that ever carries files would not lose them.
- **The reset route says why it refused.** A pack that cannot be used (a switch to another pack, a sandbox that already has teams, the standard modules installed, an invalid pack) now answers 409 or 422 with its own code and reason, and a pack that failed to apply or grant roles answers 500 with its code, instead of one generic "Sandbox reset did not complete successfully".

### the hourly file cleanup no longer deletes an inactive tenant's unscanned uploads, and can no longer be blocked (#1361)

#### Fixed

- **A tenant that is suspended, deactivated or past its trial no longer risks losing uploads that were never scanned.** Nothing scans a file while its tenant is inactive, and the cleanup used to skip such a tenant, which only postponed the deletion: on reactivation the old pending uploads were still deleted unscanned. Its stale pending files are now set aside as `unscanned`, the state that already means "needs a scan", and `pnpm files:rescan` scans them once the tenant is active again. The cleanup never deletes `unscanned` files.
- **Files that can never be deleted can no longer block newer deletions.** The cleanup now takes the oldest rows first, and a row whose bytes cannot be deleted (wrong ownership, a read-only mount) is moved to the back of the queue, so 500 permanently failing files can no longer fill every hourly batch and keep requested deletions from being reached.
- **A missing storage root no longer makes the cleanup delete rows whose bytes are still on the real volume.** When there is something to delete and the root directory is not there (the files volume is not mounted), the run claims and deletes nothing and logs an error. It cannot tell an empty mount point from the right volume, only a root that is absent.

### a hard kill of `pnpm files:rescan` no longer leaves a file to be deleted unscanned (#1361)

#### Fixed

- **`pnpm files:rescan` queues each file's scan job before it moves the file to `pending`.** It used to move the file first, so a process killed in between (`kill -9`, out of memory, a reboot) left that one file `pending` with no job, which the hourly cleanup deletes 24 hours later without it ever being scanned. The job now goes first, delayed by two minutes (the delay stops it running before the file is `pending`); a kill leaves the file `unscanned`, the next run picks it up, and the orphaned job finds a file that is not `pending` and ends. If the move to `pending` is held up for longer than the delay, a second job is queued at once. **After a hard kill, run the command again.**
- A job that cannot be queued now leaves the file `unscanned` without touching it, and a job whose file no longer moves (another run or a deletion won) is removed.

### a platform admin can create a sandbox with a demo pack, and Reset puts the pack back (#1261, backend)

#### Added

- **Pack selection on sandbox create and reset (ADR-022 Amendment 1).** `POST /platform-admin/sandboxes` takes an optional `pack` id; `POST /platform-admin/sandboxes/:tenantId/reset` takes an optional body `{ "pack": "<id>" }`. A new `GET /platform-admin/demo-packs` lists the packs installed on the host (id, title, version, required modules) from their manifests only, for the picker. An id that is not installed is a 400 `UNKNOWN_PACK`; the id is only ever compared with that list, never used to build a path, and a symbolic link is never followed. A pack that needs no standard modules is refused with the box ticked (`PACK_MODULES_CONFLICT`), and one that lists required modules is refused with it unticked.
- **Provisioning applies the pack.** The worker loads and validates the pack **before** creating anything, so a bad pack leaves no organisation behind. It then applies it once the accounts and the org chart exist, as the tenant through the engines (never as `platform_admin_role`), and gives the pack's `admin` and `agent` people their role in the organisation. A pack that fails to apply, or a person who cannot be given a role, fails the job and the sandbox is rolled back as for any other step; the progress screen shows an `applying_pack` step and the reason.
- **Reset re-applies the pack.** After the wipe and the reseed, under the same lifecycle lock, the pack goes back in and the applied version is recorded. A pack that is missing, invalid or does not fit the sandbox's modules fails the reset **before** anything is deleted. A failure while applying leaves the sandbox wiped, with the reason in the audit entry; run the reset again. A sandbox with no pack resets exactly as before. The route waits up to five minutes (not one) when a pack will be applied. **A sandbox that has a pack cannot be switched to a different one**, and a pack cannot be added to a sandbox that already has teams: a reset keeps a sandbox's teams, services and settings (they are configuration, not business data) and a pack's people are bound to them, so the second pack's apply was refused **after** the wipe, leaving the sandbox empty (found on the real stack). Both are now refused up front, in the API (`PACK_SWITCH_UNSUPPORTED`) and again in the worker, with the data intact: create a new sandbox with the pack you want. A pack id on reset is therefore only for a sandbox that has no pack and no teams, or the pack it already has.
- **Migration 0181:** nullable `tenants.demo_pack` and `demo_pack_version` (id checked against the loader's own rule). `platform_admin_role` gets `SELECT` on exactly those two columns and stays read-only; `tenant_lifecycle_role` gets column-level `UPDATE` on exactly those two. The platform-admin list and detail views, and the branding response, carry both fields.
- **Compose:** `ow-backend` and `ow-worker` mount `${DEMO_PACKS_HOST_DIR:-./demo-packs}` read-only at `/app/demo-packs` and set `DEMO_PACKS_DIR` to it. `docker-compose.prod.yml` overrides both services' volumes to the files mount only, checked with `docker compose config`: production has no packs mount and an empty pack list.
- Audit entries for create and reset name the pack and its version.
- **A way out when a recorded pack is gone.** A reset body of `{ "pack": null }` forgets the recorded pack and resets without it. Without this, a sandbox whose pack was removed from the host (or whose host has no packs, as in production) failed every Reset while validating the pack, before wiping anything, with no way to clear it. The audit entry records which pack was cleared.
- **Safe failure text.** What the platform admin sees for a failed pack (the job's `error`, which the progress screen returns) is a pack-relative location and a bounded message: a missing pack folder is named by its id, not its absolute path, and the engine's own error (a database message, a slice of pack content) is written to the worker log and replaced by a fixed line.
- **A reset body that cannot be parsed is a 400**, not a quiet plain reset that would wipe and re-apply the old pack. An empty body is still fine.
- The manifest reader opens `pack.json` without blocking and requires a regular file, so a named pipe put there cannot hold the API's event loop.

#### Fixed

- **A failed sandbox provisioning could not be rolled back once it held teams, services, on-call or schedule rules, an org chart or notifications.** The rollback deletes the sandbox's `tenants` row, and 22 tables hold foreign keys to it that do not cascade, so the delete was refused: the tenant row stayed behind and the job reported the rollback as failed. A pack writes most of those tables (the core-module seed and the directory sync write some of them), so this mattered most for packs, but it was latent before. When the direct delete is refused, the rollback now hands the sandbox to the route a deleted sandbox already takes: the tenant is flipped to `deleted` and the existing tenant-purge job is queued, which removes everything. The rollback is reported as not done only if that hand-off fails too, and the tenant row is then left as the manual-cleanup breadcrumb, as before.

#### Changed

- `pnpm demo:apply --wipe` passes `skipPack` to the reset it runs, because the command applies the pack itself right after; without it a dashboard-built sandbox would have the pack applied twice.

#### Not in this change

- The dashboard UI (pack picker, pack on the list, handover persona column), which is the next PR, and so the **handover persona label** of T10.
- Tests that apply two different packs, and cross-tenant reference cases (T13).

### commit-message lint accepts the scope Dependabot uses for devDependency updates (#1379)

#### Fixed

- **`deps-dev` is an allowed commit scope.** Dependabot titles a devDependency bump `chore(deps-dev): …`, and `commitlint.config.ts` only knew `deps`, so every such PR (for example the vite 6.4.6 bump, #1379) failed "Validate commit messages" and with it `CI complete`, however green the rest was. A person still writes `deps`. A test runs the real commitlint on `deps-dev`, `deps` and an unknown scope.

### the demo stand-up writes its settings to .env.local, and a failed role grant is no longer silent (#1369)

#### Changed

- **`pnpm demo:instance-standup` writes `ZITADEL_PROVISIONING_KEY_JSON` (base64) and `PLATFORM_ADMIN_MFA_DEV_BYPASS=true` into `.env.local`, not into a `docker-compose.override.yml`.** The containers already load `.env.local` (`env_file`) and so do the host `pnpm demo:*` commands, which a compose override never reached: `demo:apply --grant-roles` on the host had no provisioning key and granted nothing. Only those two lines change, any earlier line for them is replaced rather than repeated, a raw-JSON `ZITADEL_PROVISIONING_SERVICE_ACCOUNT_KEY` line is removed (the config reads it first and would shadow the new key), and the file is replaced atomically, keeping the mode it had. A failed run leaves it as it was; a symbolic link is refused; and a file that changed while the script ran is not overwritten. All the guards are unchanged and still run first. The provisioning key and the bypass flag now reach every service that loads `.env.local` (including the Superset containers while the reporting profile is on), which the docs say.
- **An override file written by an earlier run is migrated.** If it begins with the script's marker line, its key is read (so a key Zitadel still has is kept), `.env.local` is written, then the override is deleted. One the script did not write is left alone, with a warning when it sets either of the two names (a compose override beats `env_file`). `--force` is gone, since nothing is overwritten any more. Recreate the services after a run: `docker compose up -d --force-recreate ow-backend ow-worker`.
- `.gitignore` covers `.env.local.*`, so a leftover temporary copy cannot be committed.

#### Fixed

- **`pnpm demo:apply --grant-roles` exits non-zero when a grant does not happen.** It printed a line per refused persona and then exited 0, so a missing provisioning key looked like success and a persona could sign in but not do their steps. It now counts the failures, prints a summary naming the likely cause and the way out, and exits 1. A tenant with no Zitadel organisation counts as failed too (it used to print a warning and skip).
- The `--wipe` refusal named a form option that does not exist ("no modules selected"); it now names the checkbox.

### the setup token now expires after four hours instead of 2030 (#1371)

#### Security

- **The IAM_OWNER personal access token that `setup.sh` and `pnpm demo:instance-standup` mint through `scripts/gen-pat.mjs` expires four hours after it is made.** It used to expire on 2030-01-01, and every run left another owner-level token valid for years even though only its file on disk was deleted. Nothing needs it to last: `setup.sh` keeps it in memory and bootstrap turns it into a key file within the same run, and the stand-up uses it straight away. Four hours covers a slow first image build and a person pasting the token into `setup.sh --pat` later.
- **Tokens made by earlier runs keep their 2030 expiry.** On a machine that has run the scripts several times (one local Zitadel held 14), delete the ones you do not need in the Zitadel console: Users, the setup machine user, Personal Access Tokens. A new run does not touch them.
- Not the same credential: the provisioning service account's key (`ow-provisioning`) still expires in 2030, and the stand-up still lists any extra valid ones.

### one command makes a laptop instance ready to create sandboxes (#1369)

#### Added

- **`pnpm demo:instance-standup`.** After `./setup.sh` a platform admin still could not create a sandbox on a laptop: nothing created the `platform_admin` role, nothing created the service account that sandbox provisioning needs (the first step failed with `SANDBOX_ORG_CREATE_FAILED`), and the platform-admin login asked for an e-mailed code that needs the whole notifications stack. The script creates the role and an operator user who holds it (random password, printed once, only when created), creates a narrow provisioning account (`IAM_ORG_MANAGER` only) with its JSON key, and writes a gitignored `docker-compose.override.yml` (mode 600) that gives `ow-worker` the key and `ow-backend` the existing `PLATFORM_ADMIN_MFA_DEV_BYPASS`. Idempotent: a second run reuses everything and keeps the key. Before it touches Docker, the network or a file it refuses unless every Zitadel setting the stack uses is on this machine or its Docker network, checked in `.env.local`, `.env` and the shell and, as the authority, in what Docker Compose itself resolves (`docker compose config --format json`; refused if that cannot be read), and `--issuer` is the origin of the issuer that takes effect, when `NODE_ENV=production` is set in the shell or in `.env.local` or `COMPOSE_FILE` names a production compose file, and when Docker is not on this machine. With no `.env.local` it refuses. It never prints the key; prints the operator's password at once, when the operator is created; stops if `ow-provisioning` already holds an instance role wider than `IAM_ORG_MANAGER`; keeps a key on file only while Zitadel still lists it and it has not expired and lists (never removes) the account's other valid keys; refuses redirects; writes the override through a mode-600 temporary file and a rename; refuses a symbolic link; and will not overwrite an override file it did not write unless `--force` is given, which keeps a `.bak` copy. `.gitignore` now covers `docker-compose.override.yml*`, so the `.bak` and a leftover `.tmp` cannot be committed. The management token comes from the helper container `setup.sh` uses and, like `setup.sh`'s own, stays valid in Zitadel until 2030; only its file is deleted after use. No change to the app, the API or the database.
- **Docs.** `docs/local-setup.md` has a new "A demo instance on a laptop" section: the three gaps, the order, and what trips people up (the fixed container names, `.env.local` setting `COMPOSE_PROFILES=reporting` so services are started by name, the worker not being started by setup, a running worker breaking the worker isolation tests, and the `resourceowner` scope for a browserless sign-in).

### the hourly file cleanup claims a file before it deletes its bytes (#1361)

#### Fixed

- **The cleanup no longer deletes a file that passed its scan after the cleanup looked at it.** It selected stale `pending` rows, deleted their bytes, then deleted the rows, so a file the scan worker marked `clean` (or that `files:rescan` re-queued) in between lost its bytes and its row. Each stale `pending` file is now claimed first with one update from `pending` to `deleted` that re-checks both the status and `updated_at`; a file that changed since it was selected is left alone. A claimed file stops counting toward quota at once, as a deleted row always did.
- **A failed byte deletion no longer deletes the row anyway.** The log line promised a retry of a failed unlink, but the row was deleted regardless, so the bytes stayed on disk with nothing pointing at them. Now the bytes go first and the row only when they are gone (a file that is already missing counts as gone); a failed unlink leaves the row as `deleted`, which the next hourly run selects again. The row delete also re-checks `scan_status = 'deleted'`.
- **Not in this change:** re-queuing the scans of a reactivated tenant's old pending uploads, and the `files:rescan` kill-window adoption (both still open on #1361).

### a sandbox can be created without the core modules (#1365)

#### Added

- **`installCoreModules` on sandbox creation.** `POST /platform-admin/sandboxes` takes an optional boolean `installCoreModules`, default `true`. `false` skips the install of the seven core modules and the 34 sample records, so the sandbox starts with no core entity types, workflows or records: the right start for one that will receive a demo pack, whose dashboard counts and "recent" list were otherwise mixed with unrelated invoices and requests. A value that is not a boolean (`"false"`, `0`, `null`) is a 400, never read as true. The platform-admin create dialog has a checkbox, "Include the standard business modules", ticked by default, with a hint. The choice is written to the tenant's `sandbox.provisioning_completed` and `sandbox.provisioning_failed` audit entries (the platform-admin audit log has no metadata column, so it is not recorded there). Only a literal `false` skips the install in the worker; anything else installs. Reset needs no change: it already reads a missing installed-modules list as empty, and a test pins that. A job queued before the upgrade has no such field and installs the modules as it always did. No migration.
- **Deploy order:** upgrade the worker before the API when they roll separately. A new API in front of an old worker would ignore an unticked box and install the modules.
- **Not built:** choosing a subset of the seven modules; pack selection on create and reset (#1261).
- **Docs corrected:** `docs/local-setup.md` told operators to create a pack sandbox "with no modules selected", which no version of the create form could do; it now names the checkbox.

### the scan worker no longer overwrites a file that changed during the scan, and the cleanup leaves inactive tenants alone (#1361)

#### Fixed

- **The scan worker records its verdict only while the file is still `pending`.** It read the status once, scanned, and then wrote `clean`, `quarantined` or `scan_failed` unconditionally. A scan takes seconds to hours, and in that time the owner can delete the file or the hourly cleanup can claim it, so the write brought back a row whose bytes were being removed, or overwrote a `clean` file with `scan_failed` on a late failure. Each write now has a `scan_status = 'pending'` condition. When it matches no row nothing follows from it: no quarantine notice, no attachment note, no `system.error` event, no outcome count, and a warning is logged. Tested against a real database by changing the file's status mid-scan; removing the condition makes five of those tests fail.
- **The hourly file cleanup skips a tenant that is deactivated, trial-expired or missing.** The scan worker returns without a status change for such a tenant, so its uploads stay `pending` with nothing left to scan them, and the cleanup deleted them as abandoned 24 hours later: files that were never scanned. The cleanup now leaves the tenant alone while it is not active (its soft-deleted files are not purged either until it is). This defers the loss, it does not remove it: nothing re-queues those scans when the tenant is reactivated, so an old upload that is still `pending` then is deleted by the next run (tracked in #1361). A suspended tenant's stale pending file is kept in the real-database sweep test.

### the engine can store, revise and read a line-items table (not yet available to admins) (#1259)

#### Added

- **Engine paths for the line-items field (not reachable yet).** Create, update, get and list handle a table of rows inside a record: rows are validated and given server ids, an empty table is stored as absent, an update that sets a table needs the revision it was read at (`expectedRevs`; missing is `422 EXPECTED_REV_REQUIRED`, stale is `409 STALE_WRITE` with the current revision) and takes the record's row lock, a get returns the rows with their computed cells and totals, a list returns only the count and totals, events, outbox rows and audit entries carry a summary and a row-level diff instead of the rows, the reserved revision key is never part of a read, and bulk operations and child records refuse tables. Every write of a record's fields now takes the record's row lock first, so an edit of one field can no longer silently undo a concurrent change to another (this affects all types, not only line items); a list filter cannot probe a table's cells. `PATCH /entities/:id` accepts `expectedRevs`. An admin still cannot create such a field: the type is switched off until every place that reads a record's fields is reviewed, and a test lists them.

### the line-items editor keeps a new row's focus and its errors when rows move or go (#1338)

#### Fixed

- **A new row keeps its identity.** A row with no `id` was keyed by its position, so deleting or moving a row above it remounted the others and lost focus and the typed value's element. It now gets a client-only id that follows the row through edits and moves. Callers must give the rows back as the editor handed them (not rebuilt copies).
- **An error stays on its row.** A server error names a row by its position in the submitted list; the editor now binds it to that row's identity when the errors arrive, so a later move or delete leaves each error on its own row and drops the error of a row that is gone.
- **A test pins the 44px touch target in the stylesheet** (`min-height` on the inputs and buttons, `min-width` on the buttons). The admin-ui test config lets `index.css` through as text for it; other stylesheets are still stubbed.
- Not done: formatting totals from the exact decimal string (#1338 S3). It needs an additive function in the shared `@platform/line-items` package for amounts of more than 15 significant digits.

### three places that return a record's fields now shape a line-items table, and every read site is reviewed (#1259)

#### Fixed

- **Search results, "my tickets" and a parent's child list returned a table's rows.** They select records themselves and returned `fields` as stored, so once the line-items type is on, a table would have gone out in full, with its revision key, past the size bound and the privacy rules. They now use `shapeFieldsForList`, which gives what the engine's own list gives: the table as its row count and totals, no rows, no revision key. One field-list query per entity type, however many records. Not reachable yet (the type is off).
- **`PATCH /entities/:id/severity` returned the stored record.** `setEntityInstanceSeverity` returned the raw row, so a record with a table came back with its rows unshaped and the engine's `__rev` map. It now returns the record shaped like a get (the table with its computed cells and revision, no `__rev`). Found by an independent review of the audit, not by the guard: the engine's own file is exempt from the scan.
- **The data-subject export carried `__rev`.** The export of a person's records listed `fields` as a column and removed only the access list; it now also removes the engine's revision map. A line-items table in a record the person created is still exported in full, on purpose (it is held about them; whether it belongs there is the owner's call).

#### Changed

- **The read-site guard has no `todo` left.** All 34 sites that were unreviewed are classified `audited` with a reason: three are shaped; 21 read only the access list (`__accessUsers`) to decide who may see a record; the rest read one key, a title that is text, or evaluate conditions without returning the fields. Two new checks cover what the scan cannot see: the number of `rowToInstance(` calls in `engine.ts` (a new return path must be looked at) and any table descriptor that names the `fields` column. The type stays off: the guard fails if it is switched on with any `todo`, and the surfaces in the week-log still have to be made to shape a table first.

### engine-reserved field names are refused by the database too, and line-items rules are tightened before they are wired in (#1259)

#### Changed

- **Reserved field names (database).** `entity_fields.name` cannot start with `__` or be `constructor` or `prototype` (migration 0177). The engine already refused them; module seed SQL and direct inserts did not go through the engine. `__rev`, the per-table revision of the coming line-items field, shares the namespace with `__accessUsers`.
- **Line-items rules, not yet reachable.** Cells are read from the row itself, never inherited (a column called `constructor` satisfied "required" with `Object.prototype.constructor`; `constructor` and `prototype` are no longer valid column keys); the audit size cap counts bytes, so Hindi or Tamil text cannot pass a character count and exceed it; a column change that makes a stored row invalid no longer locks the record, only new and changed rows are checked.

### an operator command scans the files a skipped scan left as unscanned (#1353)

#### Added

- **`pnpm files:rescan --tenant <uuid> [--limit <n>]`.** A file stored while `SKIP_AV_SCAN` was true is `unscanned`, and a server that scans refuses it; a scan is queued only at upload, so nothing could scan it later. The command moves up to `--limit` (default 500, at most 5000) of the tenant's `unscanned` files to `pending` and queues a scan job for each; the worker does the scanning, and each ends `clean` or `quarantined`. It refuses while `SKIP_AV_SCAN` is true (the files are served anyway, and a queue with no scanner would turn them into `scan_failed`). A file whose job cannot be queued goes back to `unscanned`, never left `pending` with no job: the hourly cleanup deletes a `pending` file 24 hours after it last changed (it counted from the upload before, which would have deleted every old file the command queued; it now counts from `updated_at`). It refuses a tenant that is deactivated, trial-expired or missing, because the worker skips that tenant's scan jobs. It prints how many were queued and how many are left, and exits 1 if any could not be queued. The exit code comes from a function that returns it, with a test.

### granting a demo persona a role is limited to sandbox users, and the identity cleanup records who did it (#1339)

#### Changed

- **`demo:apply --grant-roles` (a rename and three checks).** The function is now `ensureSandboxUserRoles`. Before it asks Zitadel for anything it checks the tenant is a sandbox, and that the user belongs to that tenant's organisation; otherwise it grants nothing and says so. A user it cannot read counts as not belonging.
- **`pnpm identity:delete-org` needs `--operator <e-mail or handle>`.** The audit row used the operating-system user name, which says nothing on a shared host (`root`, `node`). A blank or over-long value is refused before Zitadel is called. If the organisation is deleted but its audit row cannot be written, the command prints the details to record by hand and exits 1; before, it logged and exited 0. The exit code comes from `run.ts`, which returns it, and a test pins it (a first version set `process.exitCode` and then called `process.exit(0)`, which overrides it). The operator is written to the audit row and the terminal, not to the application log. For organisations deleted before this change, check each one in Zitadel (`docs/client-onboarding.md` 10.6).
- **A refused grant no longer suggests the console.** `demo:apply --grant-roles` tells the operator to read the log, and not to grant by hand when the refusal was "not a sandbox" or "another organisation's user". A database error while reading the tenant now returns `false` like every other refusal instead of throwing.

### the worker says at start-up when ClamAV does not answer (#1340)

#### Changed

- **Start-up check.** With `SKIP_AV_SCAN` not set, the worker sends ClamAV one `PING` (3 s timeout) when it starts and logs a warning (naming `CLAMAV_HOST` and `CLAMAV_PORT`, not their values) if it does not answer `PONG`: every upload would fail its scan (5 tries over about 15 seconds, then `scan_failed`), and nothing scans it again, so it must be uploaded again once ClamAV is running. An existing `.env.local` from before the `av` profile hits exactly this. The check is not awaited and never throws, so it cannot hold up or break start-up; it does not run when scanning is skipped.

### a metric and an alert say when ClamAV goes down after start-up (#1356)

#### Added

- **`openwind_av_scan_total{outcome}`.** The av-scan worker counts every finished scan: `clean`, `quarantined`, or `failed` (counted once, when a job's fifth try is spent and the file is set to `scan_failed`). Each series exists from start-up at 0, so Prometheus sees the first failure as an increase. Not labelled by tenant (the tenant stays in the log line).
- **`AvScanFailing` alert** (`docker/observability/alert.rules.yml`, warning): fires when any scan ends `failed` in 10 minutes. The usual cause is ClamAV being down or unreachable; each failed file is refused and must be uploaded again once it runs. Covered by promtool tests (a failure raises it and it clears; clean and quarantined scans never do); run `pnpm test:alerts` after changing the rules (CI does not run it).
- Not added: a gauge that pings ClamAV on a timer. The counter catches an outage at the first failed upload, and the start-up check (#1355) catches one that is already there when the worker starts; a proactive ping would run in every process that serves metrics.

### the Analytics page takes its numbers from the Overview endpoint, and says past SLA where it meant it (#1341)

#### Changed

- **Analytics no longer counts in the browser.** It used to fetch every workflow's records (`/entities`, one page each, so exact only as far as the page it got) and the user list, and count them itself. It now reads `GET /dashboard/overview?days=7` for the KPIs, the per-workflow table, the state donut, today's creations and the last-week sparkline, the recent records and the needs-attention list, so its figures agree with the Overview page. It still reads `/workflows` (the cards' states and colours) and `/modules`.
- **"Overdue" on this page was past SLA.** The page's "N overdue" counted records in a state longer than the state's SLA (from `updatedAt`), and showed the length of a five-row list (so never more than 5). It now says **N past SLA**, from the endpoint's full count, with the time in state counted from the real entry into it. New label `analytics.kpiPastSla` (English text in all 11 locales).
- **The endpoint returns `recent`:** the 8 newest records in scope (id, title, workflow, state, UTC creation time, assignee and name), so the page needs no records or users fetch. A recent record now shows its state's label rather than the raw state name.

### the record page forgets referenced titles at sign-out, and the analytics role guard sees every route a privilege can take (#1311)

#### Fixed

- **Referenced record titles after sign-out (admin UI).** The record page keeps the titles of the records it points at (the hospital, the surgeon) in memory so it does not fetch them again. That memory now clears when the session ends, so the next person on a shared device is not shown a title, or a "no access" answer, that belonged to the last one.

#### Changed

- **Analytics role guard (tests).** The grant-set test now also asks Postgres what `analytics_user` can actually do, which covers a grant to `PUBLIC`, a grant to a role it is a member of, `EXECUTE` on a `SECURITY DEFINER` function, other schemas, default privileges and the role's attributes. No behaviour change.

### a file stored without an antivirus scan is `unscanned`, never `clean` (#1340)

#### Changed

- **`SKIP_AV_SCAN=true` no longer marks uploads `clean`.** They are stored as `unscanned` (migration 0180 widens the `files.scan_status` check). An unscanned file is downloaded and attached only while the setting is still true: on a server that scans, for example when a demo database is copied onto it, it is refused (`FILE_NOT_SCANNED`, 422 on the agent download; the partner download answers 404 as for any file that is not ready) instead of being served as if it had passed. A status the code does not know is refused too.
- **The UI says "Not scanned"** on the card and the chips for such a file (English text in all 11 locales, like the rest of that group), and no longer treats it as a failed scan. The attachment list now includes unscanned files so they can be labelled.
- **Existing rows are not changed.** A `clean` row from a past skipped upload cannot be told apart from a scanned one. On a database that came from a demo and now sits on a server that scans, scan them with `pnpm files:rescan --tenant <uuid>` (#1353), or delete them or upload them again. Never set them to `pending` by hand: no scan is queued, and the hourly cleanup deletes every `pending` file older than 24 hours.
- **Partner API:** an upload answered `clean` under `SKIP_AV_SCAN=true`; it now answers `unscanned`. The status enum in the OpenAPI document includes it.

### Zitadel is pinned to v4.20.6

#### Changed

- **Zitadel v4.15.1 to v4.20.6.** New installs use it. An existing install keeps its generated compose file and upgrades by changing the image tag (see `docs/local-setup.md`, "Upgrading Zitadel"); take a database backup first. Do not use v4.18.0. From v4.20.0, outbound TLS to a mail, identity-provider or webhook endpoint refuses certificate chains through the compromised eMudhra intermediate CAs.

### a child ticket cannot carry a line-items table under any value shape, and expectedRevs is capped (#1338)

#### Changed

- **Child create refuses a line-items table by field name.** `createChildRelation` checked the shape of each value (a list or null), so an object, string or number under a table's field name skipped the check. It now looks at the name, with one field-list query that also serves the created event (no extra query). The type's table is still not available to admins.
- **`expectedRevs` carries at most 50 fields.** `PATCH /entities/:id` answers 400 for more (the shared validator's answer for a schema failure), and the engine refuses it too (`TOO_MANY`, 422 for a direct caller), so a caller cannot send an unbounded map to be walked. One exported constant, `MAX_EXPECTED_REVS`, sets both.
- **Docs.** `.claude/context/workflow-engine.md` now says a field edit takes the same row lock as a transition, lists how each transition caller meets `TRANSITION_LOCKED`, and corrects the status (409 with `Retry-After: 5`, not 423). **Known gap, filed as #1347:** an automation's transition action that meets an open field edit is lost (the executor records it as a failed run and does not retry).

### adding fields to a platform entity type cannot exceed the limit, and platform fields say they cannot be changed (#1311)

#### Fixed

- **200-field limit on a platform entity type.** Two requests adding a field at the same moment to a platform type (one defined by a module) could both pass the check and take the type over 200. The check now serialises per tenant and type with an advisory lock, because a row lock on a platform type took nothing for a tenant.
- **Deleting or editing a platform field.** A tenant cannot change a field defined by a module (the row security policy has always blocked it), but the delete answered success while deleting nothing and the edit answered "not found". Both now answer `422 SYSTEM_FIELD_IMMUTABLE` with a message that says it is a platform field.

### an automation's transition is retried when a field edit holds the record, instead of being lost (#1347)

#### Fixed

- **A locked transition in an automation is retried.** Saving a record's fields locks its row for the length of the save, and a transition on the same record fails at once (`TRANSITION_LOCKED`) if it meets that lock. For an API caller that is a 409 with `Retry-After`, but an automation's `transition` action had no retry: the executor recorded the run as failed and the transition was lost. The action now retries up to 3 times, 0.2, 0.4 and 0.8 s apart, each try in its own savepoint (the failed lock would otherwise abort the rule's transaction). The pauses keep the rule's transaction open for at most 1.4 s.
- **A lock collision is not a circuit-breaker failure.** If the lock is still held after the last retry the run is recorded as failed, as before, but it is no longer counted: five of them used to pause the tenant's transition actions for up to 5 minutes. Every other failure is counted as before.

### two migration runs at once no longer collide, and new migrations must declare their locks (#1311)

#### Fixed

- **Starting two migration runs together (operators).** The compose `migrate` service and `bootstrap` can both start on a fresh setup. Without coordination one of them failed half way ("schema drizzle already exists", exit 1). `run-migrations.ts` now takes a session advisory lock first; the second run logs that it is waiting, then finds nothing pending and exits 0. It gives up after ten minutes (`MIGRATION_LOCK_TIMEOUT_SECONDS` changes that, for a long backfill) with a message saying how to find the holder. The runner refuses a PgBouncer URL (port 6432), because a session lock cannot be held through a transaction pooler: set `MIGRATION_DATABASE_URL` to Postgres directly; and if the lock cannot be released the run exits 1 and says so, instead of leaving a lock that would make every later run wait.

#### Changed

- **Migration rule (developers).** A migration that takes a strong lock on a large table (a constraint or column-type change, an index, a `DROP INDEX`) must set `lock_timeout` and say in a `-- Locking:` comment what is locked and for how long. A test enforces it for every migration after 0176 and is shown to flag the two that caused trouble (0172, 0173).

### the Overview endpoint is the one definition of open, overdue and past SLA (#1341)

#### Added

- **`GET /dashboard/overview` returns three more things.** `kpis.pastSla`: open records whose time in their state exceeds the state's `sla_hours`. `byWorkflow`: total, open, closed, overdue and past-SLA counts for every workflow of the tenant, active or not. `needsAttention`: the five open records furthest past their state's SLA, with title, workflow, state and hours past. Past SLA counts the hours from the latest transition into the current state, not from `updatedAt` or creation, and is a separate metric from overdue (the due date). Only a real transition (from-state different from to-state) restarts the clock: a comment, tag, severity change, attachment, file download or field edit does not, so a breached ticket does not drop out of the figures when someone comments on it. `byWorkflow` holds at most 200 workflows; the headline `kpis.pastSla` always counts every record.
- **`docs/specs/metric-definitions.md`** defines open, closed, overdue, past SLA, created, resolved and the rest once, and names the surfaces that must agree. The Analytics page, which still counts in the browser, moves onto this endpoint next (owner decision on #1341).
- Note: the needs-attention titles are read straight from `subject`, `title` or `name` in SQL, so they are not redacted by field sensitivity; the endpoint is for admins and agents, who can read these records anyway.

### reporting can no longer read the free text of workflow comments (#1311)

#### Changed

- **`workflow_events.comment` withdrawn from the reporting role (migration 0178).** The text a person types on a transition or a ticket can name people or hold anything, and it cannot be masked the way a field tagged `pii` is. Migration 0118 kept it granted because the Superset datasets read it; none does now, so the only effect of the grant was that anyone with SQL access in Superset could read every comment in their tenant. Dashboards are unaffected (they read `event_type`). A report on comment text needs a deliberate grant.

### a skipped antivirus scan is announced at startup, and a prospect-facing demo server is told to scan (#1340)

#### Changed

- **Startup warning.** The API and the worker log a warning when `SKIP_AV_SCAN=true`: every upload is marked clean without being scanned, which is right for a laptop or a presenter-only demo and wrong for a server that prospects or customers sign in to. The production guard does not cover a demo server run from the development compose file, so this was silent before.
- **Docs.** `docs/identity-options.md`, `docs/deployment-hardening.md` and `docs/local-setup.md` now say a demo server open to prospects runs ClamAV (`--profile av`, `SKIP_AV_SCAN=false`, about 1.5 GB more RAM) and only a laptop or presenter-only demo skips it. Not in this change: a distinct stored status for a skipped scan (`unscanned`), tracked on #1340.

### API key expiry notices reach someone who can act, and the banner sees every expiring key (#1311)

#### Fixed

- **Key expiry notice recipient.** The in-app and e-mail notice 14 and 3 days before a key expires went to the key's creator even if they had left the tenant or lost the admin role, so nobody who could rotate the key was told. It now goes to the creator while they are still an admin, and otherwise to the tenant's current admins (at most ten). When the admin list cannot be read, it goes to the creator, as before.
- **Expiry banner.** The admin banner read the first page of keys (100, newest first) and filtered in the browser, so a tenant with many keys could miss the ones that expire first. `GET /api-keys` takes `expiringWithinDays` (1 to 365): the keys that expire within that window, soonest first, leaving out revoked and expired keys and keys whose replacement is live. The banner uses it, and its colours now come from the shared warning style.

### superset keeps one account per person and applies only a verified email (#1222, #1224)

#### Fixed

- **Superset: a person whose login name changes in Zitadel keeps their account.** The account is now found by the Zitadel subject it already carries, and its username follows the new login name, instead of a second account being created and the first left with the old name, email and saved work. A login name held by an account that belongs to a different subject is refused rather than handed that person's account; the same login name in two organisations is the usual cause (#1303 tracks making usernames unique). An account duplicated before this fix is not merged: sign-in picks the account named like the login, else the latest, and logs the ids; the runbook says how to remove the old one. An account that has not signed in since #799 is adopted by a login with the same name only when every role on it is one the sign-in hands out, so the bootstrap `admin` is never taken over.
- **Superset: an unverified email is not applied.** The email claim is used, at account creation and at the sign-in refresh, only when Zitadel reports it verified. Otherwise a new account gets Flask-AppBuilder's placeholder address and an existing account keeps the email it has.

### notes and checks from the reviews of the Zitadel, retention and Superset changes (#1342)

#### Changed

- **Tested versions.** The sandbox role grant (#1327) and the identity cleanup after a purge (#1328) were tested against Zitadel **v4.20.6 only**. On another version, check the v2 user and authorization calls first.
- **Superset saved queries (after #1325).** Reporting can no longer read `workflow_events.comment`. A saved Superset query that selects it will now fail. To find them, run in Superset's metadata database: `SELECT id, label FROM saved_query WHERE sql ILIKE '%comment%';` (the table name is Flask-AppBuilder's; check it on your version).
- **Docs.** Backup and restore commands for Zitadel's database and a one-line eMudhra chain check (`docs/local-setup.md`); a query listing Superset accounts that have no `owsub:` role (`docs/runbooks/superset-erasure.md`); the breach runbook names the incident commander by role, with the name and number kept in a private contact sheet; the authNexus token-verification finding is marked as inferred.
- **Code.** A comment at the automation-executions retention sweep says when to revisit it (a replay path that does not go through `dead_letter_events`); the claims type in `@platform/auth` is keyed by the claim-name constants so they cannot drift; a test fails if the UI's `ROLES_CLAIM` differs from the auth package's.

### a demo pack and the admin routes bound teams, services and schedule rules by the same schemas (#1300)

#### Changed

- **Shared field schemas.** The limits on a team, a service, an on-call window's label and a schedule rule's name, description, cron and timezone now live in `@platform/teams` and `@platform/scheduler`, and the admin routes and the demo-pack apply both use them. Before, the worker kept its own copy: a pack could carry a name with surrounding spaces that the route would have trimmed. No change for API callers.
- **Contract test.** `apps/worker/src/demo-pack/route-contract.test.ts` pins that a value the pack loader accepts is the value the route schema accepts, and comes out the same, over the edge cases (padded, empty, 200 and 201 characters, descriptions).

### partner responses state when the API key expires (X-API-Key-Expires-At, ADR-012 OQ-1)

#### Added

- A request authenticated with an API key now gets an `X-API-Key-Expires-At` response header (ISO 8601 UTC, for example `2027-03-01T10:20:30.000Z`) when the key has an expiry, so a partner integration can see how long it has left and warn its own operators. A key with no expiry gets no header. It is set only after every check has passed and the request is about to run, so an unknown, revoked or expired key, a suspended tenant, an IP block or a rate limit never returns it, and it cannot be used to probe a key. Migration 0176 makes the key lookup function return `expires_at`; the middleware reads the function's whole row and uses `expires_at` only when it is there, so the code and the migration can ship in either order (before the migration runs, there is simply no header).

### demo packs: load a believable, populated demo into a sandbox tenant

#### Added

- `pnpm demo:validate`, `demo:apply` and `demo:verify` (`apps/worker/src/demo-pack/`). A demo pack is a directory of config SQL, a JSON data plan and personas that turns a **sandbox** tenant into a populated demo for one vertical, dated into the past so dashboards read as lived-in. `validate` checks schema, references and content with no database; `apply` creates the pack's records through the engine in one tenant transaction (idempotent for teams, services, on-call windows, schedule rules and automation rules, which are matched by name; refuses a tenant that already holds the pack's records unless run with `--wipe`); `verify` replays the pack's demo path as each persona's role and rolls it back.
- Guardrails: only a sandbox tenant is accepted; the loader refuses symbolic links, oversized files and path traversal; a content lint refuses e-mail addresses, phone-looking numbers and hard-coded UUIDs in config SQL; pack config SQL is trusted code, and the lint that refuses role or session changes, schema changes, grants and file copies is a mistake-catcher; apply also rolls the config SQL back if it left the tenant setting or the role changed, and re-checks inside the write transaction that the tenant is still a sandbox; a `webhook` action is refused.
- `DEMO_PACKS_DIR` (default `demo-packs`, gitignored). Packs themselves are not in this repository.

### `demo:apply --grant-roles` actually grants the role to a sandbox account (#1301)

#### Fixed

- **`--grant-roles` reported success without granting.** A sandbox account already holds the `user` role, and Zitadel answers a second authorization for the same user, project and organisation with 409 `already_exists` and adds nothing, even for a different role. The command treated that as done and printed "granted agent", so a persona never became an agent. A new `ensureUserRoles` reads the account's existing authorization and adds the missing role to it, keeping the roles it holds; running it twice changes nothing. Provisioning of fresh sandbox accounts is unchanged.

### record detail shows names, line breaks and money properly, and phone touch targets are 44px

#### Fixed

- **Record detail (admin UI):** a reference field (for example a hospital or a surgeon) now shows the record's name instead of its raw id, looked up once per id per page session, with the id kept as a tooltip. Long text keeps the line breaks the user typed. A currency amount reads in the viewer's locale with grouped digits and the symbol (₹46,600, not "INR 46600"); an unknown currency code falls back to the plain form.
- **History tab:** a record whose first recorded step is dated more than an hour after the record itself (which only happens for sample data that was dated into the past) now shows a plain notice that the steps' times may not match the dates above. Real records never show it.
- **Phone:** on touch screens up to phone width, the controls on the request path (header, request list and board toolbar, create form, request detail) get at least a 44px hit area; the small avatar and refresh icons keep their drawn size and only their tappable area grows. Mouse and desktop layouts are unchanged.

### an entity type holds at most 200 fields (#1250)

#### Changed

- Adding a field to an entity type that already has 200 fields is refused with `409 FIELD_LIMIT_EXCEEDED` and a message naming the limit. Every field adds validation work to every write and read of the type's records; a measurement found the cost linear at about 0.01 ms per field, and the most any shipped module type has is about 7. A type that already has more keeps working and can still delete fields, and two adds at the same moment cannot both pass the count (ADR-003 EV-04).

### a tenant purge says its Zitadel organisation is still there, and an operator command deletes it (#1265)

#### Added

- **Migration 0179: `tenants.identity_cleanup_at`.** The purged tombstone keeps `zitadel_org_id`, so the id alone could not say whether the organisation was still there. The column records when it was deleted; only `tenant_lifecycle_role` can write it.
- **Purge result.** The `purge.completed` audit row now carries `identityCleanup`: `{ outstanding: true, zitadelOrgId, actionBy: "operator" }`, or `{ outstanding: false }`. The worker logs a warning with the organisation id. The purge itself still does not call Zitadel (owner decision on #1265: an operator deletes it, no automatic deletion).
- **`pnpm identity:outstanding`** lists purged tenants whose organisation is still there. **`pnpm identity:delete-org --tenant <uuid> --org <org id>`** deletes it: refused unless the tenant is purged, has an organisation not yet deleted, and the typed organisation id equals the stored one; Zitadel must accept the delete before anything is recorded; an audit row names the operator.

#### Changed

- The sandbox delete worker records `identity_cleanup_at` when it deletes the sandbox's organisation, so a deleted sandbox with its organisation gone is not listed as outstanding.

### an API key's creator is told before it expires (#1254)

#### Added

- The person who created an API key now gets an in-app notification and an e-mail at 14 days and again at 3 days before the key expires, so a partner integration does not stop without warning. A key that is revoked, already expired, or already replaced by a live successor is skipped, and a threshold is never sent twice. A key with no recorded creator (minted before creators were stored) cannot be notified. Tenant admins also see a dashboard banner for keys expiring within 14 days (#1284). Migration 0175 adds `api_keys.expiry_notice_days` and the `api_key.expiring` notification type.

### edits to a workflow or entity type definition are audited (#1248)

#### Added

- Adding, changing, renaming and removing a workflow state, changing a state's SLA hours, adding and removing a transition, and adding, changing and removing an entity field now each write an entry to the admin audit log (`workflow.state_added`, `workflow.state_updated`, `workflow.state_removed`, `workflow.sla_hours_updated`, `workflow.transition_added`, `workflow.transition_removed`, `entity_field.added`, `entity_field.updated`, `entity_field.removed`). Each entry has who did it, the object, and the old and new definition values, never record data; one canvas save writes one entry per kind of change, and an edit that changes nothing writes none. With definitions edited in place and not versioned, this is how to answer "which rules were in force on a given date" (ADR-028 Decision 3). Migration 0175 extends the audit action check.

### a Superset account is named after the Zitadel subject, so the same login name in two organisations cannot collide (#1303)

#### Changed

- **Superset username = Zitadel subject (Stage 2).** A login name is unique per Zitadel organisation, not across them; keying the Superset account on it meant a person in organisation B called `admin` was refused (#1222) while organisation A's `admin` held the name. The username is now the opaque subject, so two such people have different accounts. Superset no longer holds a login name as an identifier; a new account's placeholder email is `<subject>@email.notfound`. Superset's user list shows opaque ids next to the real first and last names, and the top-right label shows the name.
- **Existing accounts** are found by their `owsub:` marker and renamed to the subject at their next sign-in; nothing is lost. An account with no marker (not signed in since #799) is no longer matched to its owner: a new account is created and the old one is left to delete by hand. Stage 2 has not been on for any organisation, so none is expected. See `docs/runbooks/superset-erasure.md`.
- **Doc correction.** The client onboarding page said the Superset audit actor is the login name; it is the subject (`audit_actor`), as before.

### the bootstrap image's tooling is pinned (#1279, ADR-023 OQ-8)

#### Changed

- `Dockerfile.bootstrap`, the image that creates secrets and seeds the database, no longer installs `pnpm`, `tsx` and `turbo` with an unpinned `npm install -g`, and no longer runs `pnpm install --no-frozen-lockfile`. pnpm now comes from the `packageManager` field in `package.json` through corepack (with its hash), every other tool is the version in `pnpm-lock.yaml` (`tsx` resolves from the workspace's `node_modules/.bin`, so the production override's bare `tsx` still works), and the install is `--frozen-lockfile`. A rebuild can no longer pick up different tool versions. A test in `packages/openbao-deploy` fails if the file goes back to an unpinned global install or a non-frozen install.

### an entity field that a rule, workflow step or formula uses can no longer be deleted (#1247)

#### Changed

- `DELETE /entity-types/:id/fields/:fieldId` now answers `409 FIELD_IN_USE` while an automation rule (condition or action), a workflow transition (condition or required field) or a formula field names the field. The message and a `references` list name what to fix. Before, the field was deleted and the rule, step or formula silently stopped working. A rule or workflow that belongs to a different entity type does not block the delete. Fields nothing uses delete as before (ADR-028 Decision 2, ADR-003 EV-02).

### the line-items row editor and read-only table exist as components, not yet in any form (#1259)

#### Added

- **`LineItemsEditor` and `LineItemsView` (admin UI).** The editor adds, edits, deletes and reorders rows; computed columns are shown, never typed, and a retired column is hidden; totals come from the same `@platform/line-items` code the API uses, so what is shown while editing is what the server returns after saving; errors point at the row and column. Rows are cards of labelled inputs that wrap to the width available (no sideways scroll, 44px controls). The read-only view shows the computed cells and totals, and a plain hint when a stored amount differs from the total it was filled from. All strings are in the 11 locales. Nothing renders them yet: the forms, the record page and the field builder come with the server side (#1321), and the type is still switched off.

### Superset account name and email follow Zitadel at login (#1075, #728 T15)

#### Fixed

- A Superset account's first name, last name and email are now refreshed from the Zitadel claims at every login, not only when the account is first created, so a correction made in Zitadel reaches Superset (right to correction, `docs/specs/superset-gdpr-erasure.md` F8, R9). A missing or empty claim is never applied, so a token without a name or email cannot blank the field. Email is unique in Superset: if another account already holds the new address, the old one is kept and the clash is logged by account id only, and the login still succeeds.

### hardening guide: the worker-to-Superset link (#1231)

#### Changed

- `docs/deployment-hardening.md` says `SUPERSET_INTERNAL_URL` (plain http by default) carries the Superset service-account password and the answers the erasure sweep relies on, so it must stay on a private network or be https, and the go-live checklist has a line for it.

### ClamAV is optional for local dev and demos, and required for stage and production

#### Changed

- **ClamAV is off in the local stack.** It moves behind the `av` Compose profile and `.env.example` sets `SKIP_AV_SCAN=true`, so dev, demos and presentations do not start the scanner (about 1.5 GB of RAM) and uploads are marked clean. `docker compose --profile av up -d` with `SKIP_AV_SCAN=false` scans locally. **An existing `.env.local` needs `SKIP_AV_SCAN=true`** (or the `av` profile), otherwise uploads stay `pending`.
- **Stage and production still scan, with a check for it.** `docker-compose.prod.yml` takes ClamAV off the profile, `pnpm --filter @platform/openbao-deploy check:prod-compose` now fails if ClamAV is not part of the production stack, and the application already refuses to start in production with `SKIP_AV_SCAN=true`. Stage is run like production (`NODE_ENV=production`), so it is covered.

### next-fires `local` is in the rule's timezone, and the preview shows it there (#1227)

#### Fixed

- `GET /admin/schedule-rules/:id/next-fires` returned the UTC instant in `local` for every rule. `local` is now an ISO-8601 string in the rule's IANA timezone with that zone's offset (`2026-11-01T12:00:00.000-05:00`), for the stored next fire and for the computed ones, and the offset changes across a daylight-saving change.
- The schedule rule detail page showed each upcoming fire in the browser's timezone and then labelled it with the rule's timezone, so an admin outside that zone read their own clock time under the rule's zone name. It now shows each fire in the rule's timezone.

### the below-floor rule listing moves out of @platform/scheduler (#1208, item 1)

#### Changed

- `rules:below-floor` is now a root script (`pnpm rules:below-floor [--floor N]`) running `scripts/list-rules-below-floor.ts`. It no longer lives in `@platform/scheduler`, which drops its direct `postgres` dependency and no longer carries a cross-tenant read path (`SET LOCAL ROLE schedule_sweeper`) that goes around `@platform/db`. Behaviour and output are unchanged, except that the query now runs in a read-only transaction, so the borrowed `schedule_sweeper` role (which can UPDATE `schedule_rules`) cannot write through it. The scheduler needs a build first (`pnpm --filter @platform/scheduler build`), and the runbook says so.

### one place reads the identity provider's roles and organisation claims

#### Changed

- **Claim reads centralised.** The API's token code (`packages/auth`) and the admin UI each had the Zitadel role claim parsed by hand, 3 times in the API and 14 in the UI, and the organisation claim read in three. They now go through `roleKeysFromClaims` and `orgIdFromClaims` (`packages/auth/src/claims.ts`) and `rolesFromProfile` (`apps/admin-ui/src/lib/identity-claims.ts`), which hold the claim names. No behaviour change for a well-formed token; a roles claim that is not an object now reads as no roles, where a string or array used to yield its keys. This is the first step toward running against another OIDC provider (`docs/specs/identity-provider-requirements.md`).

### the Superset "not owed" close asks Superset itself, not Redis (#1231)

#### Changed

- The reconcile sweep no longer closes erasure requests as `not_owed` on the strength of the stored self-check alone. That value lives in Redis unsigned, so anyone who could write the key could have made the sweep close requests and clear the user ids they held. The sweep now asks Superset directly (`confirmStage2Off`: status route reports Stage 2 off and erasure available, and the smoke erase is a no-op) and closes only when that answer agrees; if Superset cannot confirm, it closes nothing and logs a warning. The close uses the time of that live check. No new secret or config.
- The probe helpers (`fetchStatus`, `smokeErase`, `compareEnablement`) moved from `superset-erasure-selfcheck.ts` to `superset-selfcheck-probe.ts`, so the sweep can use them without starting the self-check's worker. The self-check job behaves as before.

#### Notes

- The API and the tenant purge still read the stored check to pick their erasure mode; only the destructive close was moved off it.

### drop the unused breached-marker index on admin_audit_log (#1232)

#### Removed

- Migration 0173 drops `admin_audit_log_superset_breached_idx`, the partial index on `action = 'superset_erasure.breached'` that migration 0169 added for the old reconcile sweep. Since #1217 the sweep reads `superset_erasure_requests` and only writes the breached row, so it no longer reads this index. `DROP INDEX IF EXISTS`, so a database where it was already dropped by hand is unaffected. The rollback statement is in the migration's comment.

#### Notes

- `admin_audit_log_erasure_source_idx` (also from 0169) is kept on purpose. The sweep no longer reads it either, but `GET /admin/audit` does when an admin filters by `action=deleted` and `resourceType=user` or by `purge.completed`: on a 2M-row table with one 1.5M-row tenant that query takes 0.013 ms with the index and 99 ms without, while the index is 80 kB and adds about 0.5% to a 1M-row insert. Dropping it as well is a one-line follow-up if the owners prefer.

### a staff Overview page with tiles and charts, counted on the server

#### Added

- **Overview (admin UI, `/overview`).** For admins and agents: open and overdue counts, created and resolved this period against the previous one, average time to resolve, and charts of created and resolved per day, records by state, open by severity, open by age and open work by person. Period (7, 14, 30 or 90 days) and workflow filters; reflows to one column on a phone; every string in the 11 locales. It works for every module because it reads workflow states. The charts use Recharts, loaded only with this page.
- **`GET /dashboard/overview`.** The numbers behind it, computed in SQL for the caller's tenant; a customer gets 403. The older Analytics page, which counts in the browser, is unchanged.

[spec](docs/specs/overview-dashboard.md)

### schedule_executions size gauges, alerts, runbook and dashboard panels (#1205)

#### Added

- `openwind_schedule_executions_bytes` and `openwind_schedule_executions_rows`, the size of the `schedule_executions` table with its indexes and the planner estimate of its rows, and `openwind_schedule_executions_measured_timestamp_seconds`, when the worker last measured them. The worker measures hourly (and once at start) from the catalog, with no table read and no new grant, and the API and the worker both expose the values from the Redis report (`ops:schedule-executions-size:report`, kept 6 hours). The rows are absent until Postgres has analyzed the table.
- The alerts `ScheduleExecutionsRowsHigh` and `ScheduleExecutionsSizeHigh` (warning), one per limit of the ADR-017 addendum of 2026-11-30 that keeps the table unswept: 50 million rows and 10 GiB, each over its limit for an hour. `ScheduleExecutionsSizeNotMeasured` (warning) when the newest measurement is more than 3 hours old or none has been exposed for 12, because a running API keeps its last value and a stopped check would otherwise look like a table that has stopped growing.
- The runbook `docs/runbooks/schedule-executions-size.md`, linked from the alerts: what crossing a limit means (a decision for the ADR's owner, with no supported manual delete) and how to find out why the measurement stopped.
- Two panels on the OpenWind Platform dashboard, rows and size, each with its limit drawn as a line.

#### Changed

- A scrape that cannot read the stored measurement (Redis down, or a corrupt report) now logs a warning, at most once every 10 minutes, instead of failing silently. A table that is missing from the catalog is logged and skipped rather than failing the hourly job.

### Schedule rules: next-fires preview applies the minimum interval (#1207)

#### Fixed

- `GET /admin/schedule-rules/:id/next-fires` now thins the listed fires to `SCHEDULE_MIN_INTERVAL_MINUTES`, as the tick does, so a rule set below the floor no longer shows fires that will not happen. For an active rule the first entry is its stored next fire and the rest are phased from it; a paused rule is listed from now. `getNextFires` in `@platform/scheduler` takes an optional `minIntervalMinutes` (default 1, the old output) and an optional stored next fire.
- `PATCH /admin/schedule-rules/:id` on an archived rule that is given a status now answers `archived_terminal` (409) before it checks `cronExpr` against the floor (422).

### Schedule minimum interval: quieter warning, paused rules labelled (#1208, items 2 to 4)

#### Changed

- The tick's "held a rule to the minimum fire interval" warning is logged once per rule (and per cron expression) per worker process, not on every thinned fire. `openwind_schedule_fires_thinned_total` still counts every one.
- `pnpm --filter @platform/scheduler rules:below-floor` prints each rule's status (`active` or `paused`) as a last column, so a paused rule is not mistaken for one that is firing.
- The comment on `openwind_schedule_fires_thinned_total` says `floor_minutes` must stay config-derived, never per tenant.

### the Superset erasure sweep reads the requests table, and nothing holds an erased person's id unseen (#1212 part 2, #1217)

#### Changed

- The reconcile sweep reads `superset_erasure_requests` instead of `admin_audit_log`, with **no 90-day look-back**: an erasure that stays open past day 90 keeps being listed, aged, alerted and retried until it completes. This corrects the earlier claims (#1203 and its runbook text) that a breach marker kept an erasure visible beyond 90 days: the marker was itself an audit row that the retention sweep deleted.
- The 30-day breach sets `breached_at` on the request and still writes the `superset_erasure.breached` audit row, once, in one transaction.
- The sweep now reads and publishes the snapshot in every mode. Before, outside mode `full` it published nothing, so a request opened while Superset's state was unverified was never aged and the 7-day and 25-day alerts could not fire for an id that was being held. Only the actions differ by mode: re-queue in `full`, the close below in a verified `cache-only`; the operator's `SUPERSET_DEPLOYMENT=off` re-queues and closes nothing, and no longer clears the last-sweep time (the sweep runs, so the stalled-monitor alert always means a fault).

#### Added

- The confirmed-off close: when Superset itself reports Stage 2 off in a fresh, `ok` self-check (this service in `cache-only`), the sweep closes the **open** requests that were **opened while Superset's state was unverified** and made at least 5 minutes before the check, clears the user ids they hold, and writes a `superset_erasure.not_owed` audit row for each (the subject hash, never the id; migration 0172). Counted as `openwind_superset_erasure_total{outcome="not_owed"}`. It never closes a request opened in mode `full`, a failed one, a backfilled one, or anything under `SUPERSET_DEPLOYMENT=off`: Superset's `stage2` is a present-tense config switch (`bool(SUPERSET_OAUTH_CLIENT_ID)`) that says nothing about accounts that already exist, so closing those on a config fault would have destroyed real erasure debts. Found in the security review of this change.
- `superset_erasure_requests.opened_unverified` (migration 0172), set by the user erase route and the tenant purge. One ask in mode `full`, a failed request being asked for again, and a sweep in mode `full` (which re-queues against Superset) each clear it for good, so a later "Stage 2 is off" cannot close a request that is being retried.
- An operator abandon statement in `docs/runbooks/superset-erasure.md`, with a required reason and operator in the request's summary, covered by a test that runs the statement from the runbook.
- `listOwedSupersetErasureRequests` and `markSupersetErasureRequestsBreached` in `@platform/db`.

#### Removed

- `MONITOR_WINDOW_DAYS`, the audit-sibling SQL of the sweep, and `clearSupersetSweptAt` (`@platform/redis`).

#### Notes

- Ends the release hold in #1217: with this change an erased person's id no longer stays in an open request without a bound that someone sees.
- Migration 0169's two partial indexes on `admin_audit_log` are no longer read by the sweep; a later migration can drop them.

### Superset erasure Stage 2 gate closeout & spec reconciliation (#728)

#### Added

- Added unit tests in `apps/worker/src/superset-erasure.test.ts` covering HTTP `403 Forbidden` (retryable without entering the 429 delay path) and `AbortSignal` `TimeoutError` (without leaking service-account credentials) (#728, T23).
- Added the ADR-019 Stage 2 gate sign-off record at `docs/tracker/superset-stage2-signoff.md` linking verified repository/CI evidence for Criteria 1–16 and 18, and tracking remaining human/ops sign-off items (Criteria 17, 19, 20/#639, 21, 22) plus the `OQ-3` resolution text (#728).

#### Documentation

- Reconciled `docs/specs/superset-standalone-with-zitadel.md`, `docs/specs/superset-embedded-dashboarding.md`, `docs/specs/superset-gdpr-erasure.md`, and `docs/specs/superset-gdpr-erasure-tasks.md` with landed Stage 2 isolation, masking-exclusion, backup-exclusion (D5), and erasure PRs (#728).

### Superset erasure requests: a durable record of what Superset still owes (#1212, part 1 of 2)

#### Added

- Table `superset_erasure_requests` (migration 0170, row-level security, `app_user` can read and insert, and update only the columns a request's life changes, but not delete). A request is written when Superset owes an erasure and kept until Superset has finished, so an erasure that stays open past the 90-day audit retention is no longer lost from the record. A completed request holds counts only: a database CHECK forbids a user id on it. One request is owed per person or tenant at a time (partial unique index).
- The API writes a request in the same transaction as the `deleted` audit row when an admin erases a member and Superset could hold their data; the tenant purge writes one in the same transaction as `purge.completed`. Nothing is written when Superset is off, confirmed Stage 2 off, or the person was not a member.
- The Superset erasure worker closes the requests a finished job covers in the same transaction as `superset_erasure.completed` (a tenant job also closes the tenant's user requests), only those made before Superset finished, and marks a request failed with the `superset_erasure.failed` row (it never creates one: a closed request holds no identifier, so a late failure of a duplicate job could not tell that the debt was paid). A request asked for again while still owed keeps its first `requested_at` (the 30-day clock does not restart) and gets `renewed_at`, so the job already running cannot close an erasure it did not cover. The job now records when Superset finished (`erasedAt`) so a retry closes the right set.
- Migration 0171 opens a request for every erasure the audit log shows as unfinished, on deployments that have used Superset.
- `supersetErasureOwed` in `@platform/redis`, the one rule for when a request is owed.

#### Notes

- The reconcile sweep, the gauges and the alerts still read the audit log in this release; part 2 switches them to the table. The 90-day audit retention is unchanged.

### Superset erasure monitor: per-tenant counts, a stalled-monitor alert, callback logging (#1195 G-N5, S-N1, S-N2)

#### Added

- `openwind_superset_erasure_last_sweep_timestamp_seconds`, the Unix time at which the reconcile sweep last published a snapshot, and the alert `SupersetErasureMonitorStalled` (warning) when it is more than 30 minutes old. A stopped sweep used to leave the age gauges frozen, so an erasure at day 6 stayed at day 6 and the 7-day alert never fired. Setting `SUPERSET_DEPLOYMENT=off` on purpose clears the time, so a retired Superset does not alert; a deployment that never published has no series.
- The Redis snapshot now carries a count per tenant (`ops:superset-erasure:unreconciled-tenant-counts`) and the sweep time (`ops:superset-erasure:swept-at`, kept 30 days). `writeSupersetUnreconciled` takes the per-tenant counts as a third argument.

#### Changed

- A tenant whose sweep fails now carries its own previous count instead of a global floor. Before, `SupersetErasureUnreconciled` could never go down while any tenant kept failing, so completions in healthy tenants were never reflected. A snapshot written before the per-tenant counts existed falls back to its carried entries for one round.

#### Fixed

- The Superset gauge callbacks (config mismatch, unreconciled count, oldest-open age, last sweep) log a failure at debug instead of swallowing it. A scrape still never fails on a Redis error.

### rate limiting on Superset erasure endpoints (#1081)

#### Added

- Added per-caller sliding-window rate limiting on Superset erasure endpoints (`/openwind/erasure/{user,tenant,cache}`) in `docker/superset/superset_config.py` (default 10 requests per minute, configured via `SUPERSET_ERASURE_RATE_LIMIT` and `SUPERSET_ERASURE_RATE_WINDOW_SECONDS`), bounding operational load on Superset and its metadata database and fulfilling ADR-019 Stage 2 Criterion 18 (#1081).
- Implemented Redis sorted set rate tracking under `rl:erasure:<caller_id>` using an atomic Lua script for eviction, counting, and conditional `ZADD`, isolated from Superset's `superset_*` cache prefixes (#1081).
- Added fail-open error handling for Redis connection timeouts/errors omitting unverified quota headers, with warning logging throttled to at most once per minute (#1081).
- Added RFC 6585 `Retry-After` header on HTTP 429 rejections along with standard convention headers `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset` on verified responses (#1081).
- Added BullMQ client limiter (`max: 8, duration: 60_000`) on `superset-erasure` worker to pace job execution below the server rate limit across worker replicas (#1081).
- Added bounded 429 delay handling in `superset-erasure` worker using `job.moveToDelayed` and BullMQ `DelayedError` (tracking `rateLimitedCount` with fallthrough after 60 delays, persisting running partial totals after each intermediate `more: true` call and across delays/failures, and capping `Retry-After` at 300s) (#1081).
- Added telemetry metric outcome `superset_erasure_total{outcome="rate_limited"}` and warning alert `SupersetErasureRateLimited` for sustained HTTP 429 throttling (#1081).

### Superset erasure: record a missed 30-day target, keep it visible, index the sweep (#1195 G-N4, S-N3)

#### Added

- A new audit action, `superset_erasure.breached` (migration `0168`), written once, as the system, when a Superset erasure is still open 30 days after the user `deleted` or tenant `purge.completed` row that owed it (GDPR Article 17). It is the durable record that the target was missed. The sweep counts `openwind_superset_erasure_total{outcome="breached"}`, which raises the new critical alert `SupersetErasureBreached` (once per breach, for an hour).

#### Changed

- An erasure with a breach marker and no completed record stays in the sweep, listed and retried (unless terminally failed), past the 90-day window, so `SupersetErasurePending25d` no longer resolves at day 90. Erasures without a marker still leave the sweep at day 90. The first sweep after this ships marks every erasure already between 30 and 90 days open; one already older than 90 days has no marker and is not picked up.
- Migration `0169` adds two partial indexes on `admin_audit_log` for the sweep, holding only the rows it reads. With 1M `user`-typed audit rows the sweep's query fell back to a parallel seq scan and took 1214 ms per tenant per 5-minute sweep; with the index it takes 2.5 ms (index size 32 kB). Like `0167`, they are plain `CREATE INDEX`: they block writes to `admin_audit_log` for one table scan each; on a large deployment create them first with `CREATE INDEX CONCURRENTLY IF NOT EXISTS` (the same names and definitions are in the migration) and the migration becomes a no-op.

### minimum fire interval for schedule rules (#1044, ADR-017 Decision A2)

#### Added

- `SCHEDULE_MIN_INTERVAL_MINUTES` (default 60, 1 to 1380): the closest two scheduled fires of one schedule rule may be. Each fire creates a ticket, which costs far more than its execution-log row, so a rule that fired every minute (about 525,600 tickets a year) is now refused.

#### Changed

- `POST /admin/schedule-rules`, and `PATCH` when `cronExpr` changes, answer `422` on `cronExpr` when the closest fires in a sample (the next 200 fires or 400 days) are nearer than the floor, for example `* * * * *`, `*/15 * * * *` or `0,5 * * * *`. The message names the closest gap and the minimum. A `PATCH` that leaves `cronExpr` alone is not blocked.
- The scheduler tick thins every rule to the floor, whatever its expression: the next fire is computed from `max(tick time, scheduled slot + floor - 1 ms)`, and a catch-up window thins missed fires the same way. Rules that already fire more often than the floor keep running, at the floor, and are not paused or failed. A floor of 1 minute behaves as before.
- **Thinning is never silent.** Whenever the floor holds a rule back, the tick logs a warning with `tenantId`, `ruleId` and how long it held the rule back (`heldMinutes`; a catch-up warning gives `thinnedSteps`), and counts `openwind_schedule_fires_thinned_total` with the `floor_minutes` in force as an attribute (`path="live"`: the next fire is later than the cron says; `path="catch_up"`: one per step of a catch-up window that dropped missed fires). A rule whose search start merely lands past the tick on the same slot is not counted.
- `validateCronExpr` now requires exactly 5 fields separated by single spaces, so a 6-field (seconds) expression or an `@daily`-style macro is refused with a `422` that says what is expected. Neither could ever be stored: the database constraint `schedule_rules_cron_expr_five_fields` (migration `0101`) has always required 5 fields, but the API let one through to the insert, where it failed as an unexplained `500`. The check mirrors the constraint, so a doubled space is refused too.
- **Action before upgrading:** a deployment that relies on a rule firing more often than every `SCHEDULE_MIN_INTERVAL_MINUTES` must either set the variable to that interval or accept that the rule fires at the floor. List the rules affected first: `DATABASE_URL=... pnpm --filter @platform/scheduler rules:below-floor [--floor N]` (read-only; runbook `docs/runbooks/schedule-min-interval.md`).

### partial index for the reporting audit retention sweep (#1190 G3)

#### Changed

- Migration `0167_reporting_audit_retention_index.sql` adds `admin_audit_log_reporting_created_idx`, a partial index on `admin_audit_log (created_at) WHERE action LIKE 'reporting.%'`. The reporting audit retention sweep filtered on the action after an index scan over every audit row; each batch now reads only reporting rows, in order. It is a plain `CREATE INDEX` (the migration runner wraps migrations in a transaction), so it blocks writes to `admin_audit_log` for the length of one table scan; on a large deployment create it first with `CREATE INDEX CONCURRENTLY IF NOT EXISTS` (the statement is in the migration header) and the migration becomes a no-op.

### reporting retention follow-ups from the #1184 review (#1190)

#### Fixed

- The access-log retention job now runs its two sweeps independently. A failure in one no longer skips the other, each failure is logged under its own name (`access-log detail sweep failed`, `reporting audit sweep failed`), and the job still fails afterwards so BullMQ records it. Both sweeps log a warning when they stop at their batch cap with a full last batch, which means a backlog is waiting for the next run.
- A tenant purge now strips audit SQL text (`metadata - 'sql'`) in batches of 1000 instead of one `UPDATE` over every such row of the tenant, so one large purge no longer holds row locks on all of them at once.

#### Changed

- The per-user erasure's switch to `tenant_purge_role` for the reporting actor pseudonym now goes through a new `@platform/db` helper, `withTenantPurgeRoleSavepoint`, instead of inline `SET LOCAL ROLE` statements.
- The erase audit row (`resource_type: user`, `action: deleted`) now records `reportingAuditRowsPseudonymised` in its metadata, and `eraseUserFromTenant` returns the same count, as evidence for ADR-019 Stage 2 criterion 21.
- `docker/superset/test_audit_mapping.py` removes its fake `superset` package when the module finishes, so it cannot be found by other test modules in the same process.

#### Documentation

- `docs/runbooks/superset-erasure.md` records that audit rows written before #1184 keep raw SQL until the retention sweep, and lists the redactor's known limits.

#### Not included

- G3 of #1190 (a partial index for the reporting retention query) needs a migration and waits until #1187 has taken its migration number.

### tenant default timezone, atomic roster patch, and DST calendar arithmetic (#1158, #1161, #1162)

#### Added

- Added `tenant_settings` table (migration `0166_tenant_settings.sql`) storing per-tenant organization configuration, with Row Level Security policies (`tenant_read` and `tenant_write`) (#1158).
- Added `GET /admin/tenant-settings` (read-only org baseline for authenticated users) and `PATCH /admin/tenant-settings` (admin-only, IANA timezone validation, audit-logged) (#1158).
- Added Organization settings tab in Admin UI with Default Timezone picker and mirrored i18n keys across all 11 locales (#1158).
- Updated Schedule Rules authoring to fetch tenant default timezone on rule creation, falling back to UTC instead of hardcoded `Asia/Kolkata` (#1158).

#### Changed

- Schedule rule default timezone for tenants without an explicit configuration changed to UTC (previously `Asia/Kolkata`). Existing tenants wishing to preserve India Standard Time should configure `Asia/Kolkata` under Organization Settings (#1158).

#### Fixed

- Eliminated non-atomic schedule and rotation update race condition by supporting `rotationStatus` in `PATCH /admin/on-call-schedules/:id`, ensuring schedule and rotation status changes execute atomically within a single transaction (#1161).
- Replaced fixed `DAY_MS = 86_400_000` date addition across `packages/teams/src/rotation.ts`, `apps/worker/src/oncall-rotation-worker.ts`, `apps/api/src/lib/rotation-windows.ts`, and `apps/admin-ui/src/pages/roster/index.tsx` with DST-aware calendar day arithmetic (`addCalendarDays`), preserving local wall-clock shift start/end times across daylight saving spring-forward (23h) and fall-back (25h) transitions (#1162).

### audit log tenant policies tolerate a reset tenant setting (#1188)

#### Fixed

- The tenant isolation policies on `admin_audit_log` and `admin_audit_log_daily_rollup` now read `NULLIF(current_setting('app.tenant_id', true), '')::uuid` (migration 0165). On a pooled connection that had earlier run a tenant transaction the setting reads back as `''`, and the bare `::uuid` cast threw `invalid input syntax for type uuid: ""`. The shipped access-log retention sweep fails on such a connection (reproduced); any other role-switched query that meets a row its own policy rejects is exposed to the same error. An unset or reset tenant now matches no rows instead of raising; tenant sessions are unaffected.
- About 39 other tenant policies still use the bare cast and are tracked in #1188.

### Segregation of duties write-gate bypass fix (#1132)

#### Security

- On a workflow where any transition carries an `actor_*` rule, only a person admin (not an API key) may add a transition, re-point one, or change `allowedRoles` or `conditions` on **any** transition of that workflow (`POST` and `PATCH /workflows/:id/transitions…`, `PUT /workflows/:id/canvas`). This closes the single-edge bypass, the two-hop detour through a new step, a skip edge to a later step, and widening roles on an unruled sibling of a ruled edge (#1132).
- Changing a workflow's initial step (`PATCH /workflows/:id` with `initialState`) is admin-only on a workflow that carries an actor rule: moving it past a ruled edge would start every new record beyond the rule. Re-sending the current value is not a change.
- A canvas save can no longer delete a step that an actor rule names, as the standalone delete route already refused; it left the rule naming a step that no longer exists.
- A caller who does not administer the workflow now gets `404` from create and update transition whatever the stored rule state; before, a ruled edge answered them with `403`.

#### Changed

- Non-admin workflow admins can no longer add or re-point transitions, or change who may take any transition, on a workflow that carries an actor rule. Adding a step alone, editing labels, requiresComment/requiresFields and deleting an unruled transition stay open to them, and a workflow with no actor rule is unchanged.
- Still not covered, as documented in `docs/specs/segregation-of-duties.md` §K: a concurrent edit (the check reads the stored rule without a row lock), module and plugin install and seed paths, and self-loop transitions.

### Superset erasure hygiene checks (#1140)

#### Changed

- Finished Superset erasure jobs, whose payload names the person being erased, are now removed on a schedule: the `superset-erasure-reconcile` sweep (every 5 minutes, in any erasure mode) removes failed jobs more than 24 hours after they failed and completed jobs more than 1 hour after they completed (`cleanSupersetErasureFinishedJobs`). BullMQ's own `removeOnFail.age` (lowered from 7 days to 24 hours in both queue configurations) and `removeOnComplete.age` only trim when another job in the same queue finishes, so neither was a bound by itself; they stay as a second line (ADR-019 Stage 2 criterion 15, #1140).

#### Security & Privacy

- Superset process logs hold less personal data. The gunicorn access log no longer carries the query string (both compose files set `GUNICORN_CMD_ARGS` to method, path, status and duration), a failed audit write logs the exception type and no longer its SQL parameters, and every failure log in the Superset config is type-only with the file and line it was raised at (the erasure endpoint, the user and tenant lookups), because a traceback carries the bound parameters, which can be a subject id. Sign-in warnings log the opaque Zitadel subject instead of `preferred_username` or an email, and a logging filter on Flask-AppBuilder's `security.manager` and `security.sqla.manager` loggers replaces the values in its own sign-in and user-management errors (the whole `userinfo` dict, the username, an email, a failed `add_user`'s text) with `[REDACTED]`. Container logs are rotated by size (`json-file`, 5 × 10 MB); that bounds their volume, not their age.

#### Added

- `docs/runbooks/superset-erasure.md`: a corrected enumeration of every user-removal path with the code it was read from (ADR-019 criterion 16), watched by a best-effort tripwire, `apps/worker/src/superset-erasure-removal-paths.test.ts`, that matches the removal identifiers (an alias, a method call and a re-export count) and fails when a new file mentions them; it adds a platform-admin path marked not yet confirmed and records that a user removed directly in the Zitadel console is not covered; recovery of a failed job now points at the audit log, which outlasts the queue; the process-log and export-file sections state what is confirmed from code and config and mark what is **not yet confirmed** on a running instance, with the commands to confirm it.
- A promtool case showing `SupersetErasureJobFailedInQueue` resolves when the failed job is removed.

### redact audited SQL literals, pseudonymise actor, and cap reporting retention (#1139)

#### Security & Privacy

- Redacted string, numeric, hex and scientific literals and comment bodies from SQL statements before `reporting.*` audit rows are recorded in `admin_audit_log`, preserving statement structure and identifiers (ADR-019 Stage 2 criterion 11, #1139). The redactor fails closed: an unterminated string, dollar-quote, quoted identifier or block comment is redacted to the end of the statement. A backslash escapes a quote only inside `E'...'`, and block comments nest, as in Postgres.
- `sql_hash` is now a fingerprint of the redacted, whitespace-normalised statement, not of the raw SQL, so it cannot be used to test guesses against redacted values; statements that differ only in a literal or comment share a hash (#1139).
- On user erasure, `reporting.*` rows for that user in that tenant get one random `pseudonym:<32 hex>` actor, set via `tenant_purge_role`. It is not derived from the user id, so it cannot be re-identified from the user's other audit rows or linked across tenants (ADR-019 Stage 2 criterion 12, #1139). Rows where the user appears only as the acting person keep their own `actor_id`.
- Ensured tenant purge strips SQL text from audit rows (`metadata = metadata - 'sql'`) (ADR-019 Stage 2 criterion 13, #1139).
- Introduced a retention cap for `reporting.*` rows (`REPORTING_AUDIT_RETENTION_DAYS`, default 90, allowed range 30–90), swept in batches via the narrow `reporting_audit_retention_role` (migration 0164, ADR-019 Stage 2 criterion 14, #1139). The role's policies only expose rows older than 30 days, including for a session that had `app.tenant_id` set before switching role (a restrictive policy carries the bound), so it cannot delete recent reporting audit evidence. The 90-day ceiling exists because the access-log sweep deletes every `admin_audit_log` row older than 90 days.

### on-call roster partial-save handling (#1161)

#### Fixed

- Editing a repeating on-call roster no longer leaves the repeat toggle out of sync when the window saves but the repeat change fails: the roster reloads to the persisted state and the form stays open with a retry message (#1161).

### lazy-load non-English admin-ui locales (#1120)

#### Changed

- Non-English locale bundles are now separate on-demand chunks (`loadLocale` in `apps/admin-ui/src/i18n.ts`) instead of one all-locales chunk preloaded on every page load. Initial-load JS drops from about 431 kB to 205 kB gzip; the entry chunk is unchanged. Only English is bundled up front, and a saved non-English language is loaded before first render (#1120, #200).

### Superset erasure monitoring follow-ups from the #1182 re-review (#1195)

#### Changed

- The Superset erasure age gauge no longer carries a subject label. `openwind_superset_erasure_unreconciled_age_seconds{tenant_id, subject_hash}` is replaced by `openwind_superset_erasure_oldest_open_age_seconds{tenant_id}`, the age of each tenant's oldest open erasure, and `SupersetErasurePending7d` and `SupersetErasurePending25d` read it. The old gauge kept publishing a pseudonymous identifier of an erased person at `0` on every scrape until the process restarted. The alerts now name only the tenant; runbook step 1 gives the audit-log query that lists the tenant's open erasures. The Redis snapshot cap now always keeps each tenant's oldest entry, so a tenant cannot be pushed out by older entries elsewhere.
- The reconcile sweep now also covers tenants in their deletion grace period (status `deleted`), so their open user erasures keep their alerts and retries until the purge completes.

#### Fixed

- A user who is removed, re-invited and removed again is no longer hidden by the first episode's `superset_erasure.completed` or terminal `superset_erasure.failed` row. A sibling row now only counts for a `deleted` row that is not newer than it.

### define and monitor Superset erasure completion target (#1141)

#### Added

- The 30-day completion target for Superset erasures (GDPR Article 17: a `superset_erasure.completed` row within 30 days of the user `deleted` or tenant `purge.completed` row) is written down in `docs/runbooks/superset-erasure.md`, with the escalation steps.
- Two alerts on the age of an open erasure, `SupersetErasurePending7d` (warning) and `SupersetErasurePending25d` (critical, the Day-25 escalation). They read the new gauge `openwind_superset_erasure_unreconciled_age_seconds{tenant_id,subject_hash}`, whose value is the age of the audit row, so a missed sweep, a failed tenant sweep or a Prometheus restart delays an alert but cannot reset it. They name the tenant and the pseudonymous subject hash, never a raw subject.
- The reconcile sweep now covers tenant `purge.completed` rows as well as user deletions, looks back **90 days** (was 7), reads oldest first, and lists an erasure until it completes, so it does not drop out at day 30. A terminally failed erasure is still listed, and is still not re-queued. A completed tenant erasure closes that tenant's earlier pending user rows.
- The first full-mode sweep after Stage 2 is enabled re-checks every tenant purge of the last 90 days (purge rows have no Stage 2 marker). Superset erasure is idempotent, so this is a one-off burst of `reconciled` counts; it is intended and documented in the runbook.

#### Changed

- `openwind_superset_erasure_unreconciled_older_than_1h` is again one unlabelled series holding the true count, so `SupersetErasureUnreconciled` and its `{{ $value }}` read the real number; its text now says erasures (user deletions or tenant purges).
- `@platform/redis`: `writeSupersetUnreconciled(count, entries)` replaces `writeSupersetUnreconciledCount` and `writeSupersetUnreconciledEntries`. It writes both keys in one `MULTI`, de-duplicates a subject, and keeps the oldest 100 entries. Each entry now carries the audit row's `createdAt`. The reader validates the payload and returns `null` for an older or malformed one.
- A tenant whose sweep fails in a round keeps its previous entries, and the published count never drops below the previous one; with no previous snapshot nothing is published that round. Terminally failed rows are read apart from rows that still need a retry, so they cannot fill the 500-row batch.

#### Fixed

- The OpenTelemetry SDK keeps exporting an observable gauge series at its last value after the callback stops reporting it. A per-erasure series would therefore have stayed at its last age after the erasure completed, and an alert on it could not clear until a restart. The age gauge reports an erasure that leaves the list once as `0`.
- A reconcile sweep that runs outside `full` mode (a stale Superset self-check, or `SUPERSET_DEPLOYMENT=off`) no longer publishes an empty snapshot. That used to zero every erasure age series and resolve the pending alerts while erasures were still open. The last snapshot is kept, retries stay paused, and the worker logs a warning with the pending count.

### reconcile unqueued Superset user erasures (#1138)

#### Fixed

- Made per-user Superset erasure durable by adding a repeatable worker reconciliation sweep (`superset-erasure-reconcile`, every 5 minutes) over `deleted` user audit rows lacking Superset erasure completion (#1138).
- Automatically re-enqueues unqueued erasures caused by Redis failures, API restarts between commit and enqueue, or unverified self-check states, eliminating manual shell workarounds.
- Stored `wasMember` in user deletion audit row metadata (`metadata: { userId, wasMember }`) to bound out pre-Stage-2 rows.
- Added telemetry metric `openwind_superset_erasure_total{outcome="reconciled"}` and observable gauge `openwind_superset_erasure_unreconciled_older_than_1h` with Prometheus alert `SupersetErasureUnreconciled`.

### batch queries in on-call rotations list (#1163)

#### Performance Improvements

- Eliminated N+1 queries in `GET /admin/on-call-rotations` by batching `loadTeamMemberIdsBatch` and `loadPreviousHoldersBatch` across distinct teams and rotations (#1163).

### i18n extraction for remaining admin-ui screens (#1119, #200)

#### Added

- Extracted remaining hardcoded strings across modules (`modules.tsx`) and shared component suite (`notification-bell.tsx`, `transition-modal.tsx`, `field-input.tsx`, `entity-ref-picker.tsx`, `user-ref-picker.tsx`, `file-attachment.tsx`, `user-picker.tsx`, `severity-tag.tsx`, `coverage-gap-badge.tsx`, `origin-tag.tsx`, `notification-failure-badge.tsx`) into `common` i18n namespace keys (#1119, #200).
- Mirrored newly added keys across all 11 supported locales (`bn`, `de`, `en`, `es`, `fr`, `hi`, `it`, `kn`, `mr`, `ta`, `te`) maintaining 100% key parity.

### i18n Phase 2 remaining strings extraction (#200)

#### Added

- Extracted all user-facing strings across API Keys (`create.tsx`, `detail.tsx`, `edit.tsx`, `key-reveal.tsx`, `status.ts`), Platform Admin (`activity-timeline.tsx`, `create-sandbox-modal.tsx`, `dashboard.tsx`, `edit-branding-dialog.tsx`, `extend-trial-dialog.tsx`, `format.ts`, `login.tsx`, `mfa.tsx`, `otp-verification.tsx`, `sandbox-detail-panel.tsx`, `sandbox-row-actions.tsx`, `sandboxes-table.tsx`), Roster (`roster/index.tsx`), and Schedule Rules (`schedule-rules/index.tsx`, `detail.tsx`) into `common` i18n namespace keys (#200).
- Mirrored 328 keys per locale across all 11 supported locales (`bn`, `de`, `en`, `es`, `fr`, `hi`, `it`, `kn`, `mr`, `ta`, `te`) with 100% key parity.

### on-call rotation sweeper due filter (#1122)

#### Performance Improvements

- Filter on-call rotations swept by the background worker tick to only those due for advance planning or with a window starting within the notice lead, avoiding full table scans on large rotation tables (#1122).
- Added migration 0163: column-level `SELECT (rotation_id, starts_at, deleted_at)` on `on_call_schedules` for `oncall_rotation_sweeper`.

### i18n extraction for record and workflow screens (#200)

#### Added

- Extracted all user-facing strings across Record Details (`record-detail.tsx`), Record Creation (`record-create.tsx`), Workflow Builder (`workflow-canvas.tsx`), and Workflow Kanban / Records (`workflow-records.tsx`) into `common` i18n namespace keys (#200).
- Mirrored all newly added keys across all 11 supported locales (`bn`, `de`, `en`, `es`, `fr`, `hi`, `it`, `kn`, `mr`, `ta`, `te`) with 100% key parity.

### organisation login link and branding

#### Added

- A sandbox organisation has its own login link, `/login?org=<key>`, where the key is 16 random hex characters
  (never the organisation's name). The login page shows that organisation's name and logo before anyone signs
  in, through a public, rate-limited lookup that returns only the name and logo. A platform admin sees and
  can copy the link from the sandbox list and detail panel. A key that matches no sandbox shows a plain login
  page with no brand.
- Migrations 0161 and 0162: `tenants.login_key` (unique, format-checked, filled in for existing sandboxes) and
  the column-level grants that go with it.

#### Changed

- A person who signed in through their organisation's own link is sent back to that link after signing out, an
  idle logout or an expired session, not to the generic `/login`. The key is remembered in the browser only,
  checked as 16 lowercase hex characters on every read and write, and ignored if storage fails.

### i18n Phase 2C builder and wizard string extraction (#1096)

#### Added

- Extracted all remaining hardcoded UI strings from Entity Types (`detail.tsx`, `instance-create.tsx`, `instance-detail.tsx`), Automations Wizard (`wizard.tsx`, `step-actions.tsx`, `step-conditions.tsx`, `step-trigger.tsx`, `step-save.tsx`, `step-ticket-template.tsx`), and Workflows (`create.tsx`, `detail.tsx`) into `common` i18n namespace keys (#1096).
- Mirrored all newly added keys across all 10 non-English stub locales (`hi`, `mr`, `bn`, `ta`, `te`, `kn`, `fr`, `de`, `it`, `es`) with 100% key parity enforced by `locale-completeness.test.ts`.
- Added missing `i18n.js` test imports to test files rendering translated components.
- Configured Vite `manualChunks` for `/locales/` to keep the main entry chunk size under the strict 215 kB gzip limit.

### font range & language gate (#1092, #1110)

#### Added

- `TRANSLATED_LANGUAGES` constant gating the language switcher so untranslated locales (currently all non-English stubs) display a localized "Coming soon" pill badge and are disabled until full translations are ready (#1110).
- Restored Google Fonts Indic `@import` font delivery with full glyph coverage (#1092). Google Fonts CSS API natively partitions font files into unicode-range subsets, ensuring on-demand download only when Indic glyphs are present.
- Unit tests for the Settings Language tab (`settings.test.tsx`) and Refine `i18nProvider` (`i18n-provider.test.ts`) (#1110).
- Extended `locale-completeness.test.ts` to assert translation coverage thresholds for enabled languages.

#### Changed

- Stored language selections for untranslated locales (e.g. from earlier sessions) silently fall back to 'en' until translations are completed (#1110).

### Superset erasure enablement check (#1137)

#### Added

- `SUPERSET_DEPLOYMENT` (`off` default, `on`): says whether an install runs Superset. Read by the API and the
  worker. `off`: no Superset is expected, the self-check records `skipped`, a user erase answers `disabled`,
  a tenant purge does not wait on Superset, nothing alerts and no other Superset variable is needed. `on`:
  the self-check is mandatory and erasure fails closed (see Changed).
- Superset `GET /openwind/erasure/status` (service account only) reports whether Stage 2 and erasure are on
  there. A worker BullMQ repeatable job (queue `superset-erasure-selfcheck`, fixed job id, one run per
  interval however many worker replicas) compares it with the local setting, runs a no-op smoke erase for a
  synthetic tenant, and records the result in Redis. New settings `SUPERSET_SELFCHECK_INTERVAL_MINUTES`
  (default 15) and `SUPERSET_SELFCHECK_TTL_MINUTES` (default 30, at least twice the interval). New metrics
  `openwind_superset_erasure_selfcheck_total{outcome}` and `openwind_superset_erasure_config_mismatch`; new
  alerts `SupersetErasureConfigMismatch` and `SupersetErasureSelfcheckFailing`; `SupersetErasureFailed` also
  covers `outcome="unverified"`.
- API: `DELETE /users/:userId` can answer `superset.status: "unverified"` (additive enum value, HTTP 200). It
  also writes a `superset_erasure.failed` audit row (existing action, no migration) with
  `metadata.status: "unverified"` for the reconciler (#1138).

#### Upgrade note

- **Existing deployments that run Superset must set `SUPERSET_DEPLOYMENT=on`** on `ow-backend` and `ow-worker`.
  `docker-compose.prod.yml` now defaults it to `on` for both; with `docker-compose.yml` and the `reporting`
  profile, set it in `.env`. Left at `off`, the worker's self-check still notices a Superset that reports
  Stage 2 on (a `mismatch` alert) and erasure still runs in full, but a Stage 1 install would flush nothing.
- `SUPERSET_ERASURE_ENABLED` is removed from the settings: it is ignored, and the API and worker log a startup
  warning if it is still set. Remove it. Installs without Superset need nothing: `off` is the default.
- An `SUPERSET_OAUTH_CLIENT_ID` set while `SUPERSET_DEPLOYMENT` is `off` logs a startup warning. The id no
  longer decides whether erasure is enabled; with the deployment `on` it only tells Stage 2 from Stage 1.

#### Changed

- Erasure fails closed when Superset's Stage 2 state cannot be confirmed (deployment `on` only). A user erase
  with the local mode "cache-only" and no fresh self-check answers `unverified` (200, admin-ui warning)
  instead of "Superset holds no account"; the tenant purge job fails and retries instead of completing. When
  Superset reports Stage 2 on, user erase, tenant purge and the cache flush run in full even if this service
  has the flag `off` or no `SUPERSET_OAUTH_CLIENT_ID`.
- The Superset cache flush with the flag `off` is logged at info instead of warn.

### org chart and idle logout

#### Changed

- The org chart opens fully expanded for an organisation of 60 people or fewer. Before, it showed only the
  first three levels, so a chain of managers hid most people behind collapsed cards.
- A signed-in session now logs out after 15 minutes of inactivity by default (was 5).
  `VITE_IDLE_LOGOUT_TIMEOUT_MINUTES` still overrides it.

### recurring on-call rotation

#### Added

- A roster can repeat every 3 to 90 days. The roster modal has a "Repeat every N days" option; a worker
  then creates each next window by itself, moving primary and backup to the next people on the team
  (wrapping, and never the same person twice). A manual window that overlaps the next one stops the
  rotation and shows why, instead of being overwritten, and it resumes once the overlap is cleared.
- The people taking over are told once, in the app and by email, when their window starts within two days.
- The roster page shows which windows belong to a repeating roster and has a panel with the cycle, status,
  next window and who is next, with stop, resume and end-date controls. Stopping keeps every window.
  New endpoints: `/admin/on-call-rotations` (list, patch, delete = stop).
- Upcoming windows of a running roster show on the roster calendar as a light, dashed preview; clicking one
  opens a read-only view.

#### Changed

- All repeating-roster controls moved into the roster edit modal: a Repeat automatically checkbox, pause and
  resume, delete with a clear warning, and a choice to keep or change this window's end when repeat is turned
  off. Round green, yellow and red buttons (save, pause, delete) sit at the bottom right.
- Pausing a roster removes the windows that have not started, so another roster can use that time; only one
  roster runs per team, so a paused roster cannot be resumed once another is active.
- A window's end is calculated from its start and the cycle length. A window that is running can have its end
  moved; editing a repeating window's length updates the roster's cycle and the next window.
- A person can be on only one team at a time, enforced by the database as well as the API, so two admins
  saving at once cannot put someone on two teams. The team member picker is a searchable multi-select that
  lists only people not on another team.

### schedule rules page

#### Changed

- New schedule rules default to India time (Asia/Kolkata) instead of UTC. Existing rules keep the zone they
  were saved with.
- The rule list uses round icon buttons (pause or resume, edit, delete). Pausing and deleting now ask for
  confirmation first, and the warning says what happens to missed fire times and to records already created.
  Resuming has no warning.

#### Removed

- The Archive button on the rule list. Pausing a rule does the same job. The API still accepts the archived
  status, and rules archived earlier still show.

### module catalog sync (#1079)

#### Fixed

- The module catalog (`modules`, which drives the Templates page and which modules new tenants
  get automatically) is now written by `pnpm db:migrate` / the `bootstrap` container as
  `migration_user`, on every run, instead of by the API at runtime. Since migration 0061 the API
  role could not write it, so a fresh database stayed empty and catalog changes never applied.
  The admin visibility toggle works again (migration 0159, column-scoped grant on `is_visible`).

#### Changed

- **Operators must run the migration step** (`pnpm db:migrate`, or `docker compose --profile
bootstrap up bootstrap`) on a fresh database and after any change to the catalog. The API now
  exits non-zero at startup, with a message naming that step, when the catalog is empty.
- Removed `POST /modules/seed`, the "Seed Templates" button and the empty-registry auto-seed.
  `pnpm seed:demo` and `pnpm reset:data` need `MIGRATION_DATABASE_URL` and re-sync the catalog.

### migration 0158 fresh install (#1153)

#### Fixed

- Migration 0158 (`access_log_retention_role`) no longer stops a from-scratch migrate as the
  non-superuser `migration_user`. The unconditional `ALTER ROLE` is replaced by an attribute check that
  raises on a pre-existing role with unsafe attributes (and repairs it only for a superuser). Edited in
  place; databases that already applied 0158 are unaffected.

### OTel/Sentry upgrade (#793)

#### Security

- Upgraded `@sentry/node` to 10.x and removed an unused OTel 1.x metrics dependency, clearing
  GHSA-8988-4f7v-96qf (OTel core baggage memory) and GHSA-qqmp-wf37-98f9 (DB username in spans).
  Sentry PII (`sendDefaultPii: false`) is now pinned explicitly; tracing stays off.
- Stopped Sentry adding `sentry-trace` and `baggage` headers (which carry the DSN public key) to
  outbound HTTP calls to connectors, webhooks and partners (`tracePropagationTargets: []`).

### Superset production config (#1142)

#### Fixed

- Production compose now requires `SUPERSET_SERVICE_ACCOUNT_PASSWORD` for `ow-worker` and passes it
  `SUPERSET_INTERNAL_URL` and `SUPERSET_SERVICE_ACCOUNT_USER`, so GDPR erasure jobs no longer retry for
  about 26 hours against a worker that cannot log in to Superset. The Superset erasure runbook lists
  the four OpenBao paths to set when Stage 2 is enabled.

#### Upgrade note

- Add `SUPERSET_SERVICE_ACCOUNT_PASSWORD` to `openwind/<env>/worker` in OpenBao before deploying this
  compose file, even with reporting off, or `ow-worker` refuses to start (exit 78).

### access-log retention role (#1131)

#### Fixed

- The daily access-log retention job could not delete from `admin_audit_log` under the default
  stack (the worker runs as `app_user`, which is append-only there). Added a narrow
  `access_log_retention_role` (migration 0158) that the sweep switches into; `app_user` gains no
  new privileges.

### Sentry free-text scrubbing (#1149)

#### Security

- Sentry events and `@platform/logger` now share one scrubbing module (`packages/logger/src/redact.ts`).
  Besides key-based redaction, string values (message, exception values, breadcrumbs, `extra`,
  `contexts`, `tags`) are scrubbed for email addresses, bearer/JWT tokens and `key=value` secrets.
- Sentry events no longer carry `user.ip_address`, `server_name`, `request.data`, the request query
  string or stack-frame source context lines.
  Free-text IP addresses inside messages are not scrubbed.
- The logger now also redacts one level of nested sensitive keys, and scrubs the log message and
  top-level string fields. Its redaction marker is `[REDACTED]` (was pino's `[Redacted]`).

### multi-lingual support Phase 1 (#200)

#### Added

- 11-language i18n infrastructure: English (default) + Hindi, Marathi, Bengali, Tamil, Telugu,
  Kannada, French, German, Italian, Spanish. Language preference is stored in `localStorage`
  (`ow:language`) and validated against the supported list on every read — unrecognised or
  injected values silently fall back to English.
- Language selector tab in Settings (available to all users, not admin-only). The active
  language is reflected on `document.documentElement.lang` for screen readers.
- Noto Sans + Noto Sans Devanagari loaded via Google Fonts with `unicode-range` blocks so
  Indic-script fonts (~1.5 MB) download only for users who need them.
- Refine `i18nProvider` wired in `App.tsx` (`translate`, `changeLocale`, `getLocale`).
- Locale-completeness CI test — fails if any non-English `common.json` is missing a key
  present in the English baseline.

#### Changed

- `analytics.tsx` `getTodayLabel` and `dashboard.tsx` `formatDueDateLong` now read the active
  locale from `useLocale()` instead of hardcoding `"en-IN"`.

### erase a user from the Users page (#728)

#### Added

- Admins can erase a user from the Users page (`DELETE /users/:userId`, the existing GDPR erasure).
  The Erase button never shows on the admin's own row. A confirmation dialog asks them to type the
  user's name before Erase is enabled; afterwards the user leaves the list and a toast reports the
  result, including the API's sentence about Superset when it sends one (#1100). A failed erasure
  keeps the user and shows the error; when only the sign-in removal failed (`SIGN_IN_NOT_REMOVED`,
  #1100) it says "Erase incomplete" and that erasing again retries it.
- `ConfirmDeleteDialog` takes an optional `typeToConfirm` for deletes that cannot be undone, and
  the admin-ui has a toast (`showToast`, mounted once in `App.tsx`).

### on-call teams with members

#### Added

- A team can now hold an ordered list of members. The team page builds a team from org users, shows
  who is on it in rotation order, and lets an admin add, remove and reorder members
  (`PUT /admin/teams/:id/members`; `memberUserIds` on team create). Removing a member, erasing a user
  or deleting a team closes the order up so it has no gaps.
- A team's members are included in the personal-data export.
- Saving a team's members answers 409 when someone left the team between the eligibility check and the write, instead of saving a person who was never checked.

#### Changed

- The on-call roster modal picks the team first, then offers only that team's members for primary,
  backup and escalation manager. The API enforces the same rule for new and changed roles. A team with
  no members keeps the old behaviour, and an existing window that names a former member stays editable.

### Superset erasure runs automatically (#728)

#### Security

- `DELETE /users/:userId` now erases only a person of the admin's own organisation (signed in, or
  in the organisation's Zitadel users). Any other id gets 404 and nothing is touched. Before, the
  Zitadel login of any user id was deleted, including one from another organisation.
- An admin can no longer erase their own account (403), and each admin may send at most 10 erase
  requests a minute (429 with `Retry-After`).

#### Fixed

- When the user's data is erased but their Zitadel sign-in cannot be removed, the erase now answers
  502 (`SIGN_IN_NOT_REMOVED`) instead of success, so the admin knows the person can still sign in;
  erasing again retries it. A sign-in that is already gone counts as removed.

#### Added

- Erasing a user, or purging a tenant, now also erases their data from Superset's own database
  when Superset Stage 2 is on. A `superset-erasure` worker job calls Superset's erase endpoint
  until it finishes and retries for about 26 hours (1 minute up to 1 hour apart) if Superset is
  down. Migration `0156_superset_erasure_audit_actions` adds the audit actions
  `superset_erasure.completed` and `superset_erasure.failed`; each is written by the system with the
  same tenant and resource id as the platform's own erase row, and holds counts only.
- `SUPERSET_OAUTH_CLIENT_ID` (empty counts as unset) and `SUPERSET_ERASURE_ENABLED` (default
  `true`) for `ow-backend` and `ow-worker`. With Stage 2 off the erasure only flushes Superset's
  cache, or does nothing (and logs a warning) when `SUPERSET_ERASURE_ENABLED=false`; with Stage 2 on
  it cannot be turned off.
- A user's Superset data is erased only when they were a member of the erasing admin's tenant.
  `ow-worker` now receives `SUPERSET_INTERNAL_URL`, `SUPERSET_SERVICE_ACCOUNT_USER` and
  `SUPERSET_SERVICE_ACCOUNT_PASSWORD`, as `ow-backend` does.
- `SupersetErasureFailed` alert (an erasure spent every retry, or could not be queued at all:
  `outcome="not_queued"`; a tenant purge then fails and retries so it is queued again),
  `SupersetErasureJobFailedInQueue` (a
  failed job is waiting in the queue, which also catches a job BullMQ failed after it stalled) and the
  [Superset erasure runbook](docs/runbooks/superset-erasure.md). Production needs the Stage 2 client
  id and the service account password at the API's and worker's own settings; see the runbook.

### org-view follow-ups (#1072)

#### Changed

- The dashboard now uses a cheap report-availability probe and loads the full Org View only when
  selected, avoiding the subtree and ticket queries on ordinary My View loads.
- Org and subordinate dashboards now warn when their totals are calculated from the newest 2,000
  matching tickets, instead of silently presenting capped counts as complete.
- Invalid org-directory rows without an auth-provider user id no longer appear as team members or
  authorize subordinate dashboard access.

### configurable platform-admin MFA timings (#929)

#### Added

- `PLATFORM_ADMIN_MFA_VERIFIED_TTL_SECONDS` (default 43200, allowed 900–86400), `PLATFORM_ADMIN_MFA_CODE_TTL_SECONDS`
  (default 600, allowed 60–1800) and `PLATFORM_ADMIN_MFA_MAX_VERIFY_ATTEMPTS` (default 5, allowed 1–5; the per-admin limit across codes is 5 in 30 minutes, so a higher cap would do nothing)
  replace three hardcoded constants. Defaults equal the old values, so behaviour is unchanged unless set.
  The code lifetime must not exceed the verified lifetime. The verification email states the configured
  lifetime in minutes, rounded up.

#### Changed

- `@platform/auth` no longer exports `MFA_CODE_TTL_SECONDS`; the route reads the env var.

### configurable per-tenant retention policy updates (#637)

#### Changed

- The retention bounds are now configurable: `RETENTION_DAYS_MIN`/`MAX`, `RETENTION_COMMENT_DAYS_MIN`/`MAX`
  and `RETENTION_EVIDENCE_DAYS_MIN`/`MAX` (defaults 7–3650, 30–3650 and 365–7300, the values the sweep always
  enforced), checked at startup together with the platform defaults. `RETENTION_REQUIRE_SHORTEN_CONFIRM`
  (default true; only the literal `false` turns it off) controls whether shortening a window needs
  `confirmShorten: true`.

#### Added

- **Per-tenant retention policy management endpoint.** Added `PATCH /admin/tenants/:id/retention`
  allowing superadmins in the platform organization to configure noise, comment, and evidence
  retention windows or toggle legal holds on a per-tenant basis.
- **Accidental data loss protection.** Shortening any retention window below the active policy
  (whether via explicit days or by clearing an override back to a default that is shorter than
  the active override) requires explicit confirmation (`confirmShorten: true`), rejecting with
  400 `CONFIRM_SHORTEN_REQUIRED` to safeguard against immediate permanent data loss during sweeps.
- **Override clearance to platform defaults.** Supports passing `null` for retention parameters
  to remove overrides from `tenants.config` and revert to platform defaults.
- **Atomic read-modify-write and audit trail.** Executes inside `withTenantContext` with
  `SELECT ... FOR UPDATE` row locking on `tenants` and writes an immutable audit entry in
  `admin_audit_log` with before and after policy snapshots.
- **Defense-in-depth platform fence.** Unauthorized callers outside `PLATFORM_ORG_ID` receive
  404 before parameter and body validation, preventing tenant existence discovery.

---

### GDPR data-subject export (#642)

#### Added

- `POST /users/:userId/export` (admin only) builds a JSON file of the personal data stored about one
  user in the tenant; `GET /users/:userId/export/:jobId/download` (admin only) fetches it. The file
  is deleted after `USER_EXPORT_TTL_DAYS` (default 7). `USER_EXPORT_ROW_LIMIT` (10000) and
  `USER_EXPORT_INCLUDE_AUDIT` (true) are also configurable. See `docs/specs/user-data-export.md`.

#### Security

- A data-subject export can never be fetched through `GET /exports/:jobId/download`, which agents
  can reach; that route now answers 404 and audits `export.download_denied`.

---

### per-sign-in platform-admin MFA, login polish and handover CSV (#947)

#### Security

- **Platform-admin MFA is now enforced per sign-in.** Instead of caching verification for 12 hours
  per account across devices, each sign-in requires its own MFA verification code. Successful verification
  issues a cryptographically random session token (hashed in Redis, never stored plaintext), sent via
  `X-Platform-Admin-Mfa` solely to `/api/platform-admin/*` routes. Tokens are terminated on logout, session
  expiry, and step-up verification.
- **Cross-resend brute-force lockout.** In addition to the per-code 5-attempt limit, a persistent failed-verification
  counter with a 30-minute window prevents indefinite brute-force attacks across resends. Five failed attempts
  across resends lock out both `/mfa/request` and `/mfa/verify` (429 with `Retry-After`). The counter is only reset
  on a successful verification.
- **Wrong MFA code answers with 422 instead of 401.** Previously, a 401 response triggered client auth refresh
  and automatic replay, consuming two verification attempts per entered guess.
- **Strict parsing for `PLATFORM_ADMIN_MFA_DEV_BYPASS`.** Replaced `z.coerce.boolean()` with strict literal `"true"`
  validation so that values like `"false"`, `"0"`, or empty strings cannot inadvertently enable the dev bypass.
- **Safe handling of trial-expired and suspended tenant sign-outs.** Added `tenantAccessEndedReason` to distinguish
  403 responses for trial expiration or tenant suspension from standard authorization failures, with validated
  reason banners on sign-out.

#### Added

- **Platform-admin sandbox handover CSV download.** Added a "Download CSV" action to the sandbox handover dialog
  with a widened dialog layout.

#### UI Polish

- **Tenant login page improvements.**
  - "Need access? Contact us" opens a prefilled product-trial request addressed to `info@rokkalabs.com`.
  - Replaced the placeholder "W" box with the official OpenWind logo and wordmark.
  - Removed outdated footer links (dead docs and privacy hashes, copyright, GitHub link).
  - Streamlined the login card styling by removing the drop shadow while preserving the accent glow.

---

### migration journal ordering (#895)

#### Fixed

- **A database that stopped just before migrations 0020, 0040, 0050 or 0141 no longer skips them.** The Drizzle
  migrator runs a migration only if its journal `when` is strictly greater than the latest one applied, and
  those four entries shared or trailed their predecessor's. Such a database skipped the migration; for 0020, 0040
  and 0141 a later migration then failed, and for 0050 it was skipped silently. Their `when` values are now just
  after their predecessors', and a new test keeps every journal entry strictly increasing.

---

### OpenBao production runbook and health alert (#911)

#### Added

- **OpenBao secrets runbook** (`docs/runbooks/openbao-secrets.md`, ADR-023): first-time setup,
  cutover from a running instance (rotate published secrets first, copy data-protecting keys),
  rollback, reboot and unseal order, secret ID, secret and Transit key rotation, certificate
  renewal, an address-binding check, and troubleshooting by loader exit code.
- **`OpenBaoDown` and `OpenBaoSealed` alerts** (critical, 2 minutes) with promtool tests. They stay
  quiet until the OpenBao scrape job, shipped commented out in `prometheus.yml`, is enabled for a
  deployment.

#### Changed

- The backup/DR runbook treats the database dump and the OpenBao snapshot as one backup set and
  sets the restore order: OpenBao unsealed, then database, then apps.
- `docs/local-setup.md`: the dev OpenBao loses its data on any restart, not only on a recreate.
  `.env.example`, `docs/deployment-hardening.md`: production OpenBao notes and links.

---

### OpenBao production guards and secrets client hardening (#935)

#### Breaking change (production only)

With `NODE_ENV=production`, the API and worker now refuse to start when:

- `SECRETS_PROVIDER` is `local` — the local provider's AES key is published in this repo
- `OPENBAO_TOKEN` is set — use AppRole (`OPENBAO_ROLE_ID` + `OPENBAO_SECRET_ID`) instead
- `OPENBAO_ADDR` does not start with `https://` — credentials must not travel over plain HTTP
- `METRICS_TOKEN` is unset or still at its development default — the default is published in this repo
- A Superset secret (`SUPERSET_SECRET_KEY`, `SUPERSET_GUEST_TOKEN_SECRET`,
  `SUPERSET_SERVICE_ACCOUNT_PASSWORD`, `SUPERSET_ADMIN_PASSWORD`) is set to its
  development default

`.env.local` is also no longer read in production — every setting must come from the
container environment (the OpenBao startup loader, ADR-023 Decision 2).

**Before redeploying** any server still using the dev OpenBao or the default `METRICS_TOKEN`,
complete the ADR-023 production setup first. See `docs/runbooks/openbao-secrets.md` and
`docs/deployment-hardening.md`.

#### Added

- `packages/secrets`: 5 s request timeout (≈15 s max hold across 3 attempts), retry on
  transient errors (5xx/429/network, never 4xx), token renewal at 2/3 of lease with
  re-login fallback, concurrent callers share one login, 403 rate-limited re-login (at most
  once per 5 s per process), only a short summary of OpenBao's `errors` in logs and thrown
  errors (≤200 chars)
- `packages/config`: production guards for `SECRETS_PROVIDER`, `OPENBAO_TOKEN`,
  `OPENBAO_ADDR`, `METRICS_TOKEN`; Superset secrets are optional in production with no
  default; `.env.local` not loaded when `NODE_ENV=production`; empty `OPENBAO_TOKEN` /
  `OPENBAO_ROLE_ID` / `OPENBAO_SECRET_ID` treated as unset
- `packages/db`: `pnpm --filter @platform/db db:check-local-ciphertext` — read-only
  pre-cutover check that counts `connector_credentials` rows still holding `local:` ciphertext
  (needs `MIGRATION_DATABASE_URL` pointing at production or a read replica)
- `packages/secrets/README.md`: API, provider table, client behaviour, configuration reference
- `decryptCredential` refuses `local:` ciphertext in production (ADR-023 Decision 7)

---

### OpenBao loader hardening (#962, #963)

#### Security

- **The OpenBao startup loaders no longer follow redirects.** Both the Node and the Python loader now treat any
  HTTP 3xx from OpenBao as a refusal (exit 77, no retry) instead of following it, so the AppRole login or the
  token can't be resent to a host the network check never saw.
- **The loaders revoke their login token when the secret read fails.** Previously a read that gave up (OpenBao
  unreachable until `BAO_WAIT_SECONDS` ran out) skipped the revoke, leaving a live token per restart.

---

### deleting the last attachment of a comment

#### Fixed

- **Deleting the last attachment of a comment no longer fails.** Removing the only file id from a comment left
  the event's metadata empty-valued (NULL), which the database refused, so the delete returned an error. The
  comment now keeps an empty attachment list.

---

### Zitadel machine-key expiry digest follow-ups (#953)

#### Added

- **Daily email digest of Zitadel machine-key expiry** (#948). Set `OPS_ALERT_EMAIL` (comma-separated) to
  receive one digest at 06:00 and after a worker start, only when a key crossed a threshold, was replaced or
  went missing; expired, missing and unknown keys repeat daily, never-expiring ones weekly.

#### Fixed

- Two overlapping key-expiry runs can no longer both send the digest (short Redis lock, released only by the run
  that took it), and a failed send is retried by the queue (3 attempts, exponential backoff) instead of waiting for the next day.

### event-log protection (#777)

#### Changed

- **A case's history can no longer be rewritten or deleted by the request role.** `workflow_events` keeps
  its metadata editable (comment attachments, mentions, erasure) but its state and timestamps are now
  fixed for `app_user`, the actor can only be redacted (never re-attributed), and deleting events needs the new `event_log_maintenance_role` (migration 0147).
  The retention sweep, tenant purge and sandbox reset use it. A trigger (migration 0148) also fixes an
  event's recorded `type` and other metadata keys once written; only attachments, mentions, comment text
  and erasure redaction can still edit it.

---

### retention classes and tenant-context sweeps

#### Fixed

- **The daily retention sweep now actually deletes.** It ran outside tenant context, so under the
  default database role it matched no rows. Both it and the usage-metering sweep now run each
  tenant's work inside the tenant context.

#### Added

- **Retention classes for the workflow event log**: state-change history is kept for
  `RETENTION_EVIDENCE_DAYS` (default 2555) and never swept while its case is open or recently
  active; comments use `RETENTION_COMMENT_DAYS` (365); other events use `RETENTION_DEFAULT_DAYS`
  (90). Per-tenant overrides: `retention_days`, `retention_comment_days`, `retention_evidence_days`.
  The comment and evidence defaults are placeholders pending confirmation.
- `tenants.config.retention_hold: true` pauses all retention sweeps for a tenant.
- Batched deletes (`RETENTION_BATCH_SIZE`, `RETENTION_BATCH_PAUSE_MS`) and the
  `openwind_retention_deleted_rows_total{table,class}` metric.

---

---

### guarded state override

#### Added

- **A recorded, reasoned way for an admin to move a record to a chosen step** outside its workflow's transitions:
  `POST /entities/:id/override-state` with `{ state, reason }`. It is admin-only, needs the workflow's new
  `allowStateOverride` switch (off by default; only a tenant admin can change it, and the change is audited), needs a
  reason of 10 to 1000 characters, and refuses the record's creator. It locks the row, writes the event and an
  admin audit entry (`workflow.state_overridden`) in one transaction, emits `workflow.transitioned` with
  `override: true`, and moves SLA timers like a transition. It counts as acting for segregation-of-duties rules.
- Migration 0146: `workflows.allow_state_override`, and the two audit actions `workflow.state_overridden` and
  `workflow.override_policy_updated`.

### segregation-of-duties transition conditions

#### Added

- **Three actor-aware transition conditions**: `actor_not_creator` ("the requester cannot approve"),
  `actor_is_creator` ("only the requester may withdraw") and `actor_not_prior_actor` ("each stage needs a
  different person", optionally limited to people who left given states). The engine evaluates them inside
  the transition lock and fails closed: an unidentified actor, an API-key or system identity satisfies none,
  and an actor rule under `not` is never satisfied. No schema change; they live in a transition's existing `conditions`.
  `getAvailableTransitions` takes the actor id, so the list matches the guard.

- **A segregation rule's `states` are checked and protected.** Saving a rule that names a step the workflow does
  not have is rejected with 422 `WORKFLOW_CONDITION_STATE_UNKNOWN` (a typo would otherwise block nobody), and a
  step that a rule names can no longer be renamed or deleted until the rule is changed.
- **Changes to a transition's conditions are audited** (`workflow.transition_conditions_updated`, migration 0145) on create, update, delete and canvas save, so a segregation rule cannot be removed without a record.

#### Known limits

- **Not a complete control until #941 merges.** A direct state write (`PATCH /entities/:id` with `currentState`,
  or the child-status route) does not run transition guards, so the record's creator can bypass
  `actor_not_creator`. Do not enable these rules on a real workflow before the guarded override lands.

#### Changed

- **Transition conditions are validated when saved.** The create and update transition routes now reject an
  unknown operator or a malformed tree with 400 instead of storing it. A condition nested deeper than 8 levels, or
  a group of more than 20, is rejected.

---

### mention and notification follow-ups (#952)

#### Fixed

- **@mention and grant lookups no longer drop org members past the first 500.** `listOrgUsers` now pages
  through the whole Zitadel org (capped at 10,000 members, logged when truncated).
- Adding a comment or granting access no longer holds a database connection while it waits on Zitadel:
  membership is read, Zitadel is called, then the new members are recorded in a second short step.
- Creating or updating a ticket with a user-reference field no longer holds a database connection while it waits
  on Zitadel: colleagues who have not signed in yet are recorded before the entity transaction opens.
- A failed Zitadel org-member lookup (for example a rate limit) is no longer cached as an empty org until the
  process restarts; the next mention or grant retries.
- A Zitadel rate limit (429) while resolving a notification recipient now falls back to the cached profile
  instead of treating the user as not found, and recipient lookups run five at a time.

#### Changed

- A comment may mention at most 50 people.

---

### step-up MFA for sandbox reset and delete (#865, #801)

#### Added

- **Sandbox reset and delete now need a freshly verified MFA code** (ADR-022 Decision 10). The 12-hour
  verification still covers list, read, create and trial changes. Reset and delete answer
  `403 MFA_REAUTH_REQUIRED` unless a code was verified within `PLATFORM_ADMIN_MFA_FRESH_WINDOW_SECONDS`
  (default 300, allowed 60–900). The platform-admin dashboard prompts for a code and retries the action.
- **Resend cooldown** for the verification email: `PLATFORM_ADMIN_MFA_RESEND_COOLDOWN_SECONDS` (default
  30, allowed 5–300). A request inside the window returns `429` with `Retry-After`, and the dialog shows
  the countdown. `POST /platform-admin/mfa/request` now also returns `resendAfterSeconds`.
- `fetchWithAuth` errors in admin-ui now carry the server's error `code`.

### admin-ui blank-name initials fallback (#850)

#### Fixed

- **Blank or whitespace-only display names now render a `U` avatar initial** consistently across
  admin-ui avatars through the shared initials formatter instead of producing empty avatar text.

---

### per-ticket notification failure badge (#571)

#### Added

- **`GET /entities/:id/notification-failures`** (agent and admin only): the channels a ticket's
  on-call notification failed on in the last 24 hours, newest first, with the time of each. It
  returns only the channel and the time, never the provider's error text, which stays in the
  admin-only audit log. A ticket the caller cannot see, or another tenant's, is a 404.
- **"Notification failed" badge** on the ticket detail page for admins and agents, showing the
  channels and how long ago the latest failure was.

### platform-admin logout error feedback (#877)

#### Fixed

- **Failed platform-admin logout attempts now show an inline retry message** instead of rejecting
  silently and leaving the operator without feedback.

---

### on-call duration metrics and the resolution SLO alert (#570)

#### Added

- **Three on-call routing metrics**: `openwind_oncall_resolution_duration_seconds` (how long
  `resolve_oncall` takes to reach an outcome, labelled by `outcome`),
  `openwind_notification_dispatch_duration_seconds` (time to dispatch one channel, labelled by
  `channel`) and `openwind_notification_policy_match_total` (where in the specificity chain a
  notification policy matched, labelled `matched_at`: `team_workflow`, `team`, `workflow`, `global`,
  `hardcoded_default`). The resolution histogram is recorded at the same points as
  `openwind_oncall_resolutions_total`, so their counts always agree. The histograms use second-scale
  bucket boundaries on purpose: OpenTelemetry's defaults are millisecond-scale, so a 20 ms
  resolution would otherwise read as a p99 of nearly 5 s.
- **`OncallResolutionSLOBreached` alert**: `resolve_oncall` p99 over 100 ms, measured over 15
  minutes because resolutions only happen when a ticket's team changes and can be hours apart.

---

### coverage-gap badge on tickets (#571)

#### Added

- **"No on-call coverage" badge on the ticket page, for agents and admins.** A ticket that has a team
  and no assignee shows the badge when that team has no active on-call schedule right now, so staff can
  see at a glance that the on-call routing could not assign it. It is never shown to customers, never
  shown once the ticket has an assignee or has reached a closed state, and the page makes no extra request for anyone who cannot
  see it. It uses the existing `GET /admin/on-call-schedules/current`, cached for a minute, so there
  is no API change. A team whose schedule exists but whose people cannot be resolved is not flagged.

---

### scheduler alert rules (#580)

#### Added

- **Three alerts for the temporal scheduler** in `docker/observability/alert.rules.yml`:
  `ScheduleExecutionFailureRateHigh` (more than 10% of schedule rule fires failing over 10 minutes),
  `ScheduleTickDurationSLOBreach` (tick p99 over 5 s) and `ScheduleExecutionDurationSLOBreach` (fire
  p99 over 10 s, measured over 15 minutes because fires can be hours apart), all warning severity. They need two new histograms,
  `openwind_schedule_tick_duration_ms` and `openwind_schedule_execution_duration_ms`, which the
  worker now records on every tick and every fire (the execution histogram is labelled by status
  only). The histogram buckets run to 60 s on purpose: with OpenTelemetry's default boundaries the
  top finite bucket is 10 s, so a slower fire would never push the p99 over 10 s and the alert could
  not fire.

### audit trail for permission changes (#640)

#### Added

- **Permission changes are now audit-logged.** Five new `admin_audit_log` actions: `access.granted`,
  `access.updated` and `access.revoked` (per-ticket access grants: direct grant, level change,
  revoke, and approval of an access request), `workflow.admins_updated` (the workflow admin list,
  including the creator becoming the first admin) and `workflow.transition_roles_updated` (which
  roles may fire a transition: creating, editing or deleting one, from the transition routes and
  the canvas save). Each is written in the same transaction as the change, so a change cannot
  commit without its audit entry. A no-op edit writes nothing, and a canvas save writes one entry
  however many transitions changed.
  Migration 0140 widens the action CHECK constraint.
- **A same-tenant access denial on a ticket read or comment is audited.** A customer refused by the
  ticket ACL on `GET /entities/:id` or when commenting now leaves a `ticket.view_denied` /
  `comment.access_denied` entry (actor type `user`), as the third-party API already did. The 404
  response is unchanged, and a missing record is never audited.

#### Notes

- User roles live in Zitadel, so a role granted or revoked there is outside this log; only
  OpenWind's own tables are covered. Cross-tenant access attempts are not logged: RLS makes another
  tenant's record indistinguishable from a missing one, so there is no denial to observe.

### audit log `action` filter

#### Added

- **`GET /admin/audit` can filter by `action`.** `?action=access.revoked` returns only entries with that
  audit action; combine it with `resourceType` and `resourceId` to ask what happened to one ticket, or
  with `from` and `to` for a time window. An unknown action is a `400 VALIDATION_ERROR` rather than an
  empty page, so a typo is visible. One action per request. Admin-only and tenant-scoped as before.
  The same filter is available to code through `queryAuditLog` in `@platform/audit`, which also gains
  an exported `ALL_AUDIT_ACTIONS` list.

### advisory locks work behind PgBouncer (#752)

#### Fixed

- **Tenant advisory locks now actually exclude concurrent holders behind PgBouncer.** Through
  PgBouncer's transaction pooling, two callers could both be granted the same lock (40 of 40 in a
  reproduction), so org-directory sync and sandbox reset had no real concurrency guard. Set
  `DATABASE_DIRECT_URL` to a direct Postgres `app_user` URL and locks use their own small pool
  (`DATABASE_LOCK_POOL_MAX`, default 5) straight to Postgres. `docker-compose.yml` and
  `.env.example` set it; with it unset, behaviour is unchanged. A lock whose unlock runs on a
  different backend, or fails, now logs an `advisory lock anomaly` error instead of passing silently.

### "any field" trigger warning (#767)

#### Changed

- **The automation wizard warns when a "Field changed" trigger is scoped to "— any field —"** — an
  inline note says the rule fires on every update to every record of the chosen entity type.

#### Added

- **`openwind_mention_record_failure_total` metric** counts resolved mentions the
  mention-resolution worker failed to record on a comment, so incomplete erasure scrubs can be
  alerted on (#769).

### admin-ui refactors: shared helpers, form state, access state (4 of 5, split from #772)

#### Changed

- **Shared helpers** — `withAlpha` and `avatarColor` (`lib/theme.ts`), `toWorkflowSlug`, `initials`,
  `singularize` and `formatFieldValue` (`lib/format.ts`) and a `useOutsideClick` hook replace
  copy-pasted private versions across admin-ui. The users and roster pages' avatar backgrounds now
  come from the shared `avatarColor`, so they change colour.
- **Form state** — ticket creation, the schedule-rule editor and the notification-policy editor and
  simulator each hold their fields in one typed object instead of one `useState` per field. No
  behaviour change. `ResolvePreview` is renamed `ResolveSimulator`.
- **Ticket access state** — `accessDenied` and the requester's own access-request status are
  derived during render instead of synced by effects, so an approved requester's overlay lifts on the
  next refresh. A failed background `/access` refresh keeps the last good list so the Access
  Restricted overlay can't drop for a denied viewer.

---

### admin-ui CSS hover states (3 of 5, split from #772)

#### Changed

- **Hover effects in admin-ui are CSS, not React state.** The 24 `useHoverStyle` calls (48
  `onMouseEnter` / `onMouseLeave` props) in the layout, notification bell, pickers, ticket
  create/detail, dashboard, analytics, users, modules, workflow designer and org directory are
  replaced by `:hover` rules in `index.css`, so hovering no longer re-renders components. Accent
  colours still follow the theme through CSS variables and `color-mix()`. `useHoverStyle` stays
  exported from `@platform/ui`; admin-ui no longer uses it.

---

### admin-ui startup and idle-logout hardening (5 of 5, split from #772)

#### Changed

- **Idle-logout activity listeners are passive and throttled** — the timer resets at most once per
  throttle window (up to 10 s) instead of on every mouse, scroll, touch or resize event, and the
  timeout is still measured from the latest activity, so a dropped event can't log a user out early.
  A rejected `logout()` still redirects to `/login`.
- **User avatars are local initials** instead of images from the DiceBear CDN, and the sidebar logo
  uses the existing `/favicon.svg` (the old `/ow-logo.png` was never in `public/`, so it 404'd).
- **`/env.js` loads with `defer`** so it no longer blocks HTML parsing.
- **The entity-type context value is memoized**, so its consumers no longer re-render on every
  provider render.

#### Fixed

- **A browser with blocked storage no longer breaks startup** — theme and accent reads and writes
  fall back to defaults, and a failing initial `getUser()` is caught instead of surfacing as an
  unhandled rejection.
- **A malformed CSS comment** that produced a `css-syntax-error` build warning.

---

### admin-ui route-level code splitting (1 of 5, split from #772)

#### Changed

- **All 32 admin-ui page routes are lazy-loaded** (`apps/admin-ui/src/lazy-routes.ts`). The entry
  chunk goes from about 1,436 kB to about 660 kB raw (about 402 kB to about 202 kB gzip, Vite's
  units). reactflow and dagre (with their d3 dependencies) now load only with the workflow canvas,
  and the Superset embed SDK only with the Reporting page. The sidebar and header stay mounted
  while a route loads.

#### Added

- **Route error boundary** — a page that fails to render or whose chunk fails to load shows a
  message inside the page area instead of blanking the app. A missing chunk offers Reload; any other
  error offers Retry and is logged. A tab left open across a redeploy reloads once to pick up the
  new chunks (guarded against a reload loop).
- **Entry bundle size gate** — `pnpm --filter @platform/admin-ui build` fails if the entry chunk
  exceeds 210 kB gzip (`apps/admin-ui/scripts/check-entry-size.mjs`). Vite's chunk-size warning
  limit drops from 700 to 680 kB raw.

---

### admin-ui request deduplication and session-scoped caches (2 of 5, split from #772)

#### Changed

- **One `/users` request is shared and cached for 60 seconds** (`fetchUsersShared`). Concurrent
  callers share a single in-flight request. It rejects when the request fails, so callers can show
  an error instead of an empty list; `useUsers()` returns `error`, and `UserRefPicker` shows
  "Couldn't load users" with a Retry button. The workflow records page and ticket detail keep
  falling back to an empty list.
- **Concurrent notification list (first page) and unread-count requests share one in-flight call.**
  A read issued after marking notifications read never joins a request that started before it.
- **The workflow records page fetches its first page of tickets together with the fields and
  users** (one round-trip fewer). A failed first load is retried and then shown as an error rather
  than as an empty board, and a dependency change or a filter toggled away and back no longer drops
  the response or leaves the refreshing indicator on.
- **Ticket detail** reads users from the shared cache and no longer requests comments, attachments
  or tags after a record that failed to load (403/404).

#### Added

- **A session-end signal** (`lib/session-events.ts`) emitted on logout, user unload, access-token
  expiry and a refresh the authorization server rejected. The users cache and the notification
  dedup reset on it, so a new login in the same tab never sees the previous identity's data. A
  network error or timeout during a silent refresh does not emit, so a flaky connection doesn't
  flush caches.

---

### MIS reporting (Stage 1 embedded + Stage 2 standalone)

#### Added

- **Embedded Superset reporting (track 3G, Stage 1)** — A Reporting page in admin-ui. Admins and
  agents get two dashboards (Tenant Overview, My Performance); customers get only their own. Users
  never see a Superset login: the API mints a 60-second, row-filtered pass per request and the embed
  SDK exchanges it. A filter bar led by the date range, with Status, Department, Assignee and
  Priority; on My Organisation Overview the SLA watch table sits directly under the four KPI numbers,
  and each ticket row links straight to the ticket in OpenWind. Superset
  starts with the rest of the stack on a fresh clone (`COMPOSE_PROFILES=reporting`), bound to
  loopback only, and provisions itself: a dedicated guest role, a read-only data connection, and both
  dashboards addressed by slug rather than hardcoded identifiers.
- **Standalone Superset with Zitadel sign-in (Stage 2)** — optional, off unless
  `SUPERSET_OAUTH_CLIENT_ID` is set. Roles are re-synced at every login; non-staff are narrowed to
  their own tickets by the database, whatever query they write. Every query and export is recorded
  in the platform audit log (`reporting.query_executed` / `reporting.exported`).
- **Helpdesk tickets gain a `department` field** (optional select).

#### Security

- **Reporting tenant isolation is enforced by the database, not by a filter** (migration 0112).
  `analytics_user` no longer bypasses row-level security; Superset stamps the caller's tenant onto
  each connection, so the platform's RLS policies apply to reporting queries exactly as they do to
  the API. A connection with no tenant returns no rows.
- **Own-rows boundary in the database** (0116) — a restrictive policy limits non-staff reporting
  sessions to tickets they raised or are assigned.
- **PII withheld by grant, not masked by a view** (0117–0124) — the reporting role cannot read
  `workflow_events.metadata`, `entity_instances.fields`/`search_vector` or `tenant_users.email`;
  reporting reads trigger-maintained projection columns instead. The old `workflow_events_masked`
  view executed with its owner's privileges, so RLS did not apply through it; it has been dropped
  (0119). The role reaches only the reporting tables (0113), and `pg_stat_statements` is no longer
  readable by `PUBLIC`.
- **Guest dashboard permissions no longer land on the anonymous role.** They were granted to
  Flask-AppBuilder's `Public` role, which is the role given to unauthenticated visitors, leaving
  Superset's dashboard/chart/dataset APIs answering `200` with no credentials. Provisioning now
  revokes them from `Public`, grants them to a dedicated `EmbeddedViewer` role, and refuses to run
  if the guest role is ever pointed back at `Public`.
- **Superset secrets fail startup in production when left at their development defaults**, rather
  than running on a published signing key — the mechanism behind CVE-2023-27524's attack class.
  The browser-facing and container-internal URLs are also validated as different in production.

#### Fixed

- **Sign-in no longer overwrites stored display names with the user id** when the token carries no
  name.
- **Login failures before the redirect are logged** instead of silently resetting the button.

---

### MIS reporting dashboards (spec only)

#### Added

- **Reporting dashboard specs (Apache Superset)** — Two specs replacing the Metabase-era reporting
  design: `docs/specs/superset-embedded-dashboarding.md` (Stage 1 — fixed dashboards embedded in
  admin-ui, tenant overview for admin/agent and my-performance for all roles) and
  `docs/specs/superset-standalone-with-zitadel.md` (Stage 2 — Superset on its own URL with Zitadel SSO
  for analysts). Design only; no runtime behaviour changes. Roadmap track **3G** added, with
  reporting moved out of the 2D row. Implementation is gated on an ADR for the reporting
  tenant-isolation boundary (#102–#106).

---

### dashboards and alerting (Stage 4)

#### Added

- **Grafana dashboards provisioning** — Auto-configured Prometheus datasource and provisioned "OpenWind Platform" dashboard displaying API traffic rates, latency percentiles, error rates, and queue depths (#507).
- **Alertmanager alerts configuration** — Mounted `alertmanager.yml` SMTP configuration pointing to local Mailhog container for developer alert emails (#507).
- **Prometheus alerting rules** — Added alert rules (`QueueDepthHigh`, `HttpErrorRateHigh`, `HttpLatencyHigh`) targeting BullMQ queue depth backups, HTTP latency, and 5xx error rate spikes (#507).

---

### compliance and data retention (Stage 3)

#### Added

- **GDPR per-user erasure endpoint** — Added `DELETE /users/:userId` route restricted to tenant admins, transactionally deleting user views, alerts, notifications, and api keys, and anonymizing user references across tickets, workflows, and events (#506).
- **IP allowlisting auth check** — Added client IP validation middleware (`enforceTenantIpAllowlist`) in Hono auth middleware resolving matching single IPs/CIDR subnets from `tenants.config.ip_allowlist` (#506).
- **Retention archival daily sweep** — Implemented repeatable BullMQ worker `retentionArchivalWorker` running daily at 04:00 to purge tenant workflow events, outbox events, and usage metrics older than `tenants.config.retention_days` (#506).

---

### usage metering and plan enforcement (Stage 2)

#### Added

- **Usage aggregation table** — Added `tenant_usage_daily` with strict Row-Level Security (RLS) policies, indexing on query patterns, and analytics annotations (#505).
- **Billing plan gate middleware** — Implemented `billingGate()` peer logic in Hono (`enforceTenantBillingGate`) incrementing daily API calls and blocking file uploads if storage quota is exceeded (#505).
- **Daily usage flusher worker** — Implemented scheduled BullMQ job `usageMeteringWorker` aggregating storage bytes and Redis counters, writing daily records, and triggering Novu plan alerts on state transitions (#505).
- **Plan degradation banner** — Global error banner listens for `X-Tenant-Degraded` responses and renders a dismissible warning banner linking to settings (#505).

---

### network status awareness (admin-ui)

#### Added

- **Global network status banner** — `apps/admin-ui` now shows a distinct "You're offline" /
  "Reconnecting…" / "Back online" banner instead of silent per-page failures when connectivity
  drops. A same-origin `/api/health` probe is the source of truth; `navigator.onLine` and the
  notifications socket's state are corroborating hints only (#403).

#### Fixed

- **Transport failures now surface a banner** — `doFetch()`'s catch previously threw silently on
  a network error or timeout with no `api:error` dispatch at all; it now signals the new network
  status store (#403).

---

### loopback host port mappings (Postgres, PgBouncer, OpenBao)

#### Security

- **Loopback-only host ports** — `postgres`, `pgbouncer`, and `openbao` host port mappings in
  `docker-compose.yml` are now restricted to `127.0.0.1` (loopback only) instead of `0.0.0.0`,
  preventing direct external network access to the database (dev credentials) and OpenBao
  secrets manager (`-dev` mode static root token) on server deployments (#454, #455).

#### Added

- **`OPENBAO_HOST_PORT`** & **`PGBOUNCER_HOST_PORT`** env vars — allow remapping OpenBao and
  PgBouncer host ports without editing `docker-compose.yml` directly (#454, #455).

---

### redis host port mapping

#### Added

- **`REDIS_HOST_PORT`** env var — remaps Redis's host port the same way `POSTGRES_HOST_PORT`/
  `ADMIN_UI_HOST_PORT` already do, fixing host-mode `pnpm test`/`pnpm dev` previously being
  unable to reach Redis at all (it had no host port mapping). Binds loopback-only
  (`127.0.0.1`), since Redis has no authentication configured.

---

### ticket due date

#### Added

- **Ticket due date** — every ticket now has a system-level `due_date`, independent of workflow
  state/SLA, editable by ticket-access users. Passing the due date fires a new
  `entity.due_date_overdue` automation trigger via its own decoupled outbox scheduler/worker, so
  `automation_rules` can notify on it without touching SLA machinery. Migration 0052.

#### Changed

- **Breaking**: `PATCH /entities/:id` (state changes on child tickets, `assignedTo`, `dueDate`,
  and `fields` edits) is now restricted to the record's creator, admin/agent, or a workflow
  admin — a user who is only the record's **assignee** no longer has write access and now
  receives `404`. Previously the assignee was treated the same as the creator/owner.

#### Fixed

- `apps/admin-ui/Dockerfile.dev` now builds workspace package dists (e.g. `@platform/ui`) before
  starting the dev server — a freshly-built image previously failed at runtime with
  `Failed to resolve entry for package "@platform/ui"`.

---

### child tickets, tender module, access requests

#### Added

##### Ticket & record features

- **Child tickets** — break any ticket into sub-tasks with their own workflow state, assignee, and due date. Depth (`max_child_depth`) and fan-out (`max_children_per_parent`) are configurable per workflow; archiving a parent cascades to its active children.
- **Access requests** — a non-privileged user can request read/comment/write access to a record they don't own; an admin, agent, or the record's owner approves or rejects, with a full history event and the grant applied atomically with the resolution.
- **Attachments** — file uploads on tickets and comments via presigned S3-compatible URLs, gated by the same record-level access check as the record itself.
- **My Tickets** (`GET /entities/my-tickets`) — a user-scoped view combining a customer's own tickets, tickets they're mentioned/granted access on, and their children, with per-workflow counts.
- **Multiple workflow admins** — `workflows.assigned_to` is now an array instead of a single user; the workflow detail page's settings access supports any number of designated admins.
- **Cross-org / instance-admin actor resolution** — activity history now resolves display names for users outside the record's own org (via a single-user Zitadel lookup fallback), instead of showing a truncated ID.

##### Modules

- `tender` — 8th standard module: tender/bid entity type, costing and approval sub-tasks via the child-ticket mechanism, Draft → Published → Bidding → Awarded/Closed workflow.

##### Database

- Migration 0025 — `workflows.assigned_to` changed from `text` to `text[]`
- Migration 0026 — soft-delete columns on `entity_relations`
- Migration 0027 — `max_child_depth` / `max_children_per_parent` on `workflows`
- Migration 0028 — `access_requests` table with RLS
- Migration 0029 — `file_attachments` table with RLS
- Migration 0030 — `files.uploaded_by` changed to `text` (Zitadel snowflake IDs)
- Migration 0031 — `resolve_api_key_by_hash` SECURITY DEFINER function (API-key lookup under RLS)
- Migration 0032 — `access_requests` `app_user` grant (was missing from 0028)
- Migration 0033 — `CHECK` constraints on `max_child_depth` / `max_children_per_parent`

#### Fixed

- Record-level ACL (`__accessUsers`) reads (`GET /:id/access`, child ticket listing) now consistently require the same read-access gate as the record's own `GET` route
- `read_only` access level was silently ignored by the read-access check — users with that grant always got a 404
- Several routes issued bare (non-`withTenantContext`) DB queries, silently returning empty results or throwing RLS violations under real-role enforcement (`automation-rules`, `api-keys`, `admin/audit`, `view-configs`, `entities/set-child-status`)
- CSV/XLSX export sanitizes leading `=`/`+`/`-`/`@` characters to prevent formula injection into spreadsheet apps
- JWT audience validation now fails closed instead of skipping the check when `ZITADEL_AUDIENCE` is unset
- Automation recursion depth is now carried through the outbox payload, preventing `MAX_DEPTH` from being silently reset on outbox-routed automation loops
- Auth middleware no longer force-writes `tenant_users` on every authenticated request (was an unconditional `onConflictDoUpdate`; now SELECT-then-conditional-write)
- `loadEntityType` (entity engine internal helper) now applies an explicit tenant filter matching `loadEntityFields`, instead of relying on RLS alone — closes the last helper in `engine.ts` missing the mandatory second isolation layer (#220)
- `deleteWorkflowState` checks if the deleted state is set as the workflow's `initialState` and throws `WORKFLOW_STATE_IN_USE` to block it (#310)
- Export worker and download route handler propagate `TENANT_DEACTIVATED` error code instead of confusingly mislabeling it as `EXPORT_EXPIRED` (#308)
- Background workers unified and deduplicated `isTenantActive` validation checks using a shared tenant guard (#306)

---

### Other changes

#### Security

- **Rate limiter no longer buckets on an unverified JWT claim** (#195) — the pre-auth flood guard
  used to decode (not verify) a bearer token's `org`/`sub` claim and bucket on it when present,
  letting a client evade its rate limit entirely by varying an unforgeable claim per request. The
  pre-auth stage now keys strictly on client IP; a new post-auth, tenant-scoped stage inside
  `requireAuth()` (`@platform/auth`) enforces the real per-tenant limit (100 req/min default) on the
  verified `auth.tenantId`, for both JWT and API-key traffic. Both stages share one sliding-window
  Redis implementation (moved to `@platform/redis`), which now fails open within a bounded 250ms
  timeout instead of potentially hanging a request if Redis is unreachable.
- **RLS on entity_types, workflows, workflow_states, workflow_transitions** — these four tables
  previously had no database-level tenant isolation, relying solely on application-layer ownership
  checks. `entity_types`/`workflows` now enforce a nullable-tenant RLS policy pair (system/template
  rows readable by all tenants, writable by none via the app role); `workflow_states`/
  `workflow_transitions` gained a `tenant_id NOT NULL` column and a standard tenant-scoped RLS pair.
  See ADR-007.

#### Changed

- **API error responses** — workflow and entity engine errors now return human-readable `message` fields instead of raw error codes. Affected codes: `INSTANCE_NOT_FOUND`, `TRANSITION_NOT_AVAILABLE`, `TRANSITION_FORBIDDEN`, `TRANSITION_LOCKED`, `CONDITION_NOT_MET`, `REQUIRED_FIELDS_MISSING`, `ENTITY_NOT_FOUND`, `FIELD_VALIDATION_FAILED`, and others. Clients that match on `error` code are unaffected; clients that display `message` directly will see improved copy.

#### Fixed

- **Automation `assign`/`create_entity` actions were declared but never dispatched** (#191) — a
  rule using either action type saved successfully and silently did nothing. Both are now wired
  up: `assign` writes `assignedTo` via `updateEntity`; `create_entity` creates a new instance via
  `createEntity`. See #218 for a known follow-up limitation this surfaces (unbounded recursion risk
  for a self-triggering `create_entity` rule, since `entity.created`'s outbox payload doesn't carry
  automation depth the way `entity.assigned`'s does).

#### Added

##### Admin UI

- Full admin application built with Refine + shadcn/ui:
  - Dashboard with KPI cards, module status, workflow counts, and entity-type summary
  - Workflow list with colorful per-row accents, mini state-flow visualisation, and search
  - Workflow detail — KPI strip, fields/states/transitions tables, inline editing
  - Templates (modules) page — install/uninstall modules with search and filter tabs
  - Entity type management — fields CRUD, instance list, instance detail
  - Customer records navigation — per-entity-type record lists with workflow-aware columns
  - Record detail — UX4G two-column layout, available transition buttons (previously broken), colored state badges, activity timeline
  - Dark/light theme with OS-preference detection and manual toggle
  - Responsive design at 900px / 768px / 640px / 480px breakpoints across all pages

##### Portal UI

- Customer-facing portal rebuilt from scratch:
  - Record list with workflow state badges and priority chips
  - Record detail with transition actions, field display, and activity history
  - Record create form with dynamic field rendering
  - Zitadel OIDC auth with role-based redirect (admin/agent → admin-ui, customer → portal)

##### API

- `GET /modules` — list all registered modules with per-tenant installed status
- `POST /modules/:slug/install` — install a module for a tenant (runs seed SQL)
- `POST /modules/:slug/uninstall` — uninstall a module and remove tenant config
- `GET /admin/view-configs/:entitySlug` — fetch view configuration for an entity type
- `POST /admin/view-configs/:entitySlug` — install default view configs
- `PATCH /admin/view-configs/:entitySlug` — override layout configuration
- `GET /platform/roles` — list Zitadel roles for the organisation
- `GET /platform/users` — list tenant users with display names
- `PATCH /workflows/:id` — update workflow name and active state
- `is_active` field on workflows — toggle workflows active/inactive (portal filters to active only)

##### Database

- Migration 0008 — `modules` table with RLS (tenant-scoped module registry)
- Migration 0009 — `view_configs` table with RLS (per-tenant layout overrides)
- Migration 0010 — `email` and `display_name` columns on `tenant_users`
- Migration 0011 — `is_active` boolean column on `workflows` (default `true`)

##### Modules (seed SQL)

- `helpdesk` — tickets, comments, articles, SLA workflow, automation rules, view configs
- `crm` — contacts, companies, deals, pipeline workflow
- `hrms` — employees, departments, leave requests workflow
- `reimbursements` — expense claims, approval workflow
- `projects` — tasks, milestones, project workflow
- `invoicing` — invoices, quotes, payment workflow
- `procurement` — purchase orders, vendor management, approval workflow

#### Fixed

- Workflow transitions were never fetched or rendered in the customer record detail page
- Module seed registry was not auto-populated on first list request
- Helpdesk seed rewritten as a single DO block to fix install errors on Postgres simple protocol
- Type cast errors in seed SQL for Postgres simple protocol
- `admin_audit_log`'s action allowlist never included `purge.completed`/`purge.failed` — every
  real tenant purge has been silently failing its completion/failure audit-trail write

---

### modular

#### Added

##### Admin UI — RBAC & access control

- **Role-based route guards** — `RequireAdmin` component wraps admin-only routes (`/users`, `/entity-types`, `/workflows` list/create); non-admin users are redirected to `/dashboard` instead of seeing a blank page or a 403
- **Workflow settings access for assignees** — users assigned to a workflow can now open its settings page; access is checked inside the component (admin or workflow assignee)
- **Templates page** — available to all authenticated users (previously admin-only); agents and customers can browse installed modules
- **Settings page** — accessible to all authenticated users; was previously gated too aggressively
- **Dashboard highlight** — active module cards are visually highlighted; the dashboard now surfaces the user's assigned workflows

##### Admin UI — User assignment

- **Searchable user picker** — `UserPicker` component with async search, avatar initials, and role badges; used for assigning users to entity instances
- **Assigned-to field** — create and edit forms surface the assignee picker; workflow records list shows the assigned user
- **Always-visible "New record" button** — previously hidden when no records existed; now always shown

##### Admin UI — Workflow detail

- **Workflow assignee field** — workflow settings page exposes an assignee picker so workflows can be owned by a specific user
- **Template preview modal** — clicking a template card opens a modal showing states, transitions, and field definitions before install
- **Dirty-state navigation guard** — leaving the workflow settings page with unsaved changes triggers a browser confirmation prompt (`useBlocker`)

##### Admin UI — Layout & UX

- **Records sidebar nav item** — links to `/records` alongside Automations, Workflows, and Templates
- **Full-width activity section** — record detail activity feed spans the full panel width for better readability
- **User-picker dropdown portal** — dropdown renders via React portal to escape `overflow:hidden` / z-index clipping in scroll containers

##### API

- `GET /platform/users` — filters users by organisation (Zitadel org scope) using the v2 userservice endpoint
- `assigned_to` field support on entity instances — create, update, and list routes accept and return the assignee user ID
- Migration `0020` — `assigned_to TEXT` column on `entity_instances` (nullable, no FK — user IDs are managed by Zitadel)
- Migration `0021` — entity `user_id` columns changed from UUID to TEXT to match Zitadel's string user IDs

##### Portal

- Zitadel OIDC auth — portal now authenticates via the same OIDC flow as admin-ui; role-based redirect sends customers to portal, agents/admins to admin-ui

##### Developer experience

- **Single-command setup** — `setup.sh` / `setup.bat` bootstraps the entire stack from zero: Postgres, Redis, Zitadel (generated at runtime, not committed), migrations, seed data, demo users
- **Modular Zitadel** — Zitadel is no longer inlined in `docker-compose.yml`; it runs as a separate compose project, joined via the `openwind_zitadel` external Docker network. This keeps the identity provider decoupled from the app stack
- **Service name prefixes** — all app containers renamed to `ow-*` (`ow-backend`, `ow-frontend`, `ow-database`, `ow-cache`, `ow-pgbouncer`) for clarity in multi-project Docker environments
- **Bootstrap container** — `Dockerfile.bootstrap` + `bootstrap` compose service runs migrations, seeds, and Zitadel config in one idempotent pass; safe to re-run
- **Configurable host ports** — `POSTGRES_HOST_PORT`, `ADMIN_UI_HOST_PORT` env vars let you remap host ports without editing compose files (useful when defaults conflict with other local services)

#### Changed

- `docker-compose.yml` — Zitadel service removed from main compose; `openwind_zitadel` external network moved to the gitignored `docker-compose.server.yml` overlay so `docker compose up -d` works on a fresh clone with no external network pre-created
- `vite.config.ts` — `allowedHosts` and proxy target are now env-var driven (`VITE_ALLOWED_HOSTS`, `VITE_API_PROXY_TARGET`); neither is set in a default local checkout

#### Fixed

- API calls from the admin-ui container now route through the Vite proxy (`/api`) instead of hitting `localhost:3000` directly (which is unreachable inside Docker)
- User-picker dropdown clipped by scroll containers — fixed with a React portal
- `assigned_to` field rejected UUID validation — relaxed to TEXT to match Zitadel string IDs
- Zitadel service account key parsing — added PKCS#1/PKCS#8 fallback and base64 decode path
- Portal auth redirect loop — portal now correctly identifies customer role and stays on portal routes
