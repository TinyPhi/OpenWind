# 2026-12-31 — Integration contract T10 (#1606) & Register R10 (#1805)

## Summary

Implemented integration contract **T10** (#1606, Refs #1505) and outbound personal-data register **R10** (#1805, Refs #1652, #1599):

- **T10 (verified-email matching & unmatched people):**
  - Synced `email_verified` from Zitadel into `org_employees` (`0200_email_matching_and_unmatched_people.sql`) and added `findActivePersonByVerifiedEmail` in `@platform/org-directory` (never matches unverified addresses).
  - Updated `POST /api/v1/tickets` and `POST /api/v1/workflows/:workflowId/source-updates` / `PUT /api/v1/tickets/:id/source` to record misses in `unmatched_people` without synchronous enumeration errors, with `team` fallback on create and `performedBy` timeline attribution on source updates.
  - Added admin-only `GET /api/unmatched-people` and `POST /api/unmatched-people/:id/resolve` routes, wired into `tenant-purge.ts` and `user-erasure.ts`.
- **R10 (automation webhook & non-write-back connector free-text register):**
  - Widened `outbound_data_register_entries` and `outbound_data_register_notices` to support `flow_kind = 'automation_rule'` with `automation_rule_id` FK (`ON DELETE SET NULL`) and Q-14 upgrade backfill (`0201_outbound_register_automation_rules.sql`).
  - Added Q-11 free-text detection (`text`, `long_text`, comment/note/remark, templates) in `@platform/automation-engine`, Q-13 admin-only entry creation on rule save, and send-time withholding + R3 notice emission in `executeWebhookAction`.

## Security Review (`/security-review`, M-3)

- **Scope:** `packages/automation-engine` (`free-text-register.ts`, `actions/webhook.ts`, `automation-crud.ts`), migrations `0200`/`0201`, `/unmatched-people`, `/outbound-data-register`, and `POST /api/v1/tickets` + `source-updates.ts`.
- **Checks & Controls Verified:**
  - Verified-email-only matching (`email_verified = true` + `tenant_users` active membership join) with no synchronous enumeration oracle.
  - RLS (`ENABLE` + `FORCE ROW LEVEL SECURITY`) and `app_user`/`tenant_purge_role` grants on `unmatched_people` and `outbound_data_register_*`; composite FKs and `404` on cross-tenant access; human admin JWT only (`403` for API/service keys).
  - Fail-closed send-time enforcement in `executeWebhookAction` (requires `db` when `includePayload: true`, covers `entity.created` `fields`, `entity.updated` `changed.{old,new}`, and transition comments/notes; preserves ADR-009 `pii`/`financial` redaction and SSRF IP pinning).
  - GDPR coverage: `unmatched_people` in `tenant-purge.ts`, `user-erasure.ts`, `user-data-export.ts`, and `retention-sweep.ts` (resolved rows swept after `noiseDays`).
