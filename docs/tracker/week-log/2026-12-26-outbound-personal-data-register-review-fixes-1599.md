# 2026-12-26 — outbound personal-data register: review round 8 fixes (#1599)

**Track:** 3A, integration contract T21 (part of #1505). Spec text only; follows PR #1628, merged as a draft.

## Done

Fixed every point of the PR #1628 principal engineer review (round 8) in
[outbound-personal-data-register](../../specs/outbound-personal-data-register.md):

- G-1: V5 now covers widening changes only. A service's own narrowing change (removing `work_item.assigned`, deleting
  its subscription) is recorded at once with `service:<id>` and a kind column (`created_by_kind`, `retired_by_kind`).
  `retired_by` replaces `retired_by_user_id` and is listed in `USER_REFERENCE_COLUMNS_HANDLED` by hand; erasure touches
  only `user`-kind actors. A release that removes a category writes no version: the entry over-records and is marked
  "no longer sent". The choice is owner question Q-10.
- G-2: data subjects per catalog category, with third-party wording for free-text categories; stored on each version and
  shown in the export, with a test.
- G-3: the `outbound_data_register_one_active` partial unique index.
- S-1: FKs use `ON DELETE SET NULL (column)`, so `app_user` gets no UPDATE on them.
- S-2: Q-2 states that withheld values are lost.
- S-3: an isolation row that drives the subscription routes for service keys.
- S-4: a notice marker table, `outbound_data_register_notices`, purged and under RLS.
- S-5: the catalog is the single list of personal-data fields; the event-subscriptions spec's R9 already points at
  it (done in #1618).

## PR #1649 review (2026-12-26)

- G-1: the notice table's DELETE is used only when an admin's "include" writes the new version or the flow's entry
  is retired, both in the same transaction, with a test (R3, R7).
- S-1: the retired-row rule compares the old and new row and allows only the two FK columns to go to null, so a flow
  delete with retired versions succeeds; RG2 and R7 say so, with a test.
- S-2: the event-subscriptions R9 pointer is marked done.

## Open (owner)

- Q-1 to Q-10.
