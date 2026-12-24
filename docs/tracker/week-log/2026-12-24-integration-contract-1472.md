## 2026-12-24 — The integration contract between a product and OpenWind, specified (#1472)

**Session type:** Docs (spec)
**Issue:** #1472
**Branch:** `docs/PLAT-1472-integration-contract`

The owner decided on 2026-12-24 where OpenWind stops: it runs the process and holds the work item, and a product holds
the thing. This spec is the one contract both sides meet at.

### Done

- `docs/specs/integration-contract.md` (status `draft`): the source block on a work item (`sourceSystem`,
  `externalRef`, `sourceUrl`, `sourceVersion`, `sourceUpdatedAt`, declared copied fields), at most one open work item
  per source record, a decision that names the version it was made on, evidence kept with its hash, outbound events
  ordered by a per-work-item sequence, a stale flag, a contract version, people matched by email through the org
  directory with misses listed for an admin, an inbound webhook for tools that cannot call the API, and connection
  health. Write-back of status and notes into a tool that will never subscribe (through a connector, never a domain
  field); evidence that records who accepted it and when, with a file copy a rule can require alongside a link; a
  check-in and escalation to the manager when work goes stale; a trust level on every close (self-reported,
  evidenced, verified); and the person a source says performed a change, matched by email but never the actor.
  Sixteen requirements, each with what a test observes; ten invariants; a STRIDE table; a six-phase plan.
- Row in `docs/specs/README.md`; note on the 3A row of `docs/tracker/roadmap-tracker.md`.

### Good to know

- **Outbound events ride on #1237.** ADR-010 Decision 3 already decides how a caller subscribes to events
  (`event_subscriptions`), and it is not built. The spec uses it rather than a connector installation or the
  automation `webhook` action, so #1237 needs its sign-off before Phase 2.
- **There is no SLA warning event today**, only `workflow.sla_breached`. The spec asks for a warning point in the
  workflow engine, usable by any workflow (Q-8).
- **Twelve owner questions are open** (Q-1 to Q-12). Q-7 is deliberately narrower than a page snapshot: OpenWind never
  fetches a link, and a rule can require the person to attach a copy. Q-12 asks whether trust levels ship with
  evidence on close. Q-1 (source block as platform columns, so the one-open-item rule can
  be a constraint) and Q-3 (a team instead of a person on create) change existing contracts and may need ADR
  amendments, which humans write.
- Nothing in the spec is specific to AssetFlow (invariant V8).

### Verification

- Docs only: `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm test:isolation` N/A. Prettier run on the changed files.

### Later the same day: the questions answered

- PrabhuVijit agreed all twelve proposed answers. The spec moves to `review`, with T1 and T2 done.
- The ten answers that change an existing contract (Q-1 to Q-4 and Q-6 to Q-11) are drafted as ADR-012 Amendment 2,
  decisions C1 to C10, in `docs/specs/adr-012-amendment-2-draft.md`. ADR files are protected from agent edits, so the
  draft says how to place it: append it to ADR-012, update its header and the ADR index, and add pointer notes under
  ADR-010 Decision 3 and ADR-002 Amendment 1. A human places and accepts it; T3 starts after that.

### Review round 1 (PR #1484)

- **M-1:** a source update addressed without our id uses (`workflowId`, `sourceSystem`, `externalRef`). It goes to the
  open work item, else the latest closed one, else 404.
- **M-2:** the email-match signal to a service is accepted on purpose and documented: no synchronous error, and the
  service is in one tenant, admin-installed and rate-limited.
- **M-3:** evidence is immutable to users and services, but erasure and purge remove its content and leave a tombstone.
- **G-1:** a source update needs `transition`, not `comment`. This changes the Q-4 answer.
- **G-2:** a `sourceUpdatedAt` more than 5 minutes ahead is refused.
- **G-3:** C1 names a `closed_at` column for the one-open-item index.
- **G-4:** `summary` is capped at 4000 characters a value and 16 KB in all.
- **S-1 to S-6:**
  - S-1: a link hash covers only the URL string.
  - S-2: only verified emails match.
  - S-3: automation and SLA decisions read the current version.
  - S-4: held events are kept 7 days.
  - S-5: the `sourceUrl` host is shown beside the link.
  - S-6: the invariants are renumbered in order.

### Review round 2 (abmish, changes requested)

- **Process:** T1 is back to in progress. The questions table now separates the author's answers from the reviewer's
  decisions, all pending. The ADR-012 Amendment 2 draft says not to place it until abmish decides.
- **Scope:** five generic features moved to their own draft specs: transition-outcomes, evidence-on-close,
  trust-levels, stale-work-check-in and sla-warning-point. The contract now covers only the source block, the source
  update, events, write-back and health. The split-out specs add fields to it as additive changes. R8, R10, R16 and
  T9, T11, T12, T18 moved with them.
- **3:** `sourceSystem` comes from the caller's registration, never the request, so one service cannot claim another's
  records.
