# ADR-012: Third-Party API Access to OpenWind Tickets

**Status:** Accepted.  
**Date:** 2026-08-20.  
**Deciders:** Feature author + external design reviewer (7 rounds, see Context).  
**Related to:** ADR-008 (API Key Credential Lifecycle Hardening — this ADR adopts its
`api_keys` mechanism and extends it with action-scopes and a Zitadel Client ID field), ADR-010
(Inbound Partner API — this is the concrete Tier-1 implementation ADR-010 anticipated),
ADR-001 (Multitenancy/RLS — tenant-match enforcement here reuses that model).  
**Supersedes:** —  
**Superseded by:** —  
**Amended by:** Amendment 1 (2026-12-23, accepted 2026-12-23); Amendment 2 (2026-12-25, accepted 2026-12-25), at the end of this document

> **Naming note (2026-12-23).** "Tier 2" means two different things in the accepted ADRs. In ADR-010 it is trusted in-house sibling products with cross-tenant or platform-level access (deferred). In ADR-012 Decision 2 it was a dropped fallback list of approved identities for applications without Zitadel login. Neither is the other.

**Full behavioral detail lives in `docs/third-party-api-design.md` (canonical) and
`docs/specs/third-party-api-phase-*.md` (phased implementation specs, indexed in the design doc) — this ADR captures
the decisions and their rationale, not every endpoint/limit/header. Read those two documents
for anything this ADR doesn't answer.**

---

## Context

External applications need to create and manage OpenWind support tickets via API — without a
human logging into OpenWind itself — while keeping every action attributable to a real person
and governed by the same access rules as the UI. This rides on top of ADR-008's `api_key`
mechanism and is the concrete Tier-1 partner-API slice ADR-010 anticipated but left unspecified.

