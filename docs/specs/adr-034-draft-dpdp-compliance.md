# ADR-034 DRAFT: DPDP Act 2023 and DPDP Rules 2025 Compliance

> **DRAFT: human review required before placing in docs/decisions/.**
> ADR files in docs/decisions/ are human-authored. Number 034 is claimed on the tracking issue, #1707. Review this
> draft, amend it, then commit it as docs/decisions/ADR-034-dpdp-compliance.md and add it to the index and the "Read
> when touching" table. No code has changed.
>
> **Authorship.** An AI agent prepared this draft, including the legal review, which it wrote in the role of counsel.
> When placing it, the accepters add a line to the header saying that they adopted and edited the text, so the "humans
> write ADRs" rule is visibly met.
>
> **Not legal advice.** The legal review below was prepared from the rule text and commentary listed under Sources. A
> qualified Indian lawyer must review it, and sign off each point marked _(counsel)_, before anyone relies on it.

**Status:** Proposed
**Date:** 2026-12-27
**Deciders:** PrabhuVijit (data protection) and abmish (ADR-001, ADR-005 and ADR-019 areas). Under the split in
#1690 an ADR that changes decisions in both areas, and security-relevant ADRs, needs both accepters. Indian counsel
signs off every point marked _(counsel)_.
**Tracking issue:** #1707 (number claimed; the 13 May 2027 plan date is checked there)
**Related to:** ADR-004 (config-first modules), ADR-005 (core modules auto-provision), ADR-012 (Phase G access-log
retention, OQ-3), ADR-015 (observability and compliance, Decision 4 per-user erasure), ADR-018 (AI layer), ADR-019
(reporting audit), ADR-023 (OpenBao), ADR-024 (multi-lingual UI), ADR-025 (WhatsApp consent), #639 (breach runbook),
#642 (user export), #1212 (the audit sweep deletes erasure evidence), `docs/specs/event-log-protection.md`
**Amends (once accepted, each by its own human-written amendment):**

| ADR                                    | What changes                                                          | Written by  | Accepted by |
| -------------------------------------- | --------------------------------------------------------------------- | ----------- | ----------- |
| ADR-001 (Amendment 1, event-log rules) | Record erasure and sealed logs against the event-log protections      | abmish      | Both        |
| ADR-005                                | Modules that mainly process personal data stop auto-installing        | abmish      | abmish      |
| ADR-012                                | Phase G access-log retention moves from 90 days to the one-year floor | PrabhuVijit | Both        |
| ADR-015                                | Decision 4 erasure seals logs inside the year; the sealed-log role    | PrabhuVijit | Both        |
| ADR-019                                | The reporting audit retention default moves to the one-year floor     | abmish      | Both        |

**Supersedes:** —
**Superseded by:** —

---

## Context

### Problem

