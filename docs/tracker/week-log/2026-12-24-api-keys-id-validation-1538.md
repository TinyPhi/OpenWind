## 2026-12-24 — validate `:id` on the api-keys routes (#1538)

**Session type:** Fix
**PR:** the one that carries this file
**Branch:** `fix/PLAT-1538-api-keys-id-validation`

Follow-up from the security review of PR #1536 (#1532): the same bug on the four api-keys routes that take an id.

### Done

- `update`, `delete`, `rotate` and `emergency-rotate` validate `:id` with `zValidator("param", ApiKeyIdParamSchema)`
  (`z.object({ id: z.guid() })`, in a new `id-param.ts` shared by the four) after auth, role and introspection. A bad
  id gets `400 VALIDATION_ERROR` before any query.
- Each route's unit tests cover three malformed ids, asserting the 400 and that `withTenantContext` and the audit
  writer are never called. The existing tests' placeholder ids (`key-1`, `orig-1`, …) became fixed uuids.

### Good to know

- PR #1524 also edits `rotate.ts` and `emergency-rotate.ts`; whichever lands second takes a small merge there.
- On Windows, `decoupling.architecture.test.ts` can time out at the default 5 s because it walks the tree; it passes
  with a longer timeout and is unchanged here.
