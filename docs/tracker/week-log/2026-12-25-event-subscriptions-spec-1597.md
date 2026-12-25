# 2026-12-25 — event-subscriptions spec (#1597) and the ADR-010 OQ-5 decision (#1598)

**Track:** 3A (integration layer).
**Issue:** #1597 (spec for #1237), part of #1505; OQ-5 is #1598. Spec: [event-subscriptions](../../specs/event-subscriptions.md).

## Done

- Wrote `docs/specs/event-subscriptions.md` (status `draft`) for ADR-010 Decision 3. It covers four tenant-scoped tables under RLS
  with analytics lines, registration by a tenant admin and by a service key (one per service, scoped by ADR-012 Amendment 2 C1,
  URL approved by an admin), the envelope and per-work-item sequence, signing with secret rotation, the retry tail and attempt
  record, held events, erasure and purge, egress checks, rate limits and isolation tests.
- Checked the code it rests on (2026-12-25): signing is over `deliveryId.timestamp.body` (`outbound-envelope.ts`), not ADR-010's
  `timestamp + body`; connector outbound retries 11 times over about 25.6 h; there are two SSRF guards; the outbox poller has one
  consumer today; the automation `webhook` action has no signature, retry or attempt record.
- Ran `/spec-review` and fixed its three blockers: a fan-out failure could lose an event silently, the register-entry rule did
  not match the task plan, and two requirements said how instead of what.
- ADR-010 OQ-5: the owner decided on 2026-12-25 to keep the 2026-12-23 answer (no combined cap) and close OQ-5. Recorded in the
  spec's Q-1 and on #1598. The two ADR-010 edits (OQ-5 closed, a signing note) are drafted in `adr-010-edits-draft.md` for a human.

## Not done

- Owner sign-off of the spec and answers to Q-1 to Q-7. The #1237 build stays parked until a human signs off 3A work.