- **4:** a deciding transition on a source-linked work item records a snapshot of the copied fields.
- **5:** updates are ordered by a source-supplied `sourceRevision`. Ignored updates and conflicts are counted on health,
  a conflict recovers with a higher revision, and an admin can reset a runaway revision.
- **6:** R6 applies only to source-linked work items. A service may not make a deciding transition (D9, Q-13).
- **7:** the tombstone pseudonymises an erased acceptor, and the link hash is dropped (evidence-on-close).
- **Non-blocking:**
  - `verified` becomes `source-confirmed`.
  - `externalRef` is sent in the body only.
  - Held events live in #1237's delivery store and follow ADR-015.
  - The assignee email gets a record-of-processing entry.

### Review round 3 (abmish: second review and reviewer decisions)

- **Reviewer decisions** recorded in the questions table: Q-1, Q-2, Q-3, Q-4, Q-6, Q-9, Q-11 and Q-14 accepted, Q-10
  accepted as sequencing only, Q-13 accepted in principle. Each condition is met in this revision, and each row says
  where. T1 stays in progress until the re-review.
- **1, D9's safe default:** a service makes only transitions marked `servicePermitted`, which is off by default. A
  deciding transition, or a terminal one with no declared outcome, cannot be marked. New R17 and T20, in Phase 1.
- **2:** D9, R6, V6 and C2 now say the same thing. A service reaches only source-linked work items it created.
- **3:** the slug is stored once, as `registered_services.source_slug` (#1489). A partner key cannot send a source
  block. A slug is reserved, and moves only by an audited admin transfer.
- **4:** the decision snapshot keeps its sensitivity tags, is redacted as the live copy is, and is reached by erasure.
- **5:** a revision can be derived from a timestamp (epoch ms), but not from an etag. There is guidance for sources with
  several writers, and the inbound webhook mapping names the revision field.
- **6:** stale-work counts only a source update that changes `summary`. Check-in answers are in the app only.
- **Nits:**
  - evidence-on-close is keyed on terminal states and `closed_at`.
  - A `sourceDone` sent while the item is open is remembered.
  - Each held event stores the assignee id.
  - An SLA edit reschedules its warning.
  - R6 names the transition routes, the bulk behaviour and the modal.
- **Q-3 condition:** mandatory-ticket-fields R6 gains the planned team-in-place-of-assignee check.
- **Q-6 condition:** no record of processing exists in the product (client-onboarding §6.1 is a manual template), so
  an outbound personal-data register (T21) comes before T7 and T10.

### Review round 4 (abmish: "nearly there" at 4a773fcd)

- **1, ordering:** #1473 keeps `entity:ticket:transition` refused for service keys when minting is turned on: 422 at
  mint and rotate, and 403 on the transitions route. That lasts until T20 merges, and T20 lifts it in the same change.
  T20 now depends on #1473, not T3, and T5 depends on T20, because a source update needs `transition`.
- **2, `source_slug` on #1489:** not decided yet. T3 says so. The column goes into #1489's migration 0187 if its author
  agrees before it merges, and otherwise into T3's own migration.
- **3, reviewer decision:** the D9 residual is accepted for now. D9 and C2 now say that flagged transitions are
  reviewed when transition-outcomes lands, with a new R17 check.

### Review round 5 (abmish: slug transfer against access)

- **Chosen: access resolves through the slug (abmish's option 2), not a `created_by` rewrite.** For a service caller,
  "what it created" means the work items whose own `source_system` equals its slug. That is one check on the row, used
  by every third-party route and the service branch of `hasEntityAccess`. `created_by` keeps the true creator (S2).
- For a service actor, `actor_is_creator` and `actor_not_creator` use the same rule, so a successor counts as the
  creator for separation of duties. A person's access and guards are unchanged.
- Work items closed before the transfer are read-only to the successor (403 `SOURCE_TRANSFERRED_READ_ONLY`). The old
  service is disabled and loses its slug: 401, and 404 if it is re-enabled.
- R2 gains a check for each of these. The draft's "Amends" line names S2 and S5 for transfer.
- T3 records that `source_slug` comes from #1489 (agreed 2026-12-24; the hand-off is in a comment on #1489).

### Review round 6 (abmish: items with no source block)

- **Precedence rule (abmish's preferred option) in D3, C1 and T3:** if a work item has a `source_system`, the slug
  decides, and `created_by` is ignored for a service caller. If it has none, `created_by` decides, as today. This keeps
  access for items a service creates through the existing ticket API before T3, and keeps a re-enabled old service out
  of its former items.
- D9 and C2 no longer claim that every service item has a source block: the `servicePermitted` rule covers every
  service transition, and the version check applies only where there is a source block.
- R2 gains three checks: an item with no source block stays the service's after T3, a re-enabled old service gets 404,
  and the slug and creator tests agree for items that have a `source_system`.
