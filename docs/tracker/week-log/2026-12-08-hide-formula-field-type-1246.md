# 2026-12-08 — Stop offering the formula field type, show "Not calculated" (#1246)

ADR-003 Amendment 1, decision 5 (accepted by the owner on 2026-12-08): until a real evaluator exists, the builder must not offer `formula`, and existing formula fields must not look empty.

## Done

- **`pages/entity-types/detail.tsx`:** `formula` is removed from the add-field type list, with a one-line comment naming the reason. Every other type is still offered.
- **`components/field-input.tsx`:** a formula field with no value shows "Not calculated" in a disabled input; a field that has a value still shows it, so the display is ready for the evaluator. `lookup` is unchanged.
- **`pages/customer/record-detail.tsx`:** a formula field with no value shows "Not calculated" on the detail page; other empty fields still show a dash.
- **Locales:** the key `fieldInput.formulaNotCalculated` in all 11 `common.json` files. The ten non-English files carry the English text, as the repository convention is (no machine translation; `locale-completeness.test.ts` stays green).

## Tests

- 1306 admin-ui tests pass in 117 files (the three new ones included): the builder's option list, the form input with and without a value, and the detail page next to an empty text field.
- The three new tests were checked by stashing the source change: all three fail without it.
- `tsc --noEmit` is clean; ESLint on the six touched files reports nothing with zero warnings allowed.

## Left alone

- The API still accepts `formula` on field creation. ADR-003's decision 5 covers the admin UI only, and a partner or script that creates one gets a blank field as before. Blocking it server-side is part of the evaluator work (ADR-026, #1259).
- The evaluator itself (the closed grammar) is ADR-026 phase 1, not this change.
- No CHANGELOG entry: changelog entries are batched by maintainers in separate PRs.
- Not run: `pnpm test:isolation` and the other packages' tests. No database, API or package other than `apps/admin-ui` changed.