The design went through 7 rounds of review before implementation began (2026-08-14 to
2026-08-20): an initial interview-driven draft, an external security review (12 findings),
two internal adversarial passes (11 + 4 findings), a second external review (6 further
architectural findings plus 2 additions), a sixth round triggered by a reviewer who,
asked to produce an ADR from this design, instead authored a full competing ADR draft
independently — cross-checking it surfaced one genuine unresolved gap (attachment scan-failure
handling) plus a worthwhile third rate-limit tier and a couple of smaller hardening details —
and a seventh round, a further independent security review of a similar competing ADR draft,
which surfaced one HIGH finding (a tenant-purge gap in exactly the same compliance class as
round six's rate-limit/logging hardening, but reaching a different field) and three MEDIUM
findings (a mention-resolution timing side-channel, an unspecified presigned-URL scope, and an
underspecified idempotency-hash algorithm). Three rounds' findings changed the architecture
materially enough to be called out as their own decisions below (#3/#6 from round 5, #8 and part
of #6 from round 6, and refinements to #6/#7/#9 from round 7). The full history of what was
found and how it was resolved is in `docs/third-party-api-design.md`'s inline round-by-round
annotations and change log — not reproduced here.

---

## Decision

1. **Every API request carries two independently-verified identities: the application (API
   key) and the acting person (a real Zitadel-issued token), never just one.** A key alone is
   never sufficient to attribute an action to a person — the person's own short-lived access
   token (from logging into the third-party application) is forwarded and verified exactly as
   OpenWind verifies a direct human login: signature, issuer, expiry, tenant/org membership,
   and — critically — **audience (`aud`)**, checked against a Zitadel Client ID registered
   per-key at creation time (not a single shared "OpenWind" value, which would not match any
   legitimate token given how these tokens actually flow). A local 15-minute max-token-age
   check is enforced independent of Zitadel's own configured expiry, so this feature's
   freshness guarantee doesn't silently degrade if that external setting is ever changed for
   an unrelated reason.

2. **No fallback identity tier.** An earlier draft included an admin-curated "approved
   identity list" fallback (Tier 2) for applications not using Zitadel-based login. This was
   built, then explicitly dropped: it's a strictly weaker guarantee than token-based
   verification, no real non-SSO integration has ever been named as needing it, and shipping
   an unused, harder-to-audit fallback was judged worse than building it later against an
   actual requirement if one materializes.

3. **Key permissions are the platform's existing action-scope system
   (`entity:ticket:<verb>`, from ADR-008/migration 0055) from day one — not a separately-built
   coarse tier.** The original plan was a simple read-only/read-write boolean, with real
   per-action scoping deferred as a prerequisite only before external issuance. Once it was
   established the real scoping system already exists in the codebase, building the coarse
   tier first would have meant either throwing that work away or never adopting the real
   system. "Read-only" and "Read-write" survive only as two creation-time UI presets mapping
   to fixed scope sets — the actual enforcement is always scope intersection (key scopes ∩
   person's real RBAC ∩ tenant RLS), with no separate boolean check anywhere in the schema.
   This also removes the former "internal-testing vs. external-ready" scoping gap entirely.

4. **Every ticket-level action requiring existing access (comment, fetch, transition,
   sub-ticket) is gated by the ticket's own access list — the same list the UI already
   enforces.** Creating a new ticket has no such gate (any authorized application/person can
   create), but the creator identity is always recorded. A person not on a ticket's access
   list gets the identical response whether the ticket exists or not, closing a
   ticket-existence oracle.

5. **Privilege escalation is always human-approved; no API can grant elevated access to
   itself or check access in advance.** Tagging an unlisted-but-workflow-known person can, per
   a per-workflow toggle defaulting **off**, either auto-grant read-only (matching pre-existing
   UI behavior) or create a human-approvable access request — defaulting off because a single
   unauthorized read-grant on one sensitive ticket (an HR case, a security incident) was judged
   a real problem on its own, not just a volume concern. Escalating to write (comment) access
   always goes through the existing access-request/approval flow; there is no path, ever, to
   obtain transition/edit rights this way — those remain reserved for creator/assignee/workflow
   admin, identically for API and human callers. **Mention resolution itself runs fully
   asynchronously, after the comment-posting request already returns** — not inline within that
   request. An identical API response across all three tagging outcomes (already-has-access,
   auto-grant/access-request, no-access) closes the leak at the response level, but the three
   outcomes still do materially different amounts of DB work if resolved synchronously, which is
   itself a measurable timing side-channel for enumerating valid usernames. Making resolution
   async (a background worker, mirroring how the attachment AV scan already works) removes
   timing as a signal entirely instead of narrowing the gap — at the cost of the access
   grant/request notification landing a beat after the comment appears, rather than instantly.

6. **File attachments use a presigned, direct-to-storage upload flow, not file content
   embedded in the ticket/comment JSON request.** An earlier draft sent files base64-encoded
   inside the same JSON body, reasoning that reusing the existing JSON validation pipeline
   avoided a second parser as attack surface. That held for one small file, but the allowed
   limits (10 files × 10MB) meant a single request could carry ~133MB of base64 text requiring
   full in-memory buffering — a genuine DoS/memory-spike risk, not just a theoretical one. The
   flow now follows the Stripe/GitHub/S3 pattern: request an upload slot (expires after 5
   minutes if unused) → `PUT` raw bytes directly to storage → reference the resulting
   attachment ID when creating the ticket/comment. File bytes never reach OpenWind's JSON
   parser. **The upload slot's presigned URL is explicitly object-key-scoped to that one exact
   storage path, valid for exactly one PUT — never scoped to the tenant's whole storage prefix.**
   A prefix-scoped URL would let its holder overwrite a different, already-scanned,
   already-linked attachment after the fact; pinning it to one key for one PUT closes that off. **Ticket/comment creation does not block on the AV scan finishing** — it succeeds
   immediately with the attachment in a `scanning` state; only the download is gated on the
   scan reaching `ready`, and downloads carry `Content-Security-Policy: sandbox` alongside the
   existing filename-sanitized `Content-Disposition` header. **If the scan later fails,** the
   attachment is quarantined and the ticket/comment gains an automatic system note explaining
   why, fully logged and raising an admin alert — the third party is not actively notified,
   since its original request already returned success and building a one-off notification
   channel for this case would overlap with the separate connector/webhook-gateway initiative
   (ADR-009); it sees the note the normal way if it reads the ticket back.

7. **Every application/person action is logged to a dedicated, admin-only Access Logs
   screen — separate from the ticket's own timeline, which only shows successful actions.**
   The dual identity is recorded as actor type `api_key` plus a separate field always carrying
   the acting person's identity, so investigation works whether searching by key or by person.
   Automated misuse alerts (repeated auth failures, volume spikes, tagging-cap breaches)
   proactively notify admins rather than relying on manual review. Detailed log rows age out
   on a rolling 90-day window; aggregate counts are retained long-term; a tenant purge
   triggers immediate anonymization of that tenant's rows (not deletion of the row itself),
   closing a live DPDP/GDPR compliance gap rather than an indefinite-retention stance. **Purge
   anonymization must explicitly reach the acting-person field described above, not just the
   application-identity columns** — whatever that field's underlying storage shape turns out to
   be at implementation time (a plain column vs. a value nested in a JSON blob), a purge
   statement scoped only to named columns can silently miss a nested value entirely, leaving real
   personal data intact despite an apparently-successful purge. This is called out as its own
   required, separately-tested implementation step, not assumed to fall out of the column-level
   fix for free.

8. **Three-tier rate limiting: per (key, person), per key, and per tenant.** 20 req/min per
   application-and-person pair prevents one person's usage from starving others on the same
   key; 200 req/min per key bounds a key's total traffic regardless of how many people act
   through it (the per-person tier alone doesn't bound this — a key fanning out across many
   valid people could otherwise scale unbounded); and a **per-tenant configurable ceiling**,
   admin-editable and defaulting to a sane platform-wide value, bounds a tenant's aggregate
   traffic across every key it holds combined. The tenant tier is deliberately not tied to a
   pricing/plan model (none exists today) — a forward-compatible seam so a future plan tier can
   simply supply this same field's default later, without rework.

9. **Idempotency keys (caller-supplied, per action) prevent duplicate execution on retry,
   scoped to `(api_key_id, tenant_id, acting person)`.** Same key + same canonicalized content
   returns the cached result; same key + different content is rejected as a conflict. A
   short-lived (30s), first-come-first-served lock prevents two simultaneous identical requests
   from both executing before either caches a result — a concurrent duplicate gets `409` with a
   short `Retry-After`, not queued to wait. **"Canonicalized content" means RFC 8785 (JSON
   Canonicalization Scheme) applied to the request body**, not an informally-described
   sorted-keys rule — RFC 8785 already answers the ambiguities (key sort depth, array ordering,
   Unicode normalization, numeric formatting) an in-house definition would otherwise leave open,
   any of which could cause two SDKs to hash the same logical request two different ways and
   turn a legitimate retry into a false conflict rejection.

10. **Key lifecycle: human-only minting, instant revoke, 24h-grace rotate, a distinct
    "Emergency Rotate" for suspected compromise, and automatic 3-month expiry.** Rotation
    lineage is capped at two keys (one dying, one active) — a second rotate during an active
    grace window kills the dying predecessor instantly rather than growing a longer chain.
    Emergency Rotate treats a live rotation pair as one tainted unit, killing both. Every key
    requires a formal application record (name, admin contact email, Zitadel Client ID) rather
    than a free-text label — the contact email unblocks a deferred expiry-notification
    fast-follow, and the Client ID is what makes Decision #1's audience check correct.

---

## Consequences

### Positive

- Impersonation is cryptographically bounded to real, currently-valid, correctly-audienced
  Zitadel tokens — not merely a claimed identity, and not a key alone.
- No throwaway authorization work: the real action-scope system is live from the first key
  minted, with no gap between internal testing and external readiness on that dimension.
- The attachment flow removes a genuine DoS vector at its architectural root rather than
  capping around it, matching how comparable partner-facing APIs (Stripe, GitHub, S3) already
  solve this.
- Every workflow gets a real choice about whether mention-driven access grants are automatic
  or human-approved — a single confidential-ticket exposure is treated as seriously as a mass
  one.
- Log retention now has an actual, defensible compliance posture (rolling window + prompt
  anonymization on erasure) instead of an open-ended "revisit later."

### Negative and mitigations

- **The presigned-upload flow is a bigger integration surface for third parties than a
  single API call** — a 3-step flow instead of 1, plus a new orphaned-upload cleanup job on
  OpenWind's side. Mitigation: this is the industry-standard shape; any partner integrating
  with a comparably-sized API has almost certainly built this pattern before.
- **Dropping Tier 2 (Decision #2) means any future non-SSO third party has no fallback path
  at all** until one is designed against a real requirement. Mitigation: no such requirement
  exists today; building it now would have been speculative, unreviewed code.
- **The per-workflow auto-grant-off default (Decision #5) adds an approval step to a
  previously-frictionless UI behavior** for every workflow that doesn't explicitly opt back
  in. Mitigation: this is a one-time per-workflow admin setting, not a per-mention cost.
- **The dual-identity audit schema (Decision #7) requires a new column/field on the existing
  `admin_audit_log`**, not just a value change to `actor_type`. Mitigation: additive migration,
  no existing read/write path breaks, consistent with how ADR-008 already extended this table.
- **Async attachment scanning (Decision #6) means a ticket/comment can briefly exist referencing
  an attachment that later fails validation and gets quarantined.** Mitigation: this window is
  bounded by the AV scan's own duration (typically seconds), the failure path is fully specified
  (system note + admin alert), and the alternative — blocking every ticket/comment creation on a
  synchronous scan — was judged worse for API responsiveness across the overwhelming majority of
  clean-file cases.
- **Async mention resolution (Decision #5) means a tagged person's access grant or access-request
  notification lands a beat after the comment itself appears, not instantly.** Mitigation: this
  is the same trade-off already accepted for attachment scanning, expected to be low-latency
  (milliseconds to a few seconds under normal load), and it's the only way to fully remove the
  timing side-channel rather than just narrowing it.

---

## Deferred Decisions

| Deferred Item                                                                                         | Trigger to Revisit                                                                                                                                 | Why Deferred Now                                                                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Headless/system accounts (`actor_type = 'system'`, not tied to any acting person)                     | A concrete in-house sibling product needing non-interactive background sync                                                                        | Preserves the strict human-attribution standard this design is built around; no real day-one consumer exists. Consistent with ADR-008/ADR-010's own deferral of speculative machine-identity work. |
| Field-level read redaction beyond existing workflow RBAC                                              | A partner integration needing partial field masking within a ticket it can otherwise fully read                                                    | Existing workflow RBAC + the sensitivity redactor (ADR-009 Decision #10) already governs what a read-scoped key sees, matching an equivalent-role human — sufficient for v1.                       |
| Active outbound notification to a third party when its own uploaded attachment fails an async AV scan | A general-purpose outbound webhook/callback channel exists for this API (would ride on the separate connector/webhook-gateway initiative, ADR-009) | Building a one-off notification channel for this single case is disproportionate; the third party can already see the failure by reading the ticket/comment back through the API it already uses.  |

> **Update (2026-12-23).** The first row's trigger has fired for single-tenant use. AssetFlow and FieldFlow are in-house sibling products that need non-interactive calls inside one tenant, for example a maintenance plan coming due and creating a task, and Decision 1's person token cannot be present there. The owner chose to build this as an in-tenant service key, with the audit log naming the service. It is not cross-tenant, so ADR-010's Tier 2 stays deferred. The amendment is drafted as Amendment 1 (Proposed, at the end of this document) and carries its own credential lifecycle (rotation, revocation, monitoring), as ADR-010's deferred row requires. (Note, 2026-12-25: Amendment 1 was accepted on 2026-12-23 and has since been built; see its status line.)

---

## Open Questions

### OQ-1: How/when to notify an application owner their key is nearing 3-month expiry (email or similar).

**Status:** Resolved (2026-12-09)

**Correction (2026-08-24):** only the Key Management UI badge actually shipped (`apps/admin-ui/src/pages/api-keys/index.tsx`) — the `X-API-Key-Expires-At` response header claimed above does not exist in `apps/api/src`. Track the header as an actual follow-up task, not evidence this OQ is closed; the email-notification piece remains genuinely deferred as originally stated. 2026-09-28 review: still only the Key Management UI badge; no `X-API-Key-Expires-At` header and no email notification exist in `apps/api/src`. **Recommended (2026-09-28), pending acceptance:** track the response-header piece as a small standalone follow-up (cheap, useful for programmatic partner clients), and treat email notification as genuinely deferred until Novu-based notification infra (`packages/notifications`) is wired to a non-workflow trigger source. **Resolved (2026-12-09, owner decision in the [decisions table](README.md)):** all three pieces are built. The admin UI warns admins with a banner when a key is about to expire (#1284); the person who created the key gets an in-app notification and an e-mail at 14 and again at 3 days before it expires (#1286); and every successful API-key response carries `X-API-Key-Expires-At`, an ISO 8601 UTC time (#1295). The "genuinely deferred" note above is superseded: the e-mail did not wait for a separate notification source.

### OQ-2: Rate-limit ceilings for third-party partner-API traffic: the access-grants-via-tagging cap, and a partner-API-specific ceiling separate from the general 600/min tenant limit.

**Status:** Resolved (owner decision 2026-12-23)

**Partially resolved (2026-08-24):** the access-grants-via-tagging cap is now pinned at 5 grants/ticket/hour (`AUTO_GRANT_RATE_LIMIT`/`AUTO_GRANT_RATE_WINDOW_SECONDS`, PR #470). **Still open:** the per-tenant rate-limit ceiling specific to third-party partner-API traffic — `RATE_LIMIT_TENANT_PER_MIN` (600/min default) is the pre-existing general tenant limit (issue #195), not partner-API-specific; no dedicated ceiling was found. This is exactly the gap ADR-013 (`docs/decisions/ADR-013-unified-rate-limiting-strategy.md`, accepted 2026-08-24) already designs a mechanism for — Decision #4's tier-assignment work resolves this remainder once implemented. Tagging cap confirmed via PR #470 diff. 2026-09-28 review (corrected after verification): a per-key aggregate tier is wired on top of the tenant tier in `packages/auth/src/middleware.ts` (ADR-012 Phase G, ADR-013). A separate _per-tenant_ partner ceiling does not exist; `RATE_LIMIT_TENANT_PER_MIN` still covers the tenant. **Recommended (2026-09-28), pending acceptance:** treat the per-key tier as the partner-API ceiling and close OQ-2, unless a tenant-level partner budget is wanted, in which case file an issue.

**Owner decision (2026-12-23, in conversation; linked from the index):** the recommendation is accepted. The per-key tier is the partner-API ceiling, and the question is closed.

### OQ-3: Whether Access Log retention (90-day rolling + purge-anonymization) needs a _formal_ documented policy beyond this ADR/design doc, if a partner's DPA later demands one.

**Status:** Open. Trigger: a partner contract or DPA raises it

Current policy is believed DPDP/GDPR-consistent; revisit if a concrete external requirement says otherwise. 2026-09-28 review: no external DPA requirement exists yet. **Recommended (2026-09-28), pending acceptance:** leave as-is; revisit only if a real partner contract raises it — do not pre-build a formal policy doc speculatively.

**Owner decision (2026-12-23, in conversation; linked from the index):** the recommendation is accepted. Left as is.

---

## Implementation status

Removed 2026-12-23. This list was written when the ADR was accepted and was never re-verified; it has carried a "Historical" banner since 2026-12-08 and some of it was out of date. Delivery state is in [roadmap-tracker.md](../tracker/roadmap-tracker.md) and `docs/tracker/week-log/`. The removed list is in the git history of this file.

---

## Amendment 1 (2026-12-23): an in-tenant service key

**Status:** Accepted (owner, 2026-12-23: approval is acceptance; [decision comment](https://github.com/TinyPhi/OpenWind/pull/1461#issuecomment-7999688772)), with [owner's answers](https://github.com/TinyPhi/OpenWind/pull/1461#issuecomment-7998064213). Drafted at the owner's instruction on 2026-12-23. The owner decided the direction the same day (an in-tenant service key, single-tenant, the audit log naming the service, its own credential lifecycle); the design below follows from it. Built in #1489, #1524 and #1525, with the follow-ups #1554, #1555, #1556, #1557 and #1560; #1473 closed 2026-12-25 (note added 2026-12-25, #1588). The build got `/security-review`.

**Amends:** Decision 1 (two identities), Decision 3 (scopes), Decision 7 (Access Logs), Decision 8 (rate limits), Decision 9 (idempotency) and Decision 10 (key lifecycle), for one new kind of caller. Resolves the first Deferred Decisions row for single-tenant use. ADR-010's Tier 2 (cross-tenant or platform-level callers) stays deferred.

### Context

Decision 1 says every request carries two verified identities, an application and a real person. That holds for a partner whose people log in to the partner's own product. It cannot hold for a product that acts with no person present: a maintenance plan comes due and the product creates a task. The trigger on the first deferred row (a concrete in-house sibling product needing non-interactive calls) has fired for AssetFlow and FieldFlow, inside one tenant at a time.

Four facts about the code shape the design:

- A third-party key without a registered Client ID is refused by `requireActingPerson`, so today a person-less key cannot work at all.
- Access to a ticket through this API is the creator, assignee or `__accessUsers` list only, because the acting person is given no roles. Whoever creates a ticket must therefore be a stable identity, or it cannot read it back.
- Rotation inserts a **new** key row with a new id (`rotatedFrom` points at the old one), and the key's own actor id is `apikey:<id>`. That id changes at every rotation and cannot be the creator.
- The Access Log is filtered on actor type `api_key`, so a row with any other actor type would not appear in it.

### Decision S1 — a service key is a distinct kind, set by a human at minting, never inferred

A key is a service key only because a human administrator minted it as one. A missing person token is never a reason to treat a request as a service call: a third-party key sent without its person token is refused exactly as today. A service key never accepts a person token; a request that carries one is refused, so a leaked service key cannot be turned into a person's action. Minting stays human-only, as in Decision 10.

### Decision S2 — the service has one stable identity, which is the creator

Each service key belongs to a registered service: a name (the product), the one tenant, and an administrator contact. The service has a stable id that survives rotation, written as `service:<id>`. That id, and not the key's id, is what the service's tickets, comments and idempotency records carry as their creator and actor, and what the Access Log resolves to the registered service name. A ticket the service creates shows as "created by" that name on its timeline. The registered service is a small tenant-scoped table (id, name, contact, status) that key rows point at (owner decision, Q-A1).

### Decision S3 — verification is the key and the registered service, with no audience check

There is no person token, so there is no Client ID and no audience to check. The key is verified as every key is (hash, expiry, revocation, tenant from the key row), and it is bound to its registered service. A service key works in one tenant only; nothing in this amendment lets it name or reach another.

### Decision S4 — the audit names the service

A service call is written with a new actor type, `service`, beside `user`, `api_key` and `system`. The actor id is `service:<id>`, the same stable id the service's records carry (S2), so what one service did can be listed across rotations; the id of the key that authenticated is recorded in the entry's details. The acting-person column stays empty (it is already empty for every non-third-party actor), and the Access Log shows the registered service name. The Access Log's filter on `api_key` is widened so a service row is not silently hidden from the screen that exists to show it.

### Decision S5 — scopes are the existing six verbs, and access is what the service created

A service key may hold only the six ticket verbs of Decision 3 (create, read, comment, transition, subticket, attach). There is no delete verb, so a service can never delete. The rule "scope intersected with the person's own rights" becomes "scope intersected with the service's own access", which under the access model above is the tickets it created. A service cannot be assigned a ticket (an assignee must be a tenant member), so assignment never widens its access. It reads and acts on nothing else. It holds no roles, so there is no administrator bypass.

### Decision S6 — a service cannot grant access

Decision 5 says no API can grant elevated access. A comment written by a service has no human intent behind a tag, so a mention in it is stored as text and resolves to nothing: no auto-grant and no access request. (Owner decision, Q-A3.)

### Decision S7 — lifecycle

A service key is minted by a human, has its own expiry, rotates with the 24-hour grace of Decision 10 (a service can switch keys without stopping), is revoked instantly, and has Emergency Rotate for a leaked key. Three differences from a partner key, because a service must not stop:

- **Its lifetime is its own**: 12 months, not the fixed three months that today applies to every action-scoped key (owner decision, Q-A2).
- **The expiry notice must reach more than one person.** Today the notice (in-app and e-mail at 14 and 3 days, ADR-012 OQ-1) goes to the person who created the key. A service outlives that person's role, so the notice also goes to the registered service's contact address. The contact should be a role or group mailbox, not a person's address, because a person's address is personal data that erasure and the data export would otherwise miss; if one is entered anyway, the build adds it to both.
- **Rotating or revoking a key never changes the service id**, so the service's tickets stay readable by its next key.
- **The key is held in the product's secret manager**, never in a config file or a repository (owner decision, Q-A4). This is a rule in the service-key runbook entry, written with the build.

### Decision S8 — rate limits and idempotency

The per-key and per-tenant tiers of Decision 8 apply unchanged, and the owner's 2026-12-23 decision that the per-key tier is the ceiling stands. The per-(key, person) tier has no person and does not apply. For a service call the service id fills the person slot of the idempotency key, so a retried batch does not create duplicates; the `Idempotency-Key` header is **mandatory** on a service's create and transition calls. It stays optional for partners.

### Decision S9 — provisioning stays manual

One service per product per tenant. Creating the tenant and minting the key stay a human act (a platform administrator or a tenant administrator, as for any key); there is no self-service. Nothing here lets a product mint its own key.

### Decision S10 — retention and erasure need no change; the misuse alerts apply unchanged

User erasure pseudonymises a row only when its acting person or actor equals the erased user's id, and a `service:` id is never a user id, so a service's rows are untouched and need no scrub. The Access Log keeps its 90-day detail window. The scope-denial and request-volume alerts are keyed on the tenant and the key's actor id, not on a person, so they cover a service key as they stand.

### Consequences

- **Build work (built, 2026-12-25: #1489, #1524, #1525 and follow-ups; #1588):** a way to mark a key as a service and to register the service (Q-A1); `requireActingPerson` becomes a choice between person and service, with the S1 refusals; the code that reads `created_by` as a user (below); the routes that read `actingPerson` (tickets, comments, transitions, attachments, children, workflow fields, idempotency) read a caller identity that is either a person or a service; the Access Log filter and display; the expiry notice to the service contact; and the mandatory idempotency header for service calls. The admin screen that mints keys gains a service option.
- **Code that reads a creator as a person.** `created_by` is `text`, so `service:<id>` fits the column, but code that treats it as a user id must handle a service deliberately: the transition conditions `actor_is_creator` and `actor_not_creator` (`packages/workflow-engine/src/condition-evaluator.ts`), which carry segregation of duties; the recipient lists that add the creator as a notification recipient (`apps/worker/src/notification-recipients.ts`), which must skip a `service:` creator and not look it up as a user; and any display-name lookup through the identity provider. The build repeats a search for every reader of `created_by` and `createdBy`, including the user data export and mention resolution, and records the expected behaviour for each before merge.
- **Tests:** a service key creates and then reads its own ticket, before and after a rotation; it cannot read a ticket it did not create; tenant A's service key cannot reach tenant B; a third-party key without its person token is still refused; a service key that carries a person token is refused; a service's rows survive an erasure sweep untouched; a service row appears in the Access Log; a retried create with the same idempotency key does not duplicate; a service key's mention resolves to nothing; a service-created ticket passes a transition guarded by a segregation-of-duties condition; a service's notification recipients skip its creator id without an error. The usual tenant-isolation test for the new table or column.
- **Security review:** this touches auth, a key kind and the audit log, so `/security-review` is required on the build.
- **Risks:** a service key is a long-lived secret with no person behind it. A leaked key can create tickets in its tenant until it is rotated, which is why the lifetime is bounded, the scopes are narrow, nothing can be deleted, and the alerts and Emergency Rotate apply.

### Open questions

**Q-A1: how is the registered service stored?** Status: answered (owner, 2026-12-23). A small tenant-scoped table (id, name, contact, status) that key rows point at, as S2 says.

**Q-A2: how long does a service key live?** Status: answered (owner, 2026-12-23). 12 months, with the expiry notice at 14 and 3 days to both the person who created the key and the service's contact address, as S7 says.

**Q-A3: should a mention in a service's comment do anything?** Status: answered (owner, 2026-12-23). Nothing; it is stored as text, as S6 says. If a product needs to notify a person, that is a notification, not an access grant.

**Q-A4: what hardening should a service key carry beyond S1 to S10?** Status: answered (owner, 2026-12-23). The key is held in the product's secret manager and never in a config file or a repository; this is a rule in the service-key runbook entry written with the build. An optional source-IP allow-list and a notice to the other tenant admins when a key is minted are not part of this amendment.

---

## Amendment 2 (2026-12-25): the integration contract

**Status:** Accepted (owner, 2026-12-25: approval is acceptance; accepted complete as it stands at `224b235c`, C2's transition-outcomes lines included; [decision comment](https://github.com/TinyPhi/OpenWind/issues/1590#issuecomment-8070515802)). Drafted from the integration-contract spec (#1472, PR #1484); the reviewer (abmish)
recorded a decision on every question and approved the spec at `5fa19bf5` on 2026-12-24
([PR #1484](https://github.com/TinyPhi/OpenWind/pull/1484)). Placed 2026-12-25 (#1589). Built so far: the
`source_slug` column on `registered_services` (#1489), the slug transfer route (#1524), and
`servicePermitted` with the lifting of the service-key `transition` gate (the spec's T20, #1567).
Nothing else here is built. Every build phase gets `/security-review`.

**Amends:** Decision 9 (idempotency) with a second deduplication rule, the create payload of the
ticket API (Phases B and E), and Amendment 1 **S2 and S5 for a slug transfer**: the creator stamp
stays the creating service, and what a service reaches is decided by the work item's source slug (C1).
It also amends S5 for a service's own event subscription (C7). It depends on ADR-010 Decision 3 (event subscriptions) and ADR-009 (connector
runtime), and does not change either. Evidence on close, trust levels, stale-work check-ins, the SLA
warning point and transition outcomes are separate specs and are not decided here.

### Context

On 2026-12-24 the owner set the boundary: OpenWind runs the process and holds the work item (owner,
due date, state, decision, and a reference back to the source), and a product or customer tool holds
the thing. The two meet at one contract that every product uses, ours or a customer's
(`docs/specs/integration-contract.md`). Amendment 1 gave a product an identity. This amendment fixes
what that product sends and receives. Facts checked against the code on 2026-12-24:

- `POST /api/v1/tickets` requires `assignedTo`, `dueDate`, `remark` and `title`
  (`apps/api/src/routes/third-party/tickets.ts`).
- Deduplication today is only the `Idempotency-Key` cache: 24 hours, keyed on the caller
  (`apps/api/src/lib/idempotency.ts`). Nothing stops two creates for one source record with
  different keys.
- vendor-approval carries `source_system` and `external_ref` as ordinary entity fields
  (`modules/vendor-approval/seed/001_entity_types.sql`), so no database constraint can hold across
  them.
- No event-subscription mechanism exists.

### Decision C1: the source reference is a platform column, and its system is the caller's (Q-1)

A work item may carry a source block: `source_system`, `external_ref`, `source_url`,
`source_version`, `source_revision` and `source_updated_at`. These are platform columns on every work
item, not fields each workflow declares, so that at most one **open**, not deleted, work item per
(tenant, workflow, `source_system`, `external_ref`) can be a database constraint.

`source_system` is never taken from a request. It is stored in one place, a `source_slug` column on
`registered_services` (Amendment 1's table, #1489), unique per tenant. An inbound webhook installation
acts as a registered service and uses its slug. A partner key acting with a person cannot send a
source block (422 `SOURCE_NOT_REGISTERED`). So one caller cannot claim another's records, block them
with a 409 or learn their ids. A slug stays with its service while the service exists, disabled or not.
It moves only by an audited admin **transfer** to a successor service. A disabled (retired) service's
slug stays reserved until it is transferred, or released once none of its work items is open.

A transfer never rewrites `created_by` (S2 keeps the true creator). For a service caller, S5's "what it
created" follows one precedence rule. **If the work item has a `source_system`, the slug decides:** the
service reaches it only when that equals its slug, and `created_by` is ignored. **If it has none,
`created_by` decides, as today:** this covers items a service created through the ticket API before
the contract's source block existed, and a transfer never moves them. This is one check on the row,
used by every third-party route and by the service branch of `hasEntityAccess`. For items with a
`source_system` it agrees with the creator test until a transfer. Rule 1 is also what keeps a
re-enabled old service away from its former items. When the actor is a service, `actor_is_creator` and
`actor_not_creator` resolve the same way, so a successor counts as the creator for separation of
duties. A person's access and guards are unchanged. Work items that closed before the transfer are
read-only to the successor (403 `SOURCE_TRANSFERRED_READ_ONLY` on a transition or source update); open
ones are its own, under C2.

A second create by the same caller for an open pair returns 409 `SOURCE_REF_OPEN` with the existing
id. The pair may be reused once the work item is terminal or deleted. Whether a state is terminal is
workflow configuration in another table, and a partial unique index cannot refer to one, so the work
item gets its own `closed_at`, empty while open, set and cleared by every transition (including bulk,
automation and state-override ones). The index is partial on `closed_at IS NULL AND deleted_at IS
NULL`. This changes the entity-engine data model, so the build follows the migration rules (RLS, an
explicit tenant filter, an analytics annotation, isolation tests).

### Decision C2: a decision keeps what it was made on, and a service never decides (Q-2, Q-13)

**The version check** applies only to work items with a source block, and only to deciding
transitions (outcome `approved` or `rejected`, as the transition-outcomes spec defines them). On such
a work item, a transition into a terminal state with no declared outcome is also deciding; a workflow
opts one out by labelling it `completed` or `cancelled`. Other
transitions and ordinary work items are unchanged. A deciding transition made by a person carries
the `source_version` they were shown, on the internal transition route, the bulk state route (per
item) and the admin-ui transition modal. If it no longer equals the work item's, the transition is
refused with 409 `SOURCE_CHANGED` and nothing is recorded; in a bulk call, only that item fails. An
accepted decision records the version, the revision and a **snapshot of the copied fields**, as its
own row linked from the audit entry, so what was approved can always be shown. The snapshot keeps the
fields' sensitivity tags, is redacted as the live copy is, and is reached by user erasure and tenant
purge (ADR-015). An automation, SLA or admin-override transition reads the current version and is
never refused.

**Who may transition:** a service (actor `service:<id>`) may make only transitions its workflow marks
`servicePermitted`, false by default; any other returns 403 `TRANSITION_FORBIDDEN`. A deciding
transition, or any transition into a terminal state whatever its outcome, cannot be marked (422 on
save). The flag applies to
every transition a service makes, with or without a source block on the work item; the version check
applies only where there is one. It does not apply to a person acting through a partner key.

**Order:** S5's six verbs are unchanged, but a service key could not hold a usable `transition` before
`servicePermitted` existed. From #1524 until the spec's T20 merged, mint and rotate refused
`entity:ticket:transition` on a service key (422 `SERVICE_VERB_NOT_YET_AVAILABLE`), and the
third-party transitions route refused a service caller (403). T20 (#1567, merged 2026-12-25) lifted
both: a service key may now hold `transition`, and the route refuses a service on a transition that is
not marked `servicePermitted`. Behind the 422 on save, the engine also refuses a service a marked
transition into a terminal state at run time (403 `TRANSITION_FORBIDDEN`, reason
`SERVICE_NOT_PERMITTED_TERMINAL`).

**Residual, accepted by the reviewer (abmish) 2026-12-24** ([PR #1484 comment](https://github.com/TinyPhi/OpenWind/pull/1484#issuecomment-8030024402), point 3): before outcomes exist, an admin could flag a
non-terminal step that is really an approval. It is off by default, per transition and audited. When
transition-outcomes lands, every flagged transition is reviewed, and one given a deciding outcome loses
the flag.

> **Note (2026-12-25).** Two lines of C2 follow the owner's decisions on the transition-outcomes spec
> (#1615), taken the same day Amendment 2 was accepted and added before #1614 merged. Q-1: on a
> source-linked work item, an unlabelled transition into a terminal state is deciding, unless labelled
> `completed` or `cancelled`. Q-7: no transition into a terminal state is ever service-permitted,
> whatever its outcome, which is the rule the engine already applies at run time.

### Decision C3: a team may stand in for a person on create (Q-3)

Through this contract, a create may name a `team` in place of `assignedTo`. A named person who does
not match one org-directory person by a verified email falls back to the team if one is named;
otherwise the work item is created unassigned and listed for an admin. It is never refused, so a
create cannot be used as a fast, scriptable lookup (the existing rule in `post-system-comment.ts`).
The assignment events do tell the calling service whether its email matched; that is accepted,
because the service lives in one tenant, an admin installed it, its rate limits bound the pace, and
every miss is listed for the admin. `docs/specs/mandatory-ticket-fields.md` is amended to match.

### Decision C4: a source update needs `transition`, is ordered by revision, and never fails silently (Q-4, Q-14)

The six verbs of Decision 3 stay six (Amendment 1 S5). Updating a work item's source block requires
`transition`, because it rewrites the copied fields an approver decides on.

A product may send the update without our id, to `POST /api/v1/workflows/{workflowId}/source-updates`
with `external_ref` in the body (it is opaque and may hold any printable characters, so it never
sits in a path). The key is (`workflowId`, the caller's `source_system`, `external_ref`), among the
work items that caller created, and resolves to the open work item, else the most recently closed
one, else the standard 404.

Updates are ordered by `source_revision`, an integer the source raises on every change, not by the
source's clock. A tool without one derives it from a timestamp as epoch milliseconds (an inbound
webhook's mapping says which field); an etag or hash can only be `source_version`. A source with
several writers takes the revision from one serialised counter. A higher revision applies. A lower or equal one does not, the response says why, and
it is counted on the connection's health; the same revision with a different version is 409
`SOURCE_REVISION_CONFLICT`, which the source recovers from by sending a higher revision. An admin can
reset a work item's stored revision, audited, for a source that sent a runaway value. `summary` is
capped at 4000 characters a value and 16 KB in all.

### Decision C5: an assignee's email is the one listed exception to outbound redaction (Q-6)

An outbound event names an assignee by email, never by internal user id, and only to a subscription
or connector that a tenant administrator installed. Registering such a subscription adds an entry to
the tenant's outbound personal-data register (purpose, recipient, data, and that the receiver keeps its
own copy), which is built first because none exists in the product today.
Events held while a connection is disabled sit in the subscription's own delivery store under RLS,
for at most 7 days, each with the assignee's user id stored beside it (never sent); a tenant purge
deletes them, and a user erasure removes the person's email from
them before they are sent. What has been delivered cannot be recalled by erasure, so the erasure
runbook notes that the source system holds a copy.

### Decision C6: the contract has its own version (Q-9)

Every call and every outbound envelope carries `contractVersion`, an integer, on top of the `/v1`
path of ADR-010 Decision 4. Within a version, changes are additive, which is how the separate specs
add their fields. A version stays accepted for 12 months after the next one ships, matching a service
key's lifetime (Amendment 1 S7). An unsupported version returns 422 `CONTRACT_VERSION_UNSUPPORTED`.

### Decision C7: a service receives events through its own event subscription (Q-10)

A service key may register one ADR-010 Decision 3 subscription in its own tenant, filtered to the
work items it created. This extends Amendment 1 S5's "what it created" rule to events and widens
nothing else. ADR-010 Decision 3 (#1237) is built before the contract's event phase, and ADR-010
OQ-5 (no combined cap across the automation `webhook` action, connector outbound and subscriptions)
is answered before that phase starts.

### Decision C8: write-back is status and notes only, through a named connector (Q-11)

For a tool that will never subscribe, OpenWind may write back the work item's state, a note, its link
and the event sequence, and nothing else, through an ADR-009 connector (`callApi()`, its egress
allow-list and per-call SSRF check). A connector action whose declared output has any other key is
refused. Where those fields land in a given tool is that connector's definition (#368). OpenWind
never writes a domain field in a source.

### Consequences

- **Build work done:** `source_slug` on `registered_services` (#1489), set when a service key is minted
  with a new inline service (`POST /api-keys`, #1524); the slug transfer route (#1524); `servicePermitted` on transitions, which replaced the service-key `transition` gate
  (T20, #1567).
- **Build work not started:** the source columns and constraint; setting `source_slug` on an existing
  service, and releasing it;
  slug-based service access and actor guards; the outbound personal-data register; the create, update and transition payload changes; the decision snapshot; the error
  codes `SOURCE_REF_OPEN`, `SOURCE_CHANGED`, `SOURCE_REVISION_CONFLICT`,
  `SOURCE_VERSION_REQUIRED`, `SOURCE_NOT_REGISTERED`, `SOURCE_SLUG_TAKEN`, `SOURCE_TRANSFERRED_READ_ONLY` and `CONTRACT_VERSION_UNSUPPORTED` in the error handler; the subscription registration for a service;
  the write-back field check in the connector runtime. The phase plan is the spec's §T.
- **Depends on:** #1473 (Amendment 1's service key, closed 2026-12-25), #1237 (ADR-010 Decision 3) for events, the
  transition-outcomes spec for C2, #368 for any named write-back connector.
- **Tests:** the spec names an observable test for every rule, including tenant isolation for every
  new column, row and route.
- **Risks:** a source that sends a wrong version can block a person's decision (C2); the approver
  reloads and decides again, and the refusal is visible. A named assignee's email reaches an external
  system (C5), bounded to endpoints an admin installed. Two copies of the source reference in older
  modules (vendor-approval's entity fields and the new columns) until that module adopts the columns.
