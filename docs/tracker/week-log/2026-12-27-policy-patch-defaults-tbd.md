## 2026-12-27 — changing one field of a notification policy keeps the others

**Session type:** bug fix
**PR:** to be raised (issue to be filed)
**Branch:** `fix/PLAT-TBD-policy-patch-defaults`

- `UpdatePolicySchema` was `CreatePolicySchema.partial()`. In Zod 4, `partial()` keeps each field's default, so a
  PATCH with only `channels` also set `notifyBackup` to true and `notifyEscalationManager` to false.
- The two flags are now declared without a default in the update schema.
- Checked the other `partial()` schemas in the API: labels, services and teams have no defaults. The tenant
  deletion schema has one (30 days) on purpose. The schedule rule, on-call and saved view updates list their
  fields separately, without defaults.

**Who was affected:** API callers. The admin screen always sends both flags.
