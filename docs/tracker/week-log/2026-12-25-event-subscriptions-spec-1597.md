# 2026-12-25 — event-subscriptions spec (#1597) and the ADR-010 OQ-5 decision (#1598)

**Track:** 3A (integration layer).
**Issue:** #1597 (spec for #1237), part of #1505; OQ-5 is #1598. Spec: [event-subscriptions](../../specs/event-subscriptions.md).

## Done

- Wrote `docs/specs/event-subscriptions.md` (status `draft`) for ADR-010 Decision 3. It covers four tenant-scoped tables under RLS
  with analytics lines, registration by a tenant admin and by a service key (one per service, scoped by ADR-012 Amendment 2 C1,
  URL approved by an admin), the envelope and per-work-item sequence, signing with secret rotation, the retry tail and attempt
  record, held events, erasure and purge, egress checks, rate limits and isolation tests.
- Checked the code it rests on (2026-12-25): signing is over `deliveryId.timestamp.body` (`outbound-envelope.ts`), not ADR-010's
  `timestamp + body`; connector outbound makes 11 attempts over about 12.8 h (its queue comment says 25.6 h, #1626); there are two SSRF guards; the outbox poller has one
  consumer today; the automation `webhook` action has no signature, retry or attempt record.
- Ran `/spec-review` and fixed its three blockers: a fan-out failure could lose an event silently, the register-entry rule did
  not match the task plan, and two requirements said how instead of what.
- ADR-010 OQ-5: the owner decided on 2026-12-25 to keep the 2026-12-23 answer (no combined cap) and close OQ-5. Recorded in the
  spec's Q-1 and on #1598. The two ADR-010 edits (OQ-5 closed, a signing note) were drafted for a human.

- PR #1618 review (2026-12-25): a service adding `work_item.assigned` now needs admin approval again; the outbox fan-out has
  its own marker column; the sequence write cost is stated and timed; the C7 link and the order with #1614 are explained;
  Q-8 asks whether `read` is the right scope for registering (owner question).
- Owner answers (PrabhuVijit, 2026-12-25): Q-2 to Q-7 as recommended, recorded in the spec; status `approved`, as a spec only.
- abmish's review (2026-12-25): `subject_user_ids` is text[]; a service cannot delete an admin-disabled subscription; erasure
  covers every listed personal-data field, including #1616's evidence values; R8 asks for 12 attempts (about 25.6 h).
- Round-8 review (2026-12-26): the outbox marker is backfilled and set on every row, so retention keeps working for tenants
  with no subscriptions; deleted workflows in `workflow_ids` show to the admin; ES6 waits on Q-8; personal-data fields come from
  the register's catalog (#1628).
- ADR-010 edits (2026-12-26): the owner applied the drafted patch (OQ-5 closed, a signing note under Decision 3); the draft and
  its links are removed, and the decisions index lists it under "Form-only edits".
- Q-8 (2026-12-26): the owner kept `entity:ticket:read` for registering, as recommended; ES6 no longer waits on it.
- Round-9 review (2026-12-26): #1635 merged, so the spec now gives the connector queue's tail as 12 attempts, about 25.6 h;
  closing ADR-010 OQ-5 is recorded under the decisions index's "Owner decisions recorded", and the form-only row keeps the note.
- abmish's re-review of 0c68fd69 (2026-12-26): the spec now names both existing outbox consumers (automations and
  notifications) and makes fan-out a third marker that retention also waits for; R2's register line covers admin changes and
  approvals only, matching R3.

## Not done

- Building #1237 is not signed off. The #1237 build stays parked until a human signs off 3A work.