OpenWind's privacy work so far was framed by GDPR: per-user erasure, tenant purge, retention classes, the user export
(#642) and the breach runbook (#639). India's Digital Personal Data Protection Act 2023 (the Act) and the DPDP Rules
2025 (the Rules) set different duties, and some of them pull in the opposite direction to GDPR. The clearest case is
Rule 8(3), which sets a **minimum** retention where GDPR sets only a maximum. Indian organisations are OpenWind's core
market (ADR-024 lists Hindi, Bengali, Tamil, Telugu, Marathi and Kannada users), so a customer that cannot meet its
duties as a Data Fiduciary on OpenWind cannot use OpenWind.

### Commencement (verified 2026-12-27 against the rule text; Gazette not fetched)

| Rules                                       | In force from                                  | Status on 2026-12-27 |
| ------------------------------------------- | ---------------------------------------------- | -------------------- |
| 1, 2 and 17–21 (the Board)                  | Publication, 13 Nov 2025                       | In force             |
| 4 (Consent Managers) and the First Schedule | One year after publication, 13 Nov 2026        | In force             |
| 3, 5–16, 22, 23 and Schedules 2, 3, 4 and 7 | Eighteen months after publication, 13 May 2027 | **About 4.5 months** |

Commentary notes that the Gazette PDF's signature is dated 14 Nov 2025, which would move each date by a day. This ADR
plans to 13 May 2027 _(counsel: confirm the date and record it on #1707)_. The findings below describe what the
product must support by the date each rule applies; none of them says a customer is in breach before then.

### How the Act applies to OpenWind

The Act puts its duties on the **Data Fiduciary**. A **Data Processor** has no direct duties in the Act. It is bound
through the fiduciary: s.8(1) makes the fiduciary responsible for its processor's processing, s.8(2) allows a
processor only under a valid contract, and Rules 6(1)(f) and 8(3) reach processors by name. OpenWind holds three
positions:

| Position                       | When                                                                                       | What follows                                                                                                                            |
| ------------------------------ | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| **Processor** for the customer | Hosted deployments: tenant data such as tickets, CRM, HR records, users                    | No statutory duty of its own, but every duty the customer has must be achievable on the product, and the DPA passes them on to OpenWind |
| **Software supplier**          | Self-hosted deployments                                                                    | Not a processor unless OpenWind touches the data, for example through support access. The product must still let the operator comply    |
| **Fiduciary** in its own right | OpenWind's own data: customer contacts, tenant admins' accounts, billing, website, support | All of the Act applies directly: notice, contact details (Rule 9), rights, grievances, breach, retention                                |

So this ADR has two jobs: make the product something a fiduciary can comply on, and bring OpenWind's own processing
into line.

### Legal review, provision by provision

**How to read it.** Findings are numbered **L1–L30**. Each says what the product, or OpenWind as a business, must
support. The Decisions below close them.

**Risk.** High means a duty that applies to every customer, or to OpenWind itself, from 13 May 2027 or earlier, with a
Schedule penalty of ₹200–250 crore if it is not met. Medium means a duty that only some tenants have, or a lesser
penalty. Low means good practice, or a provision that only applies once a trigger happens. The penalty figures come
from commentary on the Schedule to the Act; check them against the Schedule itself.

| #   | Provision                                        | What it requires                                                                                                                                                                                                                                                                         | What OpenWind must support                                                                                                                                                                                                                                                                                    | Risk   | Closed by   |
| --- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ----------- |
| L1  | s.4, s.7: grounds                                | Processing needs consent or a legitimate use. s.7(a) covers data the principal volunteered for a specified purpose without objecting; s.7(i) covers employment                                                                                                                           | Most tenant processing has a legitimate use: a requester volunteering a ticket (s.7(a)), employee records in HRMS and reimbursements (s.7(i)). Consent matters for optional purposes such as WhatsApp alerts, marketing and analytics. The product needs consent only where a tenant relies on it _(counsel)_ | Medium | D6          |
| L2  | s.5(1), Rule 3: notice                           | Each request for consent comes with a notice that is understandable on its own, in clear and plain language. It must give an itemised description of the data, the specified purpose, the goods or services enabled, and links to withdraw, exercise rights and complain to the Board    | A tenant that relies on consent can give a compliant notice inside the product                                                                                                                                                                                                                                | High   | D6          |
| L3  | s.5(2): notice for data held before commencement | Where consent was given before the Act, give the notice as soon as reasonably practicable                                                                                                                                                                                                | A tenant that relies on consent can re-notify its existing users and customers                                                                                                                                                                                                                                | Medium | D6          |
| L4  | s.5(3): language                                 | The notice can be read in English or any Eighth Schedule language                                                                                                                                                                                                                        | Notice versions in every language ADR-024 supports                                                                                                                                                                                                                                                            | Low    | D6          |
| L5  | s.6(4)–(6): withdrawal                           | Withdrawal is as easy as giving consent. On withdrawal the fiduciary, and through it the processor, stops processing within a reasonable time                                                                                                                                            | A general withdrawal that stops the purpose's processing, beyond the WhatsApp opt-out                                                                                                                                                                                                                         | High   | D6          |
| L6  | s.6(7)–(9), Rule 4: Consent Managers             | A principal may give, manage and withdraw consent through a registered Consent Manager (in force since 13 Nov 2026)                                                                                                                                                                      | Not mandatory for a fiduciary to integrate, but a principal may arrive through one. Leave a seam                                                                                                                                                                                                              | Low    | D6          |
| L7  | s.8(1), s.8(2): accountability and processors    | The fiduciary is responsible whatever the contract says, and engages a processor only under a valid contract                                                                                                                                                                             | A contract chain with DPDP terms from the customer to OpenWind to its sub-processors                                                                                                                                                                                                                          | High   | D1          |
| L8  | s.8(3): accuracy                                 | Data used to make a decision about a person, or disclosed to another fiduciary, must be complete, accurate and consistent                                                                                                                                                                | Correction through normal record editing. What field history keeps is L18                                                                                                                                                                                                                                     | Low    | D4          |
| L9  | s.8(4), s.8(5), Rule 6(1)(a): safeguards         | Reasonable safeguards, at minimum encryption, obfuscation, masking or virtual tokens                                                                                                                                                                                                     | Personal and sensitive fields protected by masking, by encryption at rest and in backups, and kept out of logs. Penalty up to ₹250 crore for failing safeguards that leads to a breach                                                                                                                        | High   | D3, D9      |
| L10 | Rule 6(1)(b): access control                     | Access control on the computer resources used                                                                                                                                                                                                                                            | Access by OpenWind staff to tenant data outside the app is controlled, approved and logged, as access inside the app already is                                                                                                                                                                               | High   | D9          |
| L11 | Rule 6(1)(c): monitoring                         | Logs, monitoring and review to detect, investigate and remediate unauthorised access                                                                                                                                                                                                     | Alerts on unusual human access and a review process with an owner                                                                                                                                                                                                                                             | Medium | D9          |
| L12 | Rule 6(1)(d): continuity                         | Measures for continued processing if data is compromised or lost, such as backups                                                                                                                                                                                                        | Backups that are themselves protected, and that do not keep erased data for longer than a stated maximum                                                                                                                                                                                                      | High   | D9          |
| L13 | Rule 6(1)(e), Rule 8(3): one-year retention      | Keep personal data, associated traffic data and logs of processing, by the fiduciary **or its processor**, for at least one year from processing, for the Seventh Schedule purposes; then erase unless another law requires more                                                         | From 13 May 2027, logs of processing are kept for at least a year for every customer. A retention window shorter than a year, such as the 90 days ADR-012 and ADR-019 set today, will not meet the rule once it applies                                                                                       | High   | D2          |
| L14 | Rule 8(3) against erasure                        | The one-year floor and the s.8(7) and s.12(3) erasure duties have to be reconciled                                                                                                                                                                                                       | Erasure and tenant purge inside the year must not destroy logs Rule 8(3) says must be kept. Counsel's reading: s.12(3) lets retention that a law requires survive an erasure request, so logs are sealed, not erased, until the year ends                                                                     | High   | D2          |
| L15 | Rule 6(1)(f): processor contracts                | The processor contract has a provision for reasonable safeguards                                                                                                                                                                                                                         | The same safeguard terms flow down to OpenWind's sub-processors                                                                                                                                                                                                                                               | High   | D1          |
| L16 | Rule 6(1)(g): organisational measures            | Technical and organisational measures to make the safeguards effective                                                                                                                                                                                                                   | A written security policy, training and access-review cadence. Organisational, not code                                                                                                                                                                                                                       | Medium | D9          |
| L17 | s.8(6), Rule 7: breach                           | Tell **every** affected principal without delay, through their account or a registered contact: nature, extent and timing; likely consequences; mitigation; what they can do; a contact. Tell the Board without delay, and give a detailed report within 72 hours (the Board may extend) | A DPDP breach track with no risk threshold and Board templates. As processor, OpenWind tells the customer fast enough for the customer's "without delay". Penalty up to ₹200 crore                                                                                                                            | High   | D10         |
| L18 | s.8(7), s.12(3): erasure                         | Erase when consent is withdrawn or the purpose is no longer served, and cause the processor to erase; erase on request unless a law requires retention                                                                                                                                   | Principals who are records (CRM contacts, requesters, employees, vendors), not only users, can be found and erased, including in field history and within the backup window                                                                                                                                   | High   | D4, D5      |
| L19 | s.8(8), Rule 8(1)–(2): deemed expiry             | Erase after three years' inactivity, with 48 hours' notice, but only for the Third Schedule classes (large e-commerce, gaming and social media)                                                                                                                                          | Does not apply to OpenWind or, as far as known, its customers _(counsel)_                                                                                                                                                                                                                                     | Low    | Not covered |
| L20 | s.8(9), Rule 9: contact                          | Publish prominently on the website or app the business contact of the DPO or another person who can answer, and state it in every response to a rights request                                                                                                                           | OpenWind publishes its own contact, and a tenant can set its contact and have it quoted in responses                                                                                                                                                                                                          | High   | D1, D7      |
| L21 | s.8(10), s.13, Rule 14(3): grievances            | Provide grievance redressal, publish a response period of at most 90 days, and meet it. The principal must use it before complaining to the Board                                                                                                                                        | Tenants can take in, track and answer grievances within their published period, and prove it                                                                                                                                                                                                                  | High   | D7          |
| L22 | s.9, Rule 10: children                           | Verifiable parental consent before processing a child's data, checking the parent is an identifiable adult. No detrimental processing, no tracking, behavioural monitoring or targeted ads                                                                                               | Only matters for tenants whose principals include under-18s (schools, consumer helpdesks). Penalty up to ₹200 crore                                                                                                                                                                                           | Medium | D12         |
| L23 | Rule 11: persons with disability                 | Verify a lawful guardian before consent for a person who cannot take legally binding decisions                                                                                                                                                                                           | Same exposure pattern as children                                                                                                                                                                                                                                                                             | Low    | D12         |
| L24 | Rule 12, Fourth Schedule: children exemptions    | Health, education, crèche and school-transport tenants are exempt from parental consent and the tracking ban for listed purposes                                                                                                                                                         | Affects how a school tenant is onboarded, not the code                                                                                                                                                                                                                                                        | Low    | D12         |
| L25 | s.10, Rule 13: Significant Data Fiduciary        | DPO based in India, independent auditor, a DPIA and audit every 12 months, algorithmic due diligence, and localisation of specified data                                                                                                                                                 | A customer designated an SDF (none notified yet) will need evidence from OpenWind and possibly India-only storage. 3C (ADR-018) would be algorithmic processing in scope                                                                                                                                      | Low    | D14         |
| L26 | s.11: right to a summary                         | A summary of the data and processing, and the identities of **all** fiduciaries and processors it was shared with, with a description of what was shared                                                                                                                                 | A summary that names recipients, including OpenWind's own sub-processors, building on the user export (#642) and the outbound register (`docs/specs/outbound-personal-data-register.md`)                                                                                                                      | Medium | D8          |
| L27 | s.12(1)–(2): correction                          | Correct, complete and update on request                                                                                                                                                                                                                                                  | Normal record editing. History values are L18                                                                                                                                                                                                                                                                 | Low    | —           |
| L28 | s.14, Rule 14(4): nomination                     | A principal may nominate someone to act on death or incapacity                                                                                                                                                                                                                           | Handled as a request type, with no new identity model                                                                                                                                                                                                                                                         | Low    | D7          |
| L29 | s.16, Rule 15, Rule 13(4): transfers             | Transfers allowed except to countries the government restricts; government orders may apply; SDF-specified data stays in India                                                                                                                                                           | Know where each sub-processor is, and be able to react to a restriction. No restricted list is known today                                                                                                                                                                                                    | Medium | D11         |
| L30 | Rule 23, Seventh Schedule: government calls      | The government may require information within a set period, and may forbid telling the principal                                                                                                                                                                                         | A procedure, so staff neither disclose too much nor tell the principal when forbidden                                                                                                                                                                                                                         | Medium | D15         |

### Questions of interpretation for counsel

These are the points where the review above takes a position that a lawyer must confirm. Each is also an Open
question below, with an owner.

- **I1: Rule 8(3) against erasure.** This ADR reads s.12(3) ("unless retention is necessary … for compliance with any
  law") as letting Rule 8(3) logs survive an erasure request until the year ends, sealed and used only for the Seventh
  Schedule purposes. The alternative reading is that erasure wins inside the year, which would make erasure at once,
  as ADR-015 Decision 4 does it, compliant as it stands.
- **I2: what counts as a "log of processing" under Rule 8(3).** This ADR includes `admin_audit_log`, the reporting
  audit, API access records and app logs, and treats IP addresses in them as traffic data. It does not include business
  records such as tickets and their field history, which are the tenant's data and follow the tenant's purpose. A wider
  reading would put the whole `workflow_events` table under the one-year floor.
- **I3: the reporting-audit pseudonym on user erasure.** The pseudonym is random and no mapping is kept
  (`apps/api/src/services/user-erasure.ts`), so applying it at erasure would end the log's use for the rest of the
  year. Either keep a sealed mapping for the rest of the year, or delay pseudonymising until the year ends.
- **I4: legitimate use for tickets and HR.** Is a ticket raised by a member of the public a s.7(a) voluntary
  provision for a specified purpose, so that no consent or notice under s.5 is needed? Does s.7(i) cover all HRMS and
  reimbursement processing?
- **I5: the processor's breach timing.** The Rules give the processor no deadline. This ADR proposes a contractual
  24 hours from awareness to telling the customer, so the customer can meet "without delay".
- **I6: self-hosted.** Confirm that OpenWind is not a processor for self-hosted deployments unless it has support
  access.

### Codebase gap analysis

A gap analysis of the codebase against L1–L30 was done by a static read of `main` at 26d37b8d on 2026-12-27. Because
this repository is public, it is not kept here: the reviewers asked that unfixed weaknesses not sit next to a legal
finding. The accepters hold it outside the repository. `main` has moved since (for example #1687, which lets an admin
hide member details from plain users), so it is re-checked on the head where this ADR is placed. The Decisions below
say what changes; they do not describe the current state.

**Strengths to keep:**

- Per-user erasure with a coverage guard (`apps/api/src/services/user-erasure.ts`).
- Tenant purge (`apps/worker/src/tenant-purge.ts`).
- Retention classes (`docs/specs/retention-classes.md`).
- Event-log protections: no UPDATE or DELETE from the request role, and guarded metadata
  (`docs/specs/event-log-protection.md`).
- Log and Sentry scrubbing (`packages/logger/src/redact.ts`).
- RLS plus explicit tenant filters.
- OpenBao Transit for connector credentials (ADR-023).
- WhatsApp consent and opt-out (ADR-025).
- Misuse alerts on the third-party API (`packages/notifications/src/misuse-alert.ts`).

### What the options were

1. **Fix each finding as its own issue.** Rejected. Record erasure, field history and masking hang on one
   classification decision. Audit retention, the reporting pseudonym and tenant purge hang on one reading of Rule
   8(3). The retention change conflicts with ADR-012 and ADR-019, the module default with ADR-005, and record erasure
   extends ADR-015 and meets ADR-001's event-log rules. Separate fixes would contradict each other and accepted ADRs.
2. **A separate privacy service.** Rejected. It cuts across ADR-004's three engines, and most of the work extends
   what exists (the retention sweep, erasure, the SLA engine, OpenBao, ADR-024).
3. **Make consent and notice mandatory for every tenant and every flow.** Rejected. Under L1 most tenant processing
   is a legitimate use, and forcing consent screens on employees and requesters is wrong in law (consent is a poor
   ground for employees) and in product terms.
4. **One ADR that fixes the legal reading, the decisions and the order, and extends existing mechanisms. ✅ Selected.**

---

## Decision

### Decision 1: roles, contracts and OpenWind's own duties

- **Roles** follow the "How the Act applies" table: processor for hosted tenant data, software supplier for
  self-hosted, fiduciary for OpenWind's own data _(counsel, I6)_.
- **DPA (DPDP schedule):**
  - OpenWind processes only on the customer's documented instructions (s.8(2));
  - the Rule 6 safeguards, as built under D9;
  - breach notice to the customer within **24 hours of awareness**, with the Rule 7 content OpenWind has (I5);
  - erasure on instruction and at the end of the contract (s.8(7)), subject to the Rule 8(3) seal (D2);
  - OpenWind keeps processing logs for one year for the customer, and hands them over on exit (D2);
  - help with rights requests, grievances, SDF audits and government calls;
  - sub-processors listed with their locations, and notice before a change (D11);
  - the backup window (D9(d)), during which erased data can still exist in a backup;
  - disclosure of the identity provider residual recorded in ADR-015 Decision 4.
- **Sub-processor contracts** carry the same safeguard terms (Rule 6(1)(f)).
- **OpenWind as fiduciary:**
  - name a privacy contact, a grievance officer and a breach owner;
  - publish the contact on the website and in the app (Rule 9);
  - publish a privacy notice for OpenWind's own processing (Rule 3);
  - publish a grievance period of no more than 90 days (Rule 14(3)).
- **Recorded in** `docs/client-onboarding.md` §5.3–5.6.

Closes L7, L15, L20 (OpenWind part).

### Decision 2: the one-year floor, and how it meets erasure

- **Floor.** `admin_audit_log` detail rows, the reporting audit and app logs are kept for at least 365 days from the
  event. The retention setting rejects anything lower. The constant in `apps/worker/src/access-log-retention.ts` and
  migration 0158's policies move together, as the code already requires.
- **After the floor,** rows are anonymised in place, as tenant purge does (`docs/specs/audit-log-json-anonymization.md`),
  unless another law requires longer _(counsel)_.
- **Erasure seals, it does not destroy, logs inside the year** (I1):
  - User and record erasure leave Rule 8(3) logs untouched until each row's one-year date, then the normal
    anonymisation runs.
  - The reporting pseudonym is applied at the one-year date rather than at erasure (I3).
  - Tenant admins no longer see the erased person's identity in the audit UI after erasure: the request role's read
    path returns sealed rows with the identity columns masked.
  - Sealed identities can be read only through the sealed-log role below.
- **The sealed-log role.** A security design of its own, carried by the ADR-015 amendment, with its grants recorded
  in the ADR-001 amendment. Both accepters accept it.
  - **Shape:** NOLOGIN, NOBYPASSRLS, granted to `app_user` WITH INHERIT FALSE, like `tenant_purge_role` (migration 0144) and `event_log_maintenance_role` (migration 0147). Code enters it through one context helper that sets the
    role and `app.tenant_id`, so tenant RLS still confines it to one tenant.
  - **Grants:** SELECT on the sealed rows of `admin_audit_log` and the reporting audit only. No INSERT, UPDATE or
    DELETE, and nothing on any other table.
  - **Use:** only inside the support-access path (D9(b)), for a Seventh Schedule purpose or a breach investigation.
    The caller records the purpose and the approval; a call without them fails.
  - **Audit:** every read writes an audit row (actor, tenant, purpose, approval, rows returned) through the request
    role, which the sealed-log role cannot alter. That row is itself a log under the floor.
  - **Isolation tests:** the request role cannot read a sealed identity; the sealed-log role cannot read another
    tenant's rows, any other table, or write anything; a read with no recorded purpose fails and leaves no data; a
    read writes its audit row. Re-granting wider rights makes the tests fail.
- **App container logs** are kept for at least 365 days and deleted by 400 days. A year of logs widens the breach
  surface, so the Rule 6 safeguards apply to the log store as to the database:
  - **What is kept:** the structured log fields after redaction (request id, tenant id, user id, route, status,
    timing, IP address). No request or response bodies. Redaction before writing keeps names, emails, phone numbers
    and identity numbers out (D9(a)); IP addresses stay, as traffic data (I2).
  - **Where:** a log store off the application hosts, encrypted at rest, or for self-hosted deployments rotated host
    files with the same limits.
  - **Access:** the operations role only. Anything beyond aggregate dashboards goes through the support-access path
    (D9(b)), and reads are logged.
  - **Erasure:** logs are not edited per person. An erased person's entries stay behind the access control until
    they age out at 400 days, which the notice and the DPA disclose.
- **Tenant purge:**
  - Before the audit log is anonymised, the customer gets an export of it (they are the fiduciary under Rule 8(3)).
  - OpenWind keeps the log sealed until each row's one-year date, then anonymises it. The DPA records this.
- **Amends** ADR-012 Phase G (the 90-day window; OQ-3's trigger, an external requirement, is met), ADR-015 Decision 4
  (erasure keeps sealed logs; the sealed-log role), ADR-019 (the reporting retention default) and ADR-001 Amendment 1
  (the role's grants). See Consequences for how this changes values accepted recently.

Closes L13, L14.

### Decision 3: field sensitivity classification

- `entity_fields` gains a level: `none`, `personal`, `sensitive`.
  - `personal`: identifies a person (name, email, phone, address).
  - `sensitive`: an identity document (Aadhaar, PAN, passport), a financial account, health, salary.
- Seed SQL sets the level for module fields (ADR-004), and admins set it for custom fields. Defaults to `none`, so
  existing behaviour holds until a field is classified.
- It is the one input for D4 (history), D5 (finding a person), D9 (masking, field encryption, log hints) and D8 (the
  summary's itemised data).
- **Masking:** `sensitive` values are masked by role in the UI, API, exports and reporting. Line items map their
  column sensitivity onto the same levels (`docs/specs/line-items-column-sensitivity.md`).

Closes L9 (masking).

### Decision 4: field history without personal values

- For `personal` and `sensitive` fields, new events record in `workflow_events.metadata.changed` that the field
  changed, by whom and when. They store no old or new value; a keyed hash for equality checks is an option for new
  events only.
- **Values already stored** are removed by a batched one-off job once fields are classified. It works within the
  event-log protections (`docs/specs/event-log-protection.md`):
  - it runs as the request role in tenant context and sets `changed.<field>.old` and `.new` to `[REDACTED]`, which
    the metadata guard (migration 0148) allows, with the same fields;
  - it does not delete keys, add keys or write a hash, which the guard refuses;
  - it deletes no events, so the maintenance role and the open-case guard are not involved.
- Unclassified fields are unchanged.
- The 2555-day evidence default is reviewed per entity type (Q6).

Closes L8, L18 (history).

### Decision 5: erasure for principals who are records, not users

Extends ADR-015 Decision 4 from users to any data principal.

- **Find:** an admin searches one identifier (email, mobile, name, or another identifier as Rule 14(5) defines it)
  across `personal` and `sensitive` fields, comments and attachment names in the tenant.
- **Erase:** remove the person from one record, with its events, comments, attachments (bytes on disk too),
  relations, tags and alerts.
  - FK-safe and idempotent like tenant purge, with a coverage guard like user erasure's.
  - The audit row holds no personal data, and Rule 8(3) logs are sealed as in D2.
- **How it meets the event-log protections** (migration 0147, `docs/specs/event-log-protection.md`):
  - **Anonymise first.** Erasure clears the record's `personal` and `sensitive` fields and redacts its events in
    place: actor columns and `changed` values to `[REDACTED]`, comment text, mentions and file ids scrubbed, all of
    which the identity and metadata guards allow to the request role. This meets the erasure request at once, for any
    case.
  - **Delete later.** Deleting the record and its events goes only through `event_log_maintenance_role`, entered
    through its context helper, events first as tenant purge does. It is done by the retention sweep, whose guard
    never deletes the history of an open or recently active case. Erasure does not bypass or relax that guard.
  - The ADR-001 amendment records that record erasure is a new caller of the maintenance role, through the sweep only.
- **Purge soft-deleted records** after a per-tenant window through the retention sweep, with the same guard;
  `retention_hold` is respected.
- **Purpose-based retention per entity type** (for example, closed tickets after N years) uses the same sweep, so a
  tenant can meet "purpose no longer served" (s.8(7)) without manual work.
- **Leftovers:** free-text mentions with no recorded mention, attachment contents and notifications sent to others
  (`docs/specs/user-erasure-anonymization.md`) are found by the same search and redacted in a guided step.
  Notification-job payloads carry ids only (D9).

Closes L18.

### Decision 6: notice, consent and withdrawal, where a tenant relies on consent

- **Grounds per purpose.** A tenant declares, per entity type or flow, whether it relies on a legitimate use (s.7,
  naming the clause) or on consent. Legitimate-use flows need no consent screen (I4).
- **Notice for consent-based purposes:**
  - versioned, with the Rule 3 content: itemised data drawn from D3's classified fields, the purpose, the goods or
    services, and links to withdraw, to make requests (D7) and to complain to the Board;
  - in English or any language ADR-024 supports (s.5(3)).
- **Consent record** per person, purpose and notice version, with the time and how it was given. It is
  proof under s.6(10), and is erased and exported with the person's other data.
- **Withdrawal** in one step from the user's settings, or through D7 for people without an account. It stops the
  purpose's processing, including flows through processors and outbound subscriptions (s.6(6)).
- **Existing data (s.5(2)):** when a tenant switches a purpose to consent, current principals are shown the notice at
  their next sign-in, or sent it through D7's contact channel.
- **WhatsApp consent** (ADR-025) becomes one purpose in the record, behaving as today.
- **Consent Managers (Rule 4):** the consent record takes an external consent artefact id and its manager, so an
  integration can be added later (Q4).

Closes L1–L6.

### Decision 7: rights requests and grievances as a seed module

- **A config-only module:** seed SQL plus a one-line stub index file (ADR-004).
  - Entity type: request type (summary, correction, erasure, withdrawal, nomination, grievance), the principal's
    identifier, channel, identity-verified flag, outcome, response date.
  - Workflow: received, identity check, in progress, answered, closed.
  - SLA: the tenant's published period, at most 90 days (Rule 14(3)), with a warning point.
  - Automations: notify and escalate to the tenant's privacy contact.
- **Every response** quotes the tenant's Rule 9 contact, taken from a new tenant setting.
- **Published means:** the intake is reachable from the notice and from a public link, and states the identifiers
  needed (Rule 14(1)). Reuse `docs/specs/hosted-ticket-create-handoff.md` if it fits; otherwise a new route, with its
  own spec and STRIDE (Q7).
- **Nomination** (s.14, Rule 14(4)) is a request type. The nominee is recorded on the request; a nominee's later
  request is checked against it. No new identity model.
- **Config-first test:** if the module needs TypeScript in `modules/`, stop and raise the missing engine feature.

Closes L20 (tenant part), L21, L28.

### Decision 8: the right to a summary

- The s.11 answer is the user export (#642) plus a summary view: the classified data held (D3), the purposes and
  grounds (D6), and the recipients. It reaches non-users through D5's search.
- **Recipients** come from the outbound personal-data register (`docs/specs/outbound-personal-data-register.md`, to be
  built) **and** OpenWind's sub-processor register (D11), because s.11 names processors too.

Closes L26.

### Decision 9: security safeguards, mapped to Rule 6(1)

| Rule 6(1) | Measure                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (a)       | Masking of `sensitive` fields (D3). Field encryption through OpenBao Transit (ADR-023) for `sensitive` fields and phone numbers held in tenant config. Volume encryption mandatory for hosted deployments, with a deploy-time check. Log redaction covers names, addresses, and Indian mobile, Aadhaar and PAN patterns                                                                                                 |
| (b)       | A **support-access procedure**: OpenWind staff reach tenant data only through an approved, time-boxed, audited break-glass path, with customer approval recorded. Direct database sessions on customer data happen only through that path; runbooks mark which steps are for local stacks only                                                                                                                          |
| (c)       | Alerts on unusual human access (bulk export, record reads well above a user's baseline), building on the misuse-alert pattern, plus a monthly access review with an owner                                                                                                                                                                                                                                               |
| (d)       | Backups encrypted with a key held off the backup host. Kept for a **maximum** window, 35 days by default, which the setting cannot raise above 90 days, and pruned automatically. Backups are not how the one-year floor is met: the live stores carry it (D2). Restores replay erasures and seals made after the backup. The window is the longest an erased person's data survives in a backup, and the DPA states it |
| (e)       | D2                                                                                                                                                                                                                                                                                                                                                                                                                      |
| (f)       | D1 contracts                                                                                                                                                                                                                                                                                                                                                                                                            |
| (g)       | A written security and privacy policy, staff training on joining and yearly, and an owner for each control. Recorded in `docs/deployment-hardening.md` and the onboarding pack                                                                                                                                                                                                                                          |

- **Queue payloads** carry ids only, and failed jobs keep no personal data.

Closes L9–L12, L16.

### Decision 10: breach intimation under Rule 7

- `docs/runbooks/breach-notification.md` gains a DPDP track, applying to India deployments and Indian principals.
  The work goes on #639.
  - **No risk threshold:** every affected principal is told without delay, through their account or a registered
    contact, with the five Rule 7(1) items.
  - **The Board:** an intimation without delay (nature, extent, timing, location, likely impact), and the detailed
    report within 72 hours, or later if the Board allows on a written request.
  - **Processor step:** OpenWind tells the customer within 24 hours (D1), with what it knows; customers send the
    principal notices.
  - **Templates:** Board intimation, 72-hour report, principal notice, customer notice.
- **Product support:** D5's search and the classification give the "who is affected" list. A tenant can send the
  principal notice through its existing notification channels.
- **Counsel signs off** before anyone relies on it.

Closes L17.

### Decision 11: transfers outside India

- A **sub-processor register**: each sub-processor, its purpose, the data categories and the country. Published to
  customers, and checked against any government restriction (s.16, Rule 15) at each signing and on each new
  notification.
- **Config:** the S3 export region can be pinned. India deployments default to self-hosted error tracking (GlitchTip
  or Bugsink, ADR-015 Decision 2) or none. Zitadel is self-hosted in India, or its location is disclosed.
- **India-only mode** for a customer that is an SDF or under a sector rule: every store and sub-processor in India
  (Rule 13(4)).
- **AI:** 3C (ADR-018) sends no Indian personal data to a model provider outside India until counsel clears it and
  the provider is in the register.

Closes L29.

### Decision 12: children and persons with disability

- **Now:** the DPA and order form exclude children's data, and that of persons with a lawful guardian, unless counsel
  has reviewed the tenant. Each tenant records a declaration.
- **Exempt tenants** (Fourth Schedule: health, education, crèche, school transport) are onboarded with counsel,
  naming the exempt purposes, and with tracking limited to them.
- **Verifiable parental consent** (Rule 10, for example through a DigiLocker token) and guardian verification
  (Rule 11) are built only when a customer needs them (Q5). Until then, no tenant with child principals outside the
  exemptions is onboarded.

Closes L22–L24 for now.

### Decision 13: modules that hold personal data are installed on purpose

- HRMS stops auto-installing on new tenants. Existing tenants are told and offered uninstall.
- Uninstall stops the module's automations and schedules and offers to delete its data, through D5.
- **Amends** ADR-005 Option 2 for modules whose main purpose is processing personal data.

Closes L1 (purpose limitation for modules a tenant did not choose), L18 (data left after uninstall).

### Decision 14: readiness for customers that become Significant Data Fiduciaries

- An evidence pack OpenWind can hand an SDF customer for its yearly DPIA and audit (Rule 13(1)): this ADR's control
  map, the sub-processor register, safeguard evidence, and test results.
- India-only mode (D11).
- **Algorithmic due diligence** for any 3C feature (Rule 13(3)): documented before 3C starts on Indian data.

Closes L25 for customers. OpenWind's own SDF status is Not covered.

### Decision 15: government calls for information

- A runbook for Rule 23 orders, owned by the privacy contact:
  - check the order and the authorised person;
  - give only what is asked, within the period;
  - follow a non-disclosure direction (Rule 23(2));
  - tell the customer unless forbidden;
  - keep a record.
- The DPA says how this is handled.

Closes L30.

### Decision 16: the plan

Effort: S ≤2 days, M 3–7 days, L 2–4 weeks, of engineering time; counsel and owner time are on top. Target dates
work back from 13 May 2027, with a freeze on 6 May.

| Phase                  | Window              | Work                                                                                                                                                                              | Effort                         | Depends on     |
| ---------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | -------------- |
| 0: decide              | Jan 2027, weeks 1–2 | Counsel answers I1–I6 and Q1–Q3; both accepters accept this ADR and write the ADR-001, 005, 012, 015 and 019 amendments; roles named (D1); staffing decided (Q10)                 | Owners and counsel             | —              |
| 1: quick wins          | Jan 2027, weeks 2–4 | D2 floor and log store; D10 runbook; D9 backups, redaction, queue payloads, support-access procedure; D15 runbook; D1 DPA and sub-processor contracts; D11 sub-processor register | S each, about 3 weeks in total | Phase 0        |
| 2: foundations         | Feb–Mar 2027        | D3 classification; D4 history; D7 requests module and tenant contact setting; D2 sealing and the sealed-log role                                                                  | M–L each                       | Phase 1 for D2 |
| 3: erasure and consent | Mar–Apr 2027        | D5 search, record erasure, soft-delete purge, purpose retention; D6 grounds, notice, consent, withdrawal; D8 register and summary; D13 module defaults                            | L, L, M, M                     | D3             |
| 4: hardening           | Apr 2027            | D9 field encryption, hosted at-rest check, access alerts and review; D11 config and India-only mode; D12 declaration; D14 evidence pack                                           | L, S–M, S, S                   | D3             |
| Check                  | 1–6 May 2027        | Each L shown closed by a test or a document; counsel signs off the control map; client-onboarding updated                                                                         | S                              | All            |

**Staffing.** By the estimates above the work is roughly 13 to 36 engineer-weeks, against about 17 calendar weeks
from mid-January to the 6 May freeze. That needs at least two engineers on it full-time from Phase 1, and three if the
estimates land at the top. D3 before D4 and D5 is a serial chain of about 3 to 8 weeks that more people do not shorten.
Staffing is the owners' decision (Q10). If it is not settled by the end of Phase 0, the cut order below applies at
once, and the plan is re-dated on #1707 to say which findings would miss 13 May 2027.

Each item runs the normal flow: an issue, `/spec` where it adds tables or routes, the plan-lock, tests in the same pass,
and `/security-review` for auth, tables, routes, files or secrets. **If Phase 3 slips, the order of cut is:** D13,
then D8's summary view (the register stays), then D6's Consent Manager seam. D2, D5, D7 and D10 do not slip, because
they carry the High findings.

---

## Consequences

### Positive

- Customers can be lawful fiduciaries on OpenWind, and OpenWind's own processing is covered.
- One legal reading (I1–I6) drives retention, erasure and history together, instead of three features disagreeing.
- Most work extends what exists. The requests module fits ADR-004 with no new engine.
- GDPR posture improves at the same time: history values, record erasure, backups and support access matter under
  GDPR too.

### Negative and mitigations

- **D2 reverses values accepted recently.** ADR-019 Amendment 1, accepted on #1629, records 90 days of reporting
  audit retention; ADR-012 Phase G sets 90 days for `admin_audit_log`; and ADR-015 Decision 4 erases at once. D2
  replaces all three with a one-year floor and sealing. They are not consistent with D2, and nobody should read them
  as if they were. D2 rests on Rule 8(3) and on counsel's reading of I1. Mitigation: each amendment says it changes an
  accepted value and why; if counsel reads I1 the other way, the sealing drops out and only the floor changes.
- **Logs outlive erasure** for up to a year (D2). That is lawful only under counsel's reading of I1, and it must be
  disclosed. Mitigation: sealed, the sealed-log role, every read audited, disclosed in the notice and the DPA.
- **A year of app logs widens the breach surface.** Mitigation: structured fields only, redaction before writing, an
  encrypted store off the application hosts, restricted and logged access, and a 400-day cap (D2).
- **Audit storage grows** about fourfold. Mitigation: measure volume before D2 ships; partition by month if needed.
- **History loses values** for classified fields. Mitigation: unclassified fields unchanged; keyed hash optional for
  new events.
- **Hard deletion is a new path to the event log.** Mitigation: it goes only through the retention sweep and the
  maintenance role, keeps the open-case guard, and erasure itself only anonymises (D5). Admin only, audited, coverage
  guard, isolation tests, `retention_hold`.
- **Support work gets slower** under break-glass (D9(b)). Mitigation: time-boxed approvals, and an exemption for local
  stacks.
- **The schedule is tight:** 13 to 36 engineer-weeks in about four months, one dependency chain (D3 before D4 and
  D5), and counsel availability in January. Mitigation: Phase 1 needs no new design; staffing is decided in Phase 0
  (Q10); the cut order protects the High findings.

---

## Alternatives rejected

- **Keep 90-day audit retention with daily counts.** Counts can't answer who accessed which record, and Rule 8(3) sets
  a one-year floor.
- **Let erasure destroy logs inside the year.** Defensible only under the opposite reading of I1. If counsel takes that
  reading, D2's sealing drops out and the rest stands.
- **Erase a record by deleting its events at once.** It would need erasure to bypass the event-log protections and the
  open-case guard. Anonymising in place meets the request and leaves deletion to the sweep (D5).
- **Keep backups for a year to match the floor.** Backups would then hold erased data for a year with no seal. The
  floor is met by the live stores instead (D9(d)).
- **Consent screens for everyone.** Wrong ground for employees and requesters (L1), and noise that weakens real
  consent.
- **Leave non-user erasure as a manual database task.** It can't meet a deadline, can't be proved, and needs the very
  database access D9(b) closes.
- **Build consent inside each module.** Modules are config-only (ADR-004), and one record per person and purpose is what
  makes withdrawal and proof work.

---

## Open questions

- **Q1: commencement date (13 or 14 May 2027) and the Rule 8(3) one-year figure.** Owner: counsel. Due end of Phase 0,
  recorded on #1707. Blocks only the dates and numbers; mechanisms take a setting.
- **Q2: I1, erasure against Rule 8(3).** Owner: counsel. Due end of Phase 0. If erasure wins, D2's sealing is dropped.
- **Q3: I2 and I3, what counts as a log, and when to pseudonymise.** Owner: counsel. Due end of Phase 0.
- **Q4: Consent Manager integration.** Owner: PrabhuVijit. Trigger: a customer asks, or a principal arrives through a
  registered manager.
- **Q5: parental consent and guardian verification.** Owner: PrabhuVijit. Trigger: a customer whose principals include
  under-18s or persons with a guardian, outside the Fourth Schedule.
- **Q6: evidence retention default per entity type.** Owner: abmish (retention classes). Decided before D4 ships.
- **Q7: public intake for D7.** Owner: PrabhuVijit. Decided in the module's spec.
- **Q8: I4, legitimate use for tickets and HR.** Owner: counsel. Due before D6's spec. If consent is needed for
  tickets, D6 becomes mandatory for helpdesk tenants.
- **Q9: I5, the 24-hour processor breach notice.** Owner: PrabhuVijit with counsel. Due with the DPA.
- **Q10: staffing.** Owner: PrabhuVijit and abmish. Due end of Phase 0. Two engineers full-time from Phase 1 at least,
  three at the top of the estimates; otherwise the cut order applies and #1707 records the new dates.

## Not covered

- **OpenWind's own SDF status** (s.10). Trigger: a government notification naming OpenWind or its class.
- **Rule 8(1)–(2) deemed expiry and the 48-hour notice.** Only for the Third Schedule classes; counsel confirms.
- **Rule 16 research and statistics exemption.** No such processing today. Trigger: 3G or 3C uses tenant data for
  research or statistics.
- **Sector rules** stricter than DPDP (RBI, IRDAI, health). Per customer, at signing.
- **Appeals (Rule 22)** and **duties of principals (s.15)**. No product impact.

## Sources

- **Rule text:** Rules 1, 3, 6–16, 22 and 23 as reproduced at dpdpa.com/dpdparules (read 2026-12-27). The site is
  an independent commentary site; the Gazette was not fetched (the PIB backgrounder returned 403).
- **Commentary:**
  - Schedule tables (Third, Fourth, Seventh) and penalty figures: dpdpa.com commentary, taxmann.com,
    barandbench.com, mondaq.com.
  - Commencement: mondaq.com and legal500.com analyses of the November 2025 notification.
- **Not fetched; to be read by counsel:** the Act's sections, and the Second, Third, Fourth and Seventh Schedules in
  the Gazette.
