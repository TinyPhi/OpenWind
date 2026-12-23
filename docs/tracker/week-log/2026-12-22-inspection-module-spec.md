# 2026-12-22: inspection module spec and engine proposals

Docs only. No code, no migration, no ADR. The spec is for review by @PrabhuVijit before any task plan or implementation.

## Done

- New [inspection-module.md](../../specs/inspection-module.md): a generic, config-first module for
  scheduled checks on assets, served to an offline mobile client. Two entity types
  (`inspection_subject`, `inspection`), one workflow, 14 requirements, 12 invariants, tasks T0 to
  T20. Status `review`.
- New [inspection-module-engine-proposals.md](../../specs/inspection-module-engine-proposals.md):
  a design, touch points, tests, risks and reviewer questions for each engine gap that needs
  change: file metadata and an evidence policy (P1), subject-group schedule rules with a unique
  guard (P2), a locked line-items column and an every-row transition condition (P3), solution
  packs for real tenants (P4), worker scoping (P5), and the catalog entry (P6).
- Decisions D1 to D13 were made by the owner on 2026-12-22 and are recorded in the spec. The
  spec went through `/spec-review` (four blockers, all fixed in the spec).
- Every code claim in the proposals was read from the code on 2026-12-22. Every cited path exists
  except `docs/specs/due-date.md`, which a comment in `update.ts` cites but the repository does
  not contain. P5 says so.

## Findings worth a look

- `agent` is a privileged role: 21 route files give it every record in the tenant. The spec
  therefore keeps workers on `agent` for phase 1 and defers scoping (P5).
- Demo packs refuse any tenant that is not a sandbox, so vertical content needs the ADR-022
  amendment in P4.
- The scheduler's `schedule_executions (rule_id, scheduled_at)` index is not unique, so a retry
  can create a second record today.

## Verification

- typecheck, lint, test, test:isolation: N/A, docs only
- prettier `--check` on the three changed doc files: PASS
- Cited file paths checked against the tree: all present except the one named above

## Next

- Review with @PrabhuVijit. The ADRs and amendments in task T20 are the owner's to write.
- `/spec-tasks` and the plan-lock wait for that review.
