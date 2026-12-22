# 2026-12-22 — drop the Zitadel Cloud price numbers from `docs/identity-options.md` (#1340 S1)

- **Done:** the section on Zitadel Cloud no longer copies the vendor's prices and plan limits (a figure read from a pricing page on 2026-12-09 goes stale, and a tracked doc should not carry it). It now says to read the pricing page and what to look for: the free plan's daily-active-user limit against the people who will sign in, the regions on offer, and which plan lists a custom domain.
- **Left as is:** `docs/specs/tenant-purge-identity-cleanup.md` line 113 records the same figures with the date they were read, as evidence for a decision about the Zitadel event store; that is a dated record, not guidance, so it stays.
