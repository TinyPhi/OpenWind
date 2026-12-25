# 2026-12-26 — next-steps answer, backend (#1582, ADR-033 T1 to T6)

**Track:** outside the track table (ADR-033, spec `docs/specs/next-steps.md`, still `draft` until the owner or Vijit approves #1631).

## Done

- One rule for "a required field is filled": `fillStatus` and `satisfied` in `packages/entity-engine` (clean file of this record only, unscanned
  only where scanning is off, at least one line-items row). `executeTransition` uses it for `requires_fields`, so the answer and the engine agree.
- Reason codes (`TRANSITION_REASON_CODES`) and `explainConditionTree` in the workflow engine; a refusal carries the code in `meta.reason`, and the
  API passes only that code through (never the role lists).
- `getNextSteps` (`packages/workflow-engine/src/next-steps.ts`): lists only steps the caller's role can take, fixed answer for a condition on an
  unreadable field, a constant number of queries, no value in the answer.
- `GET /entities/:id/next-steps` (reader check, cross-tenant 404 with the missing-record body, no on-behalf-of parameter).
- The route, the partner transition route and the demo script pass `skipAvScan` from `@platform/config`; the engine never reads the environment.

## Verified

- New: 10 isolation tests (real Postgres) in `next-steps.isolation.test.ts`, 54 evaluator tests, 11 `satisfied` tests.
- Related isolation files (segregation of duties, service-permitted, third-party transition, history times, vendor-approval, files): 76 pass.
- `pnpm typecheck` 54/54, `pnpm lint` 54/54.

## Not done

- A comment attachment cannot be told from a field file in the `files` table, so spec R5's "a comment attachment never fills a field" is not enforced.
- `assignee` carries `userId` only; the display name comes with the UI (T7).
- The automation engine's transition action and the worker seeders do not pass `skipAvScan` (the default is strict).
- The partner API's `meta.reason` for a service caller waits on #1505.
- UI tasks T7 to T13.
