# 2027-01-01: pending review findings reconciled

`docs/reviews/pending-review-findings.md` still listed findings fixed since September. Each entry was checked against
`main` and its issue. Three phone-audit findings are still true and stay.

Removed:

| Finding                                                      | Why                                                                                                                |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Accessibility floor on modals (#198)                         | Closed 2026-10-07                                                                                                  |
| Internationalization (#200)                                  | Closed 2026-12-07                                                                                                  |
| `X-Forwarded-For` trust in `rate-limit.ts` (#540)            | Closed 2026-09-09; `TRUST_PROXY` and `X-Real-IP` are in the code                                                   |
| Erasure of user ids in `user_ref` fields and mentions (#688) | Closed 2026-09-28                                                                                                  |
| Tenant rename of system-template entity types                | Fixed: `updateEntityType` filters on the tenant in both its SELECT and UPDATE                                      |
| Sub-task remark failure not reported (#1002)                 | Closed 2026-10-19; `create-child.ts` returns `remark_comment_failed`                                               |
| Tender `submitted_at` and `submitted_by` (#1455)             | Closed 2026-12-25; fields removed from the seed                                                                    |
| Board loads one page only (#1255)                            | Closed 2026-12-08                                                                                                  |
| Record page calls the label list for plain users (#1679)     | Closed 2026-12-27                                                                                                  |
| ADR backlog: MT-02, WE-05, AI layer, observability           | MT-02 and WE-05 are resolved in ADR-001 and ADR-002; ADR-018 and ADR-015 are accepted                              |
| ADR backlog: unnamed ADR-002 addendum                        | The entry did not say what the gap was. ADR-002's open questions and amendments are tracked in the decisions index |

Also removed: the dated reconciliation notes, which are in git history.
