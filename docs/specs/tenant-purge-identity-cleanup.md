# Tenant purge and the identity provider

> What a tenant purge should do about the customer's Zitadel organisation and users, what Zitadel
> keeps after a deletion, and three decisions for the owner. Issue [#1265](../../issues/1265).

status: decided; T1 checked live, T2, T3 and T5 built in #1328
created: 2026-12-09

Related: [client onboarding](../client-onboarding.md) section 10.6 and open question 5, ADR-015
(erasure), ADR-025 (WhatsApp alerts use the phone number held in the Zitadel profile),
`apps/worker/src/tenant-purge.ts`, `apps/worker/src/sandbox-delete-worker.ts`.

---

## §G The gap

A purge removes the tenant's data from OpenWind and leaves its Zitadel organisation and users, with
their name, e-mail and phone number. Per-user erasure already deletes the user in Zitadel
(`DELETE /users/:userId`). The sandbox delete worker already deletes its organisation (`deleteOrg()`).
A real tenant's purge calls nothing.

## §F Findings

**F1. Deleting a user or an organisation in Zitadel does not erase what it held.** Zitadel stores
everything as events. A deletion clears the tables Zitadel reads, so the user no longer appears in
its API or console or can sign in, but the event store keeps the earlier events as written: the
profile values (name, e-mail, phone), and for a user also the password hash and the IP address and
user agent of each sign-in. Zitadel has no API, command or documented procedure to erase or
de-identify them. A request for retention periods that would de-identify deleted objects is open in
Zitadel's tracker ([zitadel/zitadel#7811](https://github.com/zitadel/zitadel/issues/7811)); its newer
storage direction may make this easier but is not something to plan on.
_Source:_ Zitadel's own issue tracker and the reports that quote it; **not yet confirmed on our
version (v4.15.1) against a live instance.** The check is cheap and listed below.

**F2. So deleting the organisation is necessary but not sufficient for erasure.** It stops the data
being served and used (the phone number would no longer receive WhatsApp alerts, the e-mail could not
sign in). It does not remove the history. Anyone promising "erased from the identity provider" must
say what the event store keeps, or have a step that removes it.

**F3. Deleting an organisation is irreversible,** and what else lives in it depends on who runs
Zitadel:

- _Hosted by OpenWind:_ the organisation exists only for this tenant; it is OpenWind's to delete.
- _Self-hosted with the operator's Zitadel:_ the organisation may hold the customer's other
  applications and users. OpenWind did not create it and must never delete it on its own.

**F4. External identity providers.** A customer whose staff sign in through their own provider
(Entra, Google, and so on) has users in the organisation that are linked to that provider. Deleting
the organisation removes the Zitadel side (the user records and links); it cannot reach the
customer's provider, which is theirs. An instance-wide provider definition is unaffected.

## §D Decisions needed (owner)

### D1. Automatic deletion or an operator checklist?

|                                                                                                                                                          | Pros                                                                                                               | Cons                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **A. Purge deletes the org itself** (through `deleteOrg()`, as sandbox delete does; failure is logged and alerted and does not block the OpenWind purge) | One step, nothing to forget, same code path already proven by sandbox delete.                                      | Irreversible, and a mistaken purge takes the identity with it. Wrong for a customer-owned Zitadel (F3).                                    |
| **B. Purge only records what is left and the operator deletes it** (a checklist step with a confirm button)                                              | Safe against the irreversible case; fits a self-hosted customer's Zitadel; the operator decides with the customer. | A human step that can be skipped. Needs the purge result to say plainly "identity cleanup outstanding" so it is not forgotten.             |
| **C. Automatic for organisations OpenWind created, checklist for the rest**                                                                              | Gets A's reliability where it is safe and B's care where it is not.                                                | Needs a record of who created each organisation (a column, set at provisioning; existing tenants default to "not ours"). One more concept. |

**Decided (owner, 2026-12-09, in conversation): B.** Do what is right for OpenWind and keep it cheap and
non-destructive; if a customer later needs more, look at it then. The purge records that identity
cleanup is outstanding, and an operator deletes the organisation through a guarded confirm step. There is
no automatic deletion, so there is no "who created this organisation" record to build. The earlier
recommendation (C, in two steps) is kept below for the day this is revisited.

_Earlier recommendation: C, built in two steps._ First B. Then the automatic path for organisations
OpenWind created, switched on per deployment. Do not ship A for everyone: F3 makes it dangerous for a
self-hosted customer.

### D2. A customer whose users come from an external identity provider

|                                                                                                          | Pros                                      | Cons                                                                         |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------- |
| **A. Treat it like any other organisation** (delete the Zitadel side; the customer's provider is theirs) | Simple; matches F4.                       | The customer may expect their provider's copy to go too, which we cannot do. |
| **B. Same, and say so in the certificate of deletion** (10.10)                                           | Honest about the boundary. No extra code. | Needs wording that counsel confirms.                                         |

**Recommendation: B.** The purge deletes what OpenWind controls; the certificate says the customer's own
provider is outside it.

**Decided (owner, 2026-12-09, in conversation): B.** Delete the Zitadel side; the certificate of deletion
says the customer's own identity provider is untouched.

### D3. What to promise about Zitadel's event history (new, from F1)

|                                                                                                                                                                                             | Pros                                            | Cons                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Disclose** in the DPA and the certificate: "removed from the identity provider's tables; its event history keeps earlier profile values until the provider supports de-identification" | Honest, nothing to build, matches what is true. | A hosted customer's counsel may not accept a stated residual.                                                                                                             |
| **B. Remove the events** for the deleted organisation and its users directly in Zitadel's database (a documented operator procedure, not code in the product)                               | Actually erases.                                | Edits an event-sourced store behind its back: could break Zitadel's own consistency or upgrades; unsupported by Zitadel; needs a backup, a test on a copy and a write-up. |
| **C. Avoid storing the sensitive values in Zitadel at all** (keep the phone number in OpenWind, not in the Zitadel profile)                                                                 | Removes the residual at its source.             | A design change to ADR-025 (the number is read from the Zitadel profile today) and a change to what is entered at onboarding.                                             |

**Recommendation: A now, with C considered when ADR-025 is built.** B only if a customer's counsel
requires it, and then as a one-off procedure with its own review. Counsel should see D3 either way.

**Decided (owner, 2026-12-09, in conversation): C.** Keep sensitive values, such as the WhatsApp phone
number, out of the Zitadel profile; the ADR-025 implementation stores them in OpenWind. ADR-025 currently
reads the number from the Zitadel profile, so that implementation needs the change. ADRs are human-written:
the owner records it there, or tells me to. Until then it is carried by this spec and by issue #1228.
Whatever Zitadel already holds (name, email) stays disclosed as in A.

### D3 follow-up: Zitadel version and provider (researched 2026-12-09)

- **Newer version does not fix F1.** Event-payload retention or de-identification is issue
  zitadel/zitadel#7811, open since 2024-04-20, no milestone or owner, board status "gathering community
  feedback". A January 2026 blog post mentions retention per event type only as a future idea tied to a
  relational model. The v4.18.0 and v4.20.6 release notes have nothing on it. Two users asked in
  September and November 2026 whether any supported erasure exists; nobody answered.
- **Upgrading is still worth doing for other reasons**, but not for this. Latest seen: v4.20.6
  (2026-11-25), bug fixes only. v4.18.0 is flagged "skip, setup fails; use v4.19.0 or later". I read the
  notes for those two only, so breaking changes in v4.15.2 to v4.20.5 are unchecked. Check them before an
  upgrade, on a copy.
- **Zitadel Cloud** (pricing page, read 2026-12-09): Free is 0 USD, 100 daily active users, regions EU, US,
  Switzerland, Australia. Pro is 100 USD a month, 25,000 daily active users, custom domain, 99.5% uptime.
  Custom domain appears only under Pro. Cloud does not change F1: the same event store, and the erasure
  question would sit with Zitadel's operator. It does remove running it ourselves.
- **Alternatives** (Keycloak, Authentik, Ory, others) are not a drop-in: ADR-001 and the org directory,
  Superset SSO and provisioning code all assume Zitadel organisations and metadata. A switch is its own
  project; I did not compare prices. Not recommended for this issue.
- **So C is the right call**: no provider offers erasure of past events today, so not putting sensitive
  values there is the only control we hold.

## §R Requirements (D1 = B, D2 = B)

R1: A purge never leaves the identity cleanup unnoticed.
✓ the purge's audit row says whether a Zitadel organisation is outstanding, its id, and that an operator must act.
✓ a purged tenant with an outstanding organisation shows in a list the operator can run (`pnpm identity:outstanding`).

R2: Deleting the organisation is a separate, guarded step.
✓ an operator command (`pnpm identity:delete-org --tenant <uuid> --org <org id>`) calls `deleteOrg()` and writes an audit row naming the operator.
✓ refused unless the tenant is `purged`, has an organisation not yet deleted, and the typed organisation id equals the stored one, so a customer-owned organisation is never deleted by accident; nothing is recorded unless Zitadel accepted the delete.
_Built as a command, not a platform-admin action: the platform-admin role is read-only on `tenants` (ADR-022 Decision 1) and the task is rare, so no route, grant or ADR change was needed. Moving it into the platform-admin UI is an ADR-022 conversation._

R3 (not built, not planned): an automatic delete for organisations OpenWind created. Revisit only if a customer needs it.

R4: The documents say what is true.
✓ client onboarding 10.6 has the real procedure, no longer `UNVERIFIED`; 10.10 names what is kept (F1, F4).

## §T Tasks

| id  | task                                                                                                | status                                                                                                                                                                                                                                                                                                               |
| --- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T0  | **owner:** D1, D2, D3                                                                               | done 2026-12-09 (B, B, C)                                                                                                                                                                                                                                                                                            |
| T1  | check F1 live: delete a throwaway user and organisation, then read what the event store still holds | **done 2026-12-09 on v4.20.6** (in-place upgrade of a v4.15.1 instance). After deleting the user and its organisation, the projections are empty but `eventstore.events2` still holds the `user.human.added` event with first name, last name, e-mail and phone in clear. F1 confirmed; not re-run on v4.15.1 itself |
| T2  | record the outstanding organisation in the purge result and audit row; list it                      | built in #1328                                                                                                                                                                                                                                                                                                       |
| T3  | platform-admin delete action with confirm and audit, tests incl. refusal cases                      | built as an operator command (see R2)                                                                                                                                                                                                                                                                                |
| T4  | provisioning marks organisations OpenWind created; automatic delete for those, switchable           | dropped (D1 = B)                                                                                                                                                                                                                                                                                                     |
| T5  | update client onboarding 10.6 and 10.10                                                             | done in #1328                                                                                                                                                                                                                                                                                                        |
| T6  | `/security-review` (an irreversible, privileged call)                                               | with T3                                                                                                                                                                                                                                                                                                              |
